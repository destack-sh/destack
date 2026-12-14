import type { Crypto } from "@destack/environment";
import { KNOWN_TYPES } from "@destack/installation/stack";
import objectHandle from "@destack/object/package";
import { describedBuild, testIdentity } from "@destack/object/test";
import { InstallationKind } from "@destack/object";
import { PackageVersion } from "@destack/package";
import { type BuildReader, MemoryBuild, type MemoryDeclaration } from "@destack/package/manifest";
import { BucketKind } from "@destack/bucket/declare";
import { fixtureOutputs, workload } from "./build.ts";

/** The jotter package, whose instances answer calls. */
export const JOTTER = PackageVersion.parse({
    id: "package-01996ab0-0000-7000-8000-0000000000a6",
    name: "@example/jotter",
    version: "2026.9.0",
});

/** The webhook mount jotter declares, at its path below its package's path. */
export const PUSHES = { name: "pushes", path: "/webhooks/pushes" } as const;

/** The todo package, whose instances call jotter. */
export const TODO = PackageVersion.parse({
    id: "package-01996ab0-0000-7000-8000-0000000000a7",
    name: "@example/todo",
    version: "2026.9.0",
});

/** The binding todo declares of the jotter installation at its address. */
export const JOTTER_BINDING = {
    ...InstallationKind.identity,
    provisioned: true as const,
    name: "jotter",
    description: { name: "jotter", spec: { package: JOTTER.id, address: "jotter" } },
};

/** The bucket jotter declares for its files. */
export const FILES = {
    ...BucketKind.identity,
    provisioned: true as const,
    name: "files",
    description: { name: "files", spec: {} },
};

/** The releases the scenarios install. */
export const TestRelease = {
    /** Write a release of a package served by one workload using its declared resources. */
    async of(
        owner: PackageVersion,
        crypto: Crypto,
        options: {
            /** The oldest caller release the package serves, every release when absent. */
            readonly since?: string;
            /** The resources the package declares and its workload uses. */
            readonly resources?: readonly MemoryDeclaration[];
            /** The releases of the packages it requires. */
            readonly requires?: readonly PackageVersion[];
        } = {},
    ): Promise<BuildReader> {
        // describe the package with its webhook mount, serving callers since a release when given
        const { since, resources = [], requires = [] } = options;
        const described = {
            ...testIdentity,
            objects: {},
            mounts: { [PUSHES.name]: { path: PUSHES.path } },
            protocols: [],
            views: [],
            capabilities: { main: { reason: testIdentity.description, on: "install" } },
            errors: [],
            ...(since === undefined ? {} : { since }),
        };
        const declared = [
            {
                kind: "package",
                kindPackageId: objectHandle.id,
                name: "default",
                description: described,
            },
            ...resources,
        ];

        // write it with its server workload using each resource
        const used = resources.map((resource) => ({ packageId: owner.id, name: resource.name }));
        const outputs = fixtureOutputs({
            server: {
                runtime: "bun",
                emit: true,
                workloads: { main: { ...workload, resources: used } },
                views: {},
            },
        });

        return await MemoryBuild.of(owner, declared, crypto, {
            ...describedBuild(declared, owner.id, KNOWN_TYPES, outputs),
            requires: Object.fromEntries(requires.map((each) => [each.name, each.version])),
            outputs,
        });
    },
};
