import { testHost } from "@destack/test/host";
import { Package } from "../declare/package.ts";
import { nth } from "@destack/schema";
import type { ObjectType } from "../object/object.ts";
import {
    implementPackage,
    type PackageImplementation,
    type PackageServer,
    type ObjectPackage,
    type ImplementationInput,
} from "../server/implementation.ts";
import { PackageVersion } from "@destack/package";
import type { BuildReader } from "@destack/package/manifest";
import { MemoryBuild } from "@destack/package/test";
import { testDeclarations } from "./build.ts";
import type { ServerContext } from "../workload/workload.ts";

/** Serve object types through one server per package, the first one taking the other options. */
export function serversOf(
    objects: readonly ObjectType[],
    definition: Omit<ImplementationInput, "objects"> = {},
): PackageServer[] {
    // refuse options no package's server would take
    if (objects.length === 0 && Object.keys(definition).length > 0) {
        throw new TypeError("a server needs a package of object types");
    }

    // group the types by their package, in order of first appearance
    const byPackage = Map.groupBy(objects, (type) => type.package.id);

    // declare each package's types and serve them as handled
    const implementations = [...byPackage.values()].map((types, index) => {
        const owner = nth(types, 0).package;
        const handle = Package.of(owner, { objects: types });

        return implementPackage(
            handle,
            index === 0 ? { ...definition, objects: types } : { objects: types },
        );
    });

    return implementations.map((implementation) => testLocal(implementation));
}

/** Serve packages as an installation, the one a test store runs as. */
export function testInstalled(
    server: ServerContext,
    servers: readonly PackageServer[],
): PackageServer[] {
    return servers.map(({ implementation }) => ({ kind: "installation", implementation, server }));
}

/** Serve a package's code alone, in a test store describing no builds. */
export function testLocal(implementation: PackageImplementation): PackageServer {
    return { kind: "local", implementation };
}

/** Serve a package's code as a builtin, from the build its compiler would write. */
export async function testBuiltin(implementation: PackageImplementation): Promise<PackageServer> {
    return {
        kind: "builtin",
        implementation,
        build: await testPackageBuild(implementation.package),
    };
}

/** Write a package's build in memory with its object types and actions, as its compiler would. */
export function testPackageBuild(handle: ObjectPackage): Promise<BuildReader> {
    return MemoryBuild.of(PackageVersion.of(handle), testDeclarations(handle), testHost().crypto);
}
