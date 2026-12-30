import { type Package, ScopePath } from "@destack/object";
import {
    type ObjectClient,
    type ObjectsOf,
    type ClientOptions,
    type Endpoint,
    type ObjectConnection,
    ObjectCollection,
} from "@destack/object/client";
import type { IconName } from "@destack/icon";
import type { Message } from "@destack/locale";
import type { SwatchName } from "@destack/style";
import type { ThemeDescription } from "@destack/theme";
import type { IconDescription } from "@destack/icon/declare";
import type { ActionDeclaration } from "../palette/declaration.ts";
import { ViewError } from "../error/error.ts";
import { useEnvironment, useMount } from "./context.ts";
import { type Accessor, createMemo } from "../solid/reactive.ts";

/** How a package presents itself: the title, icon and color of a fresh installation. */
export interface PagePackage {
    /** The title. */
    readonly title: Message;
    /** The icon. */
    readonly icon: IconName;
    /** The color. */
    readonly color: SwatchName;
}

/** The declarations of a view's package that its pages run with. */
export interface PageDeclarations {
    /** How the package presents itself, null for a library. */
    readonly package: PagePackage | null;
    /** The actions calling methods, with their key combinations. */
    readonly actions: readonly ActionDeclaration[];
    /** The theme, Destack's own when absent. */
    readonly theme?: ThemeDescription;
    /** The icons the package and its dependencies declare. */
    readonly icons: readonly IconDescription[];
}

/** Read how the mounted view calls a path below its page's origin with the page's credential. */
export function useOrigin(): (path: string) => Endpoint {
    const mount = useMount();

    return (path) => mount().origin(path);
}

/** Read how the mounted view connects to a store below its page's origin, as the page. */
export function useConnect(): (path: string, scope: string) => ObjectConnection {
    const mount = useMount();

    return (path, scope) => mount().connect(path, scope);
}

/** Connect to a package the mounted view declares, refusing any other. */
export function usePackage<Handle extends Package>(
    handle: Handle,
): Accessor<ObjectClient<ObjectsOf<Handle>>> {
    const mount = useMount();
    const environment = useEnvironment();

    return createMemo(() => {
        // connect where the host mounted the declared package
        const options = mount().packages.get(handle.id);
        if (options === undefined) {
            throw ViewError.of(
                "PACKAGE_BLOCKED",
                `cannot use package '${handle.name}': undeclared by the view`,
            );
        }

        return ObjectCollection.http(handle, options, environment);
    });
}

/** Mount the packages a view declares below its space's path on its origin. */
export function mountPackages(
    handles: readonly Package[],
    space: string,
    origin: (path: string) => ClientOptions,
): ReadonlyMap<string, ClientOptions> {
    return new Map(
        handles.map((handle) => [handle.id, origin(ScopePath.package(space, handle.id))]),
    );
}
