import { DeclarationName } from "@destack/package";
import { ViewPath } from "@destack/package/manifest";
import { schema } from "@destack/schema";
import { SpaceAddress } from "@destack/account/address";
import { HOME_INSTALLATION } from "@destack/account/object";
import type { ObjectReference } from "@destack/sync";
import { Address, InstallationName } from "@destack/object";

/** The base resolving a view's location to read its path and query, never fetched (RFC 2606). */
const LOCATION_BASE = "https://location.invalid";

/** The separator between the segments of a path. */
const SEPARATOR = "/";

/** A view of an installation in a space, read from an address. */
export const ViewAddressParts = schema.object({
    /** The space's address. */
    space: SpaceAddress,
    /** The installation's name within the space. */
    installation: InstallationName,
    /** The view the installed package declares, absent for its main view. */
    view: DeclarationName.exactOptional(),
    /** The location within the view. */
    path: ViewPath,
});
/** A view of an installation in a space, read from an address. */
export type ViewAddressParts = schema.Infer<typeof ViewAddressParts>;

/** Read and write view addresses: `@handle/space/installation/view/path?query`. */
export const ViewAddress = {
    /** Write a view's address, continued by its location's path and query. */
    of(parts: ViewAddressParts): Address {
        // write the space's account and name, the installation, then the view and its location
        const { handle, space } = SpaceAddress.origin(parts.space);
        const location = new URL(parts.path, LOCATION_BASE);
        const below = location.pathname.split(SEPARATOR).filter((segment) => segment !== "");
        const view = parts.view === undefined ? [] : [parts.view, ...below];
        const state = Object.fromEntries(location.searchParams);

        return Address.of({ account: handle, path: [space, parts.installation, ...view], state });
    },

    /** Read the view of an installation an address names, absent for any other address. */
    parts(address: Address): ViewAddressParts | undefined {
        // read an account, a space and an installation, then the view and its location
        const { account, path, state } = Address.parts(address);
        const [space, installation, view, ...below] = path;
        if (account === undefined || space === undefined || installation === undefined) {
            return undefined;
        }

        // read the location below the view, its query alone for the main view
        const query = new URLSearchParams(state).toString();
        const parsed = ViewAddressParts.safeParse({
            space: SpaceAddress.of({ handle: account, space }),
            installation,
            ...(view === undefined ? {} : { view }),
            path: `/${below.join(SEPARATOR)}${query === "" ? "" : `?${query}`}`,
        });

        return parsed.success ? parsed.data : undefined;
    },

    /** Write the path of a view's page at its space's origin: its installation, view and path. */
    path(parts: Pick<ViewAddressParts, "installation" | "view" | "path">): string {
        const view = parts.view === undefined ? "" : `/${parts.view}`;
        const path = parts.path === "/" ? "" : parts.path;

        return `/${parts.installation}${view}${path}`;
    },

    /** Write the URL of a view's page at its installation's origin. */
    url(parts: Pick<ViewAddressParts, "installation" | "view" | "path">, origin: string): string {
        const view =
            parts.view === undefined ? "" : ViewAddress.root(parts.installation, parts.view);
        const path = parts.path === "/" ? "" : parts.path;

        return new URL(`${origin}${view}${path}`).href;
    },

    /** Write the root path of a named view at its installation's origin, Home's under its name. */
    root(installation: string, view: string): string {
        return installation === HOME_INSTALLATION ? `/${HOME_INSTALLATION}/${view}` : `/${view}`;
    },

    /** Read the named view a path at an installation's origin shows, absent for its root view. */
    read(
        installation: string,
        views: readonly string[],
        pathname: string,
    ): { readonly view: string | undefined; readonly path: string } {
        // find the view whose path the path starts with
        const view = views.find((name) => {
            const root = ViewAddress.root(installation, name);

            return pathname === root || pathname.startsWith(`${root}/`);
        });
        if (view === undefined) {
            return { view, path: pathname };
        }

        // take the path below it
        const rest = pathname.slice(ViewAddress.root(installation, view).length);

        return { view, path: rest === "" ? "/" : rest };
    },
};

/** The view of a space's Home that offers the command palette, under its reserved name. */
export const PALETTE_VIEW = "command";

/** The path at Home's origin showing an object in its package's app, under Home's reserved name. */
export const ObjectPath = {
    /** The pattern of Home's screen showing objects. */
    pattern: `/${HOME_INSTALLATION}/object/:packageId/:type/:scope/:id` as const,

    /** Write the path showing an object. */
    of(object: ObjectReference): string {
        const { packageId, type, scope, id } = object;

        return `/${HOME_INSTALLATION}/object/${packageId}/${type}/${scope}/${id}`;
    },
};
