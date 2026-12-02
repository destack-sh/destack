import { type Package, PackageMount } from "@destack/object";
import {
    type ObjectClient,
    type ObjectsOf,
    type ClientOptions,
    type Endpoint,
    type ObjectConnection,
    ObjectCollection,
} from "@destack/object/client";
import type { ThemeDescription } from "@destack/theme";
import { ScopePath } from "../declare/context.ts";
import type { ActionDeclaration } from "../palette/keybinding.ts";
import { ViewError } from "../error/error.ts";
import { useEnvironment, useMount } from "./context.ts";

/** The declarations of a view's package that its pages run with. */
export interface PageDeclarations {
    /** The actions calling methods, with their key combinations. */
    readonly actions: readonly ActionDeclaration[];
    /** The theme, Destack's own when absent. */
    readonly theme?: ThemeDescription;
}

/** Read how the mounted view calls a path below its page's origin with the page's credential. */
export function useOrigin(): (path: string) => Endpoint {
    return useMount().origin;
}

/** Read how the mounted view connects to a store below its page's origin, as the page. */
export function useConnect(): (path: string, scope: string) => ObjectConnection {
    return useMount().connect;
}

/** Connect to a package the mounted view declares, refusing any other. */
export function usePackage<Handle extends Package>(
    handle: Handle,
): ObjectClient<ObjectsOf<Handle>> {
    // connect where the host mounted the declared package
    const { packages } = useMount();
    const environment = useEnvironment();
    const options = packages.get(handle.id);
    if (options === undefined) {
        throw ViewError.of(
            "PACKAGE_BLOCKED",
            `cannot use package '${handle.name}': undeclared by the view`,
        );
    }

    return ObjectCollection.http(handle, options, environment);
}

/** Mount the packages a view declares below its space's path on its origin. */
export function mountPackages(
    handles: readonly Package[],
    space: string,
    origin: (path: string) => ClientOptions,
): ReadonlyMap<string, ClientOptions> {
    return new Map(
        handles.map((handle) => [
            handle.id,
            origin(`${ScopePath.of(space)}${PackageMount.path(handle.id)}`),
        ]),
    );
}
