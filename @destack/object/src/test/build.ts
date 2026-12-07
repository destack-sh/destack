import type { DatabaseState } from "@destack/db";
import type { Crypto } from "@destack/environment";
import { type PackageId, PackageVersion } from "@destack/package";
import { type BuildReader, type PackageOutput, BuildManifest } from "@destack/package/manifest";
import { MemoryBuild } from "@destack/package/test";
import { ResourceDeclaration } from "@destack/resource";
import {
    PACKAGE_KIND,
    PACKAGE_EXPORT,
    type Package,
    type PackageIdentity,
    SERVER_EXPORT,
} from "../declare/index.ts";
import { ACTION_KIND } from "../declare/description.ts";
import { describePackage } from "../inspect/index.ts";
import type { ObjectPackage } from "../server/implementation.ts";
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

/** A declaration a test build declares beside its package and object types. */
export type TestDeclaration = Parameters<typeof MemoryBuild.of>[1][number];

/** What a test build has beside its package and object types. */
export type TestBuildOptions = Omit<
    NonNullable<Parameters<typeof MemoryBuild.of>[3]>,
    "requires"
> & {
    /** The further declarations, such as settings or notifications, none by default. */
    readonly declared?: readonly TestDeclaration[];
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
    const described: TestDeclaration[] = [
        {
            ...PACKAGE_KIND.identity,
            name: PACKAGE_EXPORT,
            description: describePackage(handle),
        },
        ...testDeclarations(handle),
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

    // list the tables its stored types keep, as its compiler does
    const tables = testTables(handle);

    // write the build with a server output unless given others
    return MemoryBuild.of(PackageVersion.of(handle), [...described, ...declared], crypto, {
        outputs: { server: SERVER_OUTPUT },
        tables,
        ...contents,
        requires,
    });
}

/** Declare a package's object types and actions, as its compiler does. */
export function testDeclarations(handle: ObjectPackage): TestDeclaration[] {
    return [
        ...Object.values(handle.objects).map((type) => ({
            ...OBJECT_KIND.identity,
            name: type.name,
            description: ObjectDescription.of(type),
        })),
        ...Object.values(handle.actions).map((action) => ({
            ...ACTION_KIND.identity,
            name: action.name,
            description: action.describe(),
        })),
    ];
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

/** List the tables a hand-written build's described types keep, as a compiler writes them. */
export function describedTables(
    declared: readonly {
        /** The declaration's kind. */
        readonly kind: string;
        /** The package defining the kind. */
        readonly kindPackageId?: string;
        /** The declaration's description. */
        readonly description?: Readonly<Record<string, unknown>>;
    }[],
    packageId: PackageId,
    known: Iterable<KnownDeclaration>,
): DatabaseState["tables"] {
    // take the object types among the declarations
    const { kind, kindPackageId } = OBJECT_KIND.identity;
    const descriptions = declared
        .filter((each) => each.kind === kind && each.kindPackageId === kindPackageId)
        .map((each) => ObjectDescription.parse(each.description));

    return ObjectDescription.tables(descriptions, [packageId], known).tables;
}
