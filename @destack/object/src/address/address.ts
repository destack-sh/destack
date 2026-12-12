import { DeclarationName } from "@destack/package";
import { InstallationName } from "../installation/name.ts";
import { schema } from "@destack/schema";
import { ObjectReference } from "@destack/sync";

/** A segment: RFC 3986's unreserved characters and percent-encoded octets. */
const SEGMENT = "(?:[A-Za-z0-9._~-]|%[0-9A-Fa-f]{2})+";

/** The sigil starting an absolute address, before its account. */
const SIGIL = "@";

/** The separator between segments. */
const SEPARATOR = "/";

/** An address: `@account/segment/…` or a relative `segment/…`, then an optional query. */
const ADDRESS_PATTERN = new RegExp(
    `^(?:${SIGIL}${SEGMENT}(?:${SEPARATOR}${SEGMENT})*|${SEGMENT}(?:${SEPARATOR}${SEGMENT})*)(?:\\?[^#\\s]*)?$`,
    "u",
);

/** A location as people write it: `@florian/work/TRK-214?search=ship`, or relative: `TRK-214`. */
const address = schema
    .string()
    .regex(
        ADDRESS_PATTERN,
        "addresses are an @account or a segment, then /segments of letters, digits, ._~- and %XX, then an optional ?query",
    )
    .meta({ id: "object.address", title: "Address" });

/** A location as people write it. */
export const Address = Object.assign(address, {
    /** Read an address's account, path and the state of the view showing it. */
    parts(text: Address): AddressParts {
        // split the query off, then the account off an absolute path
        const [location = "", query] = text.split(/\?(.*)/su);
        const isAbsolute = location.startsWith(SIGIL);
        const [first = "", ...rest] = location
            .slice(isAbsolute ? SIGIL.length : 0)
            .split(SEPARATOR);
        const state = Object.fromEntries(new URLSearchParams(query ?? ""));

        return isAbsolute
            ? { account: first, path: rest, state }
            : { account: undefined, path: [first, ...rest], state };
    },

    /** Write the text of an address's parts, absolute with an account, else relative. */
    of(parts: AddressParts): Address {
        // write the account and the path, then the state as a query
        const path = parts.path.join(SEPARATOR);
        const located =
            parts.account === undefined
                ? path
                : [`${SIGIL}${parts.account}`, ...parts.path].join(SEPARATOR);
        const query = new URLSearchParams(parts.state).toString();

        return Address.parse(query === "" ? located : `${located}?${query}`);
    },
});
/** A location as people write it. */
export type Address = schema.Infer<typeof address>;

/** An address read into its account, its path below it, and the state of the view showing it. */
export interface AddressParts {
    /** The account by handle or identifier, absent for an address relative to where it is read. */
    readonly account: string | undefined;
    /** The segments below the account, each a name, a key or a typed identifier. */
    readonly path: readonly string[];
    /** The state of the view showing what the address locates, such as `{ search: "ship" }`. */
    readonly state: Readonly<Record<string, string>>;
}

/** What a person looks at: an object, its view, the path below that, and the view's state. */
const location = schema.object({
    /** The object: an account, a space, an installation, a saved view or a task. */
    object: ObjectReference,
    /** The view showing it, null for its installation's main view or its strongest screen. */
    view: DeclarationName.nullable(),
    /** The path below an installation's view, the root for any other object. */
    path: schema.string().regex(/^\/[^?#]*$/u),
    /** The view's own state, as its query writes it. */
    state: schema.record(schema.string(), schema.string()),
});

/** What a person looks at: an object, its view, the path below that, and the view's state. */
export const Location = Object.assign(location, {
    /** Locate an object alone, at no view, with the state its address carries. */
    of(
        object: ObjectReference,
        state: Readonly<Record<string, string>> = {},
    ): schema.Infer<typeof location> {
        return { object, view: null, path: "/", state };
    },
});
/** What a person looks at. */
export type Location = schema.Infer<typeof Location>;

/** The page that shows a location: an installation's view and the path below it. */
export const ViewPage = schema.object({
    /** The installation's name in its space. */
    installation: InstallationName,
    /** The view's name. */
    view: DeclarationName,
    /** The path below the view. */
    path: schema.string().regex(/^\/[^?#]*$/u),
});
/** The page that shows a location. */
export type ViewPage = schema.Infer<typeof ViewPage>;
