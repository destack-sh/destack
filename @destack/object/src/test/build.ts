import type { DatabaseState } from "@destack/db";
import type { Crypto } from "@destack/environment";
import { PackageId, PackageVersion } from "@destack/package";
import {
    type BuildReader,
    type PackageOutput,
    BuildManifest,
    type SpaceRole,
} from "@destack/package/manifest";
import { MemoryBuild, type MemoryDeclaration } from "@destack/package/manifest";
import { ResourceDeclaration } from "@destack/resource";
import { type JsonObject, schema } from "@destack/schema";
import {
    PACKAGE_KIND,
    PACKAGE_EXPORT,
    type Package,
    type PackageIdentity,
    PackageDescription,
    SERVER_EXPORT,
} from "../declare/index.ts";
import { describePackage } from "../inspect/index.ts";
import { ObjectPackage } from "../server/implementation.ts";
import {
    type KnownDeclaration,
    OBJECT_KIND,
    ObjectDescription,
    ObjectType,
} from "../object/index.ts";

/** The output of every test build: a Bun server output exporting the server, running nothing. */
const SERVER_OUTPUT: PackageOutput = {
    runtime: "bun",
    emit: true,
    workloads: {},
    views: {},
    directory: "server",
    exports: {
        [SERVER_EXPORT]: { path: "server/index.js", imports: [], stylesheets: [], assets: [] },
    },
    peers: {},
};

/** What a test build has beside its package and object types. */
export type TestBuildOptions = Omit<
    NonNullable<Parameters<typeof MemoryBuild.of>[3]>,
    "requires"
> & {
    /** The further declarations, such as settings or notifications, none by default. */
    readonly declared?: readonly MemoryDeclaration[];
    /** The builds of the packages it requires, which its types may refer to, none by default. */
    readonly dependencies?: readonly BuildReader[];
};

/** Write a package's build as its compiler does: its package, object types and resources. */
export async function testBuild(
    handle: Package & PackageIdentity & { readonly objects: Readonly<Record<string, ObjectType>> },
    crypto: Crypto,
    options: TestBuildOptions = {},
): Promise<BuildReader> {
    // declare the package, each of its object types and resources, as every installable package's build does
    const { declared = [], dependencies = [], ...contents } = options;
    const described: MemoryDeclaration[] = [
        {
            ...PACKAGE_KIND.identity,
            name: PACKAGE_EXPORT,
            description: describePackage(handle),
        },
        ...ObjectPackage.declarations(handle),
        ...Object.values(handle.resources)
            .filter((resource) => ResourceDeclaration.is(resource))
            .map((resource) => ({
                ...resource.kind.identity,
                provisioned: true as const,
                name: resource.name,
                description: { ...resource.describe(), ...resource.state() },
            })),
    ];

    // require each dependency at its version
    const requires = Object.fromEntries(
        dependencies.map((dependency) => {
            const owner = BuildManifest.package(dependency.manifest);

            return [owner.name, owner.version] as const;
        }),
    );

    // describe the space role, protocols and static resource states as its compiler does
    const all = [...described, ...declared];
    const outputs = contents.outputs ?? { server: SERVER_OUTPUT };
    const parsed = all.map((entry) => ({
        ...entry,
        kindPackageId: PackageId.parse(entry.kindPackageId),
        description: schema.jsonObject().parse(entry.description),
    }));
    const space = ObjectDescription.space(parsed, outputs);
    const protocols = PackageDescription.find(parsed)?.protocols ?? [];
    const states = ObjectDescription.states(parsed, testTables(handle));

    // write the build with a server output unless given others
    return MemoryBuild.of(PackageVersion.of(handle), all, crypto, {
        outputs,
        ...(space === undefined ? {} : { space }),
        ...(protocols.length === 0 ? {} : { protocols }),
        states,
        ...contents,
        requires,
    });
}

/** List the tables a package's stored types keep, with its protocols', as its compiler does. */
function testTables(
    handle: Package & PackageIdentity & { readonly objects: Readonly<Record<string, ObjectType>> },
): DatabaseState["tables"] {
    // take its own types, as a protocol's tables are the host's
    const types = Object.values(handle.objects);

    // know the types theirs refer to as the loaded code has them
    const known = new Set<ObjectType>();
    const pending = [...types];
    for (let type = pending.pop(); type !== undefined; type = pending.pop()) {
        const referred = [
            ...type.scopes,
            ...type.referenced,
            ...type.ancestors,
            ...type.attachments.map((attachment) => attachment.object),
        ];
        for (const other of referred) {
            if (!known.has(other) && !types.includes(other)) {
                known.add(other);
                pending.push(other);
            }
        }
    }

    // describe each type and derive the tables from the descriptions
    const described = types.map((type) => ObjectDescription.of(type));

    return ObjectDescription.tables(described, [handle.id], known).tables;
}

/** Describe a hand-written build's space role, protocols and static resource states. */
export function describedBuild(
    declared: readonly {
        /** The declaration's kind. */
        readonly kind: string;
        /** The package defining the kind. */
        readonly kindPackageId?: string;
        /** Whether the declaration is a provisioned resource. */
        readonly provisioned?: boolean;
        /** The declaration's description. */
        readonly description?: Readonly<Record<string, unknown>>;
    }[],
    packageId: PackageId,
    known: Iterable<KnownDeclaration>,
    outputs: Readonly<Record<string, { readonly exports: Readonly<Record<string, unknown>> }>> = {},
): {
    readonly space?: SpaceRole;
    readonly protocols?: readonly PackageId[];
    readonly states: Record<string, JsonObject>;
} {
    // parse the declarations into JSON objects for build-time description
    const parsed = declared.flatMap((each) => {
        const kindPackageId = PackageId.safeParse(each.kindPackageId).data;
        if (kindPackageId === undefined) {
            return [];
        }

        return [
            {
                kind: each.kind,
                kindPackageId,
                ...(each.provisioned === true ? { provisioned: true as const } : {}),
                description: schema.jsonObject().parse(each.description ?? {}),
            },
        ];
    });
    const { kind, kindPackageId } = OBJECT_KIND.identity;
    const descriptions = parsed
        .filter((each) => each.kind === kind && each.kindPackageId === kindPackageId)
        .map((each) => ObjectDescription.parse(each.description));
    const tables = ObjectDescription.tables(descriptions, [packageId], known).tables;
    const space = ObjectDescription.space(parsed, outputs);
    const protocols = PackageDescription.find(parsed)?.protocols ?? [];
    const states = ObjectDescription.states(parsed, tables);

    return {
        ...(space === undefined ? {} : { space }),
        ...(protocols.length === 0 ? {} : { protocols }),
        states,
    };
}
