import { DeclarationName, OriginPath } from "@destack/package";
import { ViewPath } from "@destack/package/manifest";
import { schema } from "@destack/schema";
import { SpaceAddress } from "@destack/account/address";
import { HOME_INSTALLATION } from "@destack/account/object";
import type { ObjectReference } from "@destack/sync";
import { Address, InstallationName } from "@destack/object";
import { ADDRESS_PARAMETER } from "./context.ts";

/** The base resolving a view's location to read its path and query, never fetched (RFC 2606). */
const LOCATION_BASE = "https://location.invalid";

/** The separator between the segments of a path. */
const SEPARATOR = "/";

/** A view of an installation in a space, as an address reads it. */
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
/** A view of an installation in a space, as an address reads it. */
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
    url(parts: Pick<ViewAddressParts, "view" | "path">, origin: string): string {
        const view = parts.view === undefined ? "" : `/${parts.view}`;
        const path = parts.path === "/" ? "" : parts.path;

        return new URL(`${origin}${view}${path}`).href;
    },
};

/** The same-origin path where the host opens an address: a space, a view or an object. */
export const OpenPath = {
    /** Write the open path of an address. */
    of(address: Address): string {
        const query = new URLSearchParams({ [ADDRESS_PARAMETER]: address });

        return `${OriginPath.open}?${query.toString()}`;
    },

    /** Read the address an open path asks for, absent for none or an invalid one. */
    read(url: URL): Address | undefined {
        const address = Address.safeParse(url.searchParams.get(ADDRESS_PARAMETER));

        return address.success ? address.data : undefined;
    },
};

/** How a page runs an installation's view: in a frame on its own origin, or mounted in the page. */
export const ViewIsolation = schema.enum(["frame", "mount"]);
/** How a page runs an installation's view. */
export type ViewIsolation = schema.Infer<typeof ViewIsolation>;

/** A page origin's answer to an open call: the view's address at its origin, and how it runs. */
export const Opened = schema.object({ location: schema.url(), isolation: ViewIsolation });
/** A page origin's answer to an open call. */
export type Opened = schema.Infer<typeof Opened>;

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
