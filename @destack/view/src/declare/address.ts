import { ViewPath } from "@destack/package/manifest";
import { schema } from "@destack/schema";
import { SpaceAddress } from "@destack/account/address";
import { HOME_INSTALLATION } from "@destack/account/object";
import { ObjectReference } from "@destack/sync";
import { Address, InstallationName } from "@destack/object";

/** The base resolving a view's location to read its path and query, never fetched (RFC 2606). */
export const LOCATION_BASE = "https://location.invalid";

/** The separator between the segments of a path. */
const SEPARATOR = "/";

/** A page of an installation in a space: `@handle/space/installation/path?query`. */
const viewAddress = schema.object({
    /** The space's address. */
    space: SpaceAddress,
    /** The installation's name within the space. */
    installation: InstallationName,
    /** The path at the installation's origin. */
    path: ViewPath,
});

/** A page of an installation in a space: `@handle/space/installation/path?query`. */
export const ViewAddress = Object.assign(viewAddress, {
    /** Write the address of a page. */
    of(page: ViewAddress): Address {
        // write the address
        const { handle, space } = SpaceAddress.origin(page.space);
        const location = new URL(page.path, LOCATION_BASE);
        const segments = location.pathname.split(SEPARATOR).filter((segment) => segment !== "");
        const state = Object.fromEntries(location.searchParams);

        return Address.of({
            account: handle,
            path: [space, page.installation, ...segments],
            state,
        });
    },

    /** Read the page an address names. */
    from(address: Address): ViewAddress | undefined {
        // read the space and the installation
        const { account, path, state } = Address.parts(address);
        const [space, installation, ...segments] = path;
        if (account === undefined || space === undefined || installation === undefined) {
            return undefined;
        }

        // read the path and its query
        const query = new URLSearchParams(state).toString();
        const parsed = viewAddress.safeParse({
            space: SpaceAddress.of({ handle: account, space }),
            installation,
            path: `/${segments.join(SEPARATOR)}${query === "" ? "" : `?${query}`}`,
        });

        return parsed.success ? parsed.data : undefined;
    },

    /** Write the path of a page at its space's origin. */
    path(page: Pick<ViewAddress, "installation" | "path">): string {
        return ViewPath.join(`/${page.installation}`, page.path);
    },

    /** Read the page a path at its space's origin shows. */
    at(space: SpaceAddress, path: string): ViewAddress | undefined {
        // read the installation, then the path below it
        const location = new URL(path, LOCATION_BASE);
        const [, installation = "", ...segments] = location.pathname.split(SEPARATOR);
        const parsed = viewAddress.safeParse({
            space,
            installation,
            path: `/${segments.join(SEPARATOR)}${location.search}`,
        });

        return parsed.success ? parsed.data : undefined;
    },
});
/** A page of an installation in a space: `@handle/space/installation/path?query`. */
export type ViewAddress = schema.Infer<typeof viewAddress>;

/** The view of a space's Home that offers the command palette, under its reserved name. */
export const PALETTE_VIEW = "command";

/** The path at Home's origin showing an object in its package's app, under Home's reserved name. */
export const ObjectPath = {
    /** The attribute of a link that has the path of the object the link shows. */
    attribute: "data-object" as const,

    /** The pattern of Home's route showing objects. */
    pattern: `/${HOME_INSTALLATION}/object/:packageId/:type/:scope/:id` as const,

    /** Write the path showing an object. */
    of(object: ObjectReference): string {
        const { packageId, type, scope, id } = object;

        return `/${HOME_INSTALLATION}/object/${packageId}/${type}/${scope}/${id}`;
    },

    /** Read the object a path or an address shows, undefined for any other text. */
    from(path: string): ObjectReference | undefined {
        // read the five segments after Home
        const segments = URL.parse(path, LOCATION_BASE)?.pathname.split(SEPARATOR) ?? [];
        const [, installation, object, packageId, type, scope, id, ...rest] = segments;
        if (installation !== HOME_INSTALLATION || object !== "object" || rest.length > 0) {
            return undefined;
        }

        // check each part by its shape
        const parsed = ObjectReference.safeParse({ packageId, type, scope, id });

        return parsed.success ? parsed.data : undefined;
    },
};
