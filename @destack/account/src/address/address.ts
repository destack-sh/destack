import { Forwarded, HostAddress, TIMEOUT_HEADER } from "@destack/environment";
import { type Identifier, present, schema } from "@destack/schema";
import { AccountHandle, HANDLE_LENGTH } from "./handle.ts";
import { MachineName } from "../object/machine.ts";
import { HOME_INSTALLATION, HOME_SPACE } from "../object/account.ts";
import { Hostname } from "../object/domain.ts";
import { EDITION_HEADER, InstallationName, PackageMount, VERSION_HEADER } from "@destack/object";
import { BOOKMARK_HEADER } from "@destack/object/client";
import { RepositoryName } from "@destack/package";
import { ObjectReference } from "@destack/sync";
import { Label } from "./label.ts";
import { STOP_PATH } from "../authentication/path.ts";

/** The longest DNS label, which one wildcard certificate covers (RFC 1035 2.3.4). */
const LABEL_LENGTH = 63;

/** The longest space or branch name, sized with `HANDLE_LENGTH` to fit one label. */
export const SPACE_NAME_LENGTH = 20;

/** The hexadecimal characters of a label digest, 40 bits that tell one space's branches apart. */
const DIGEST_LENGTH = 10;

/** The pattern of a label digest. */
const DIGEST_PATTERN = new RegExp(`^[0-9a-f]{${DIGEST_LENGTH}}$`, "u");

/** The offset basis of 64-bit FNV-1a. */
const FNV_OFFSET_BASIS = 0xcbf29ce484222325n;

/** The prime of 64-bit FNV-1a. */
const FNV_PRIME = 0x100000001b3n;

/** The mask truncating an FNV-1a hash to 64 bits. */
const FNV_MASK = 0xffffffffffffffffn;

/** The hexadecimal characters of a 64-bit hash. */
const FNV_HEX_LENGTH = 16;

/** The sigil starting an account's address, as in `@florian`. */
const HANDLE_SIGIL = "@";

/** The separator between the names in a label, as in `notes--personal--florian`. */
const NAME_SEPARATOR = "--";

/** The separator between a branch and its space in a label. */
const BRANCH_SEPARATOR = "---";

/** The first name of a space's S3 label, before its identifier. */
const S3_NAME = "s3";

/** The pattern of a name separator: a hyphen pair with no third hyphen beside it. */
const NAME_SEPARATOR_PATTERN = /(?<!-)--(?!-)/u;

/** The identifier schema of machines. */
const MACHINE_IDENTIFIER = schema.identifier("machine");

/** The identifier schema of spaces. */
const SPACE_IDENTIFIER = schema.identifier("space");

/** The domain of a loopback machine's installation origins, apart from a universe's own. */
export const LOOPBACK_DOMAIN = "space.localhost";

/** The path of the universe's npm addresses below its origin. */
const NPM_PATH = "/.npm";

/** The path of the universe's issuer below its origin, the account's oauth mount. */
export const OAUTH_PATH = "/oauth";

/** The path of the phone app's redirect below Home's origin, which iOS opens the app at. */
const MOBILE_PATH = "/mobile/callback";

/** The redirect of a local universe's phone app, as iOS opens apps only at https origins. */
const MOBILE_LOCAL_REDIRECT = "app.destack.mobile:/callback";

/** The path of destack.json's JSON Schema below the universe's origin. */
const SCHEMA_PATH = "/schemas/destack.json";

/** The paths of the universe's MCP Streamable HTTP endpoint and RFC 9728 metadata. */
const MCP_PATHS: ReadonlySet<string> = new Set([
    "/mcp",
    "/mcp/readonly",
    "/.well-known/oauth-protected-resource",
    "/.well-known/oauth-protected-resource/mcp",
    "/.well-known/oauth-protected-resource/mcp/readonly",
]);

/** The universe's account pages: the names of Home's views, each answering at `/<name>`. */
export const UNIVERSE_PAGES = {
    start: "start",
    connect: "connect",
    signIn: "sign-in",
    confirm: "confirm",
    factor: "factor",
    signUp: "sign-up",
    signOut: "sign-out",
    consent: "consent",
    verification: "verification",
    grants: "grants",
    stop: "stop",
    security: "security",
    notificationSettings: "notification-settings",
} as const;

/** A slash or a backslash that a path encodes, which no link of the universe has. */
const ENCODED_SEPARATOR = /%(?:2f|5c)/iu;

/** The query parameter for the Home address a universe page goes back to. */
export const RETURN_PARAMETER = "return";

/** The path at the universe's origin linking to an object wherever its space answers. */
export const ObjectPermalink = {
    /** Write the permalink path of an object. */
    of(object: ObjectReference): string {
        const { packageId, type, scope, id } = object;

        return `/object/${packageId}/${type}/${scope}/${id}`;
    },

    /** Read the object a permalink path links to, undefined for any other path. */
    from(pathname: string): ObjectReference | undefined {
        // read the four segments after the permalink's name
        const [, name, packageId, type, scope, id, ...rest] = pathname.split("/");
        if (name !== "object" || rest.length > 0) {
            return undefined;
        }

        // check each part by its shape
        const parsed = ObjectReference.safeParse({ packageId, type, scope, id });

        return parsed.success ? parsed.data : undefined;
    },
};

/** What a path at the universe's origin addresses. */
export type UniversePath =
    | "issuer"
    | "stop"
    | "link"
    | "object"
    | "npm"
    | "schema"
    | "mcp"
    | "package";

/** A link at the universe's origin: an account's app or repository. */
export type UniverseLink =
    | {
          /** An app's view at `/@<handle>/<space>/<app>/<path>`, Home's at `/@<handle>/<space>`. */
          readonly kind: "app";
          /** The installation the link opens. */
          readonly installation: InstallationOrigin;
          /** The path of the view below the installation's origin, such as `/board`, or empty. */
          readonly path: string;
      }
    | {
          /** A Git repository, at `/@<handle>/<name>.git`, forwarded to its registry. */
          readonly kind: "repository";
          /** The account's handle. */
          readonly handle: string;
          /** The repository's name within the account. */
          readonly name: RepositoryName;
          /** The Git path below the repository, such as `/info/refs`, or empty. */
          readonly path: string;
      };

/** A universe's address: its origin, and the parent domains of its Home, spaces and machines. */
export class UniverseOrigin {
    /** A universe's address as JSON: its origin and its domains. */
    static readonly schema = schema.object({
        /** The universe's origin, its issuer's, such as `https://universe.destack.app`. */
        origin: schema.url(),
        /** The domains the universe serves beside its origin's. */
        domains: schema.object({
            /** The domain of Home's account pages, such as `destack.app`. */
            home: Hostname,
            /** The domain of spaces' views, such as `destack.space`. */
            space: Hostname,
            /** The domain of machines, such as `destack.computer`. */
            machine: Hostname,
            /** The domain of the universe's site, such as `destack.sh`. */
            site: Hostname,
        }),
    });

    /** The universe's origin, its issuer's, such as `https://destack.app`. */
    readonly origin: string;
    /** The domains the universe serves beside its origin's: its spaces', machines' and site's. */
    readonly domains: schema.Infer<typeof UniverseOrigin.schema>["domains"];

    /** Address a universe at its origin, with the domains its names answer below. */
    constructor(origin: string, domains: UniverseOrigin["domains"]) {
        this.origin = new URL(origin).origin;
        this.domains = domains;
    }

    /** Read a universe's address from its JSON. */
    static of(address: schema.Infer<typeof UniverseOrigin.schema>): UniverseOrigin {
        return new UniverseOrigin(address.origin, address.domains);
    }

    /** Build the issuer URL of the universe at an origin, such as `https://destack.app/oauth`. */
    static issuer(origin: string): string {
        return `${new URL(origin).origin}${OAUTH_PATH}`;
    }

    /** Build the npm address of a universe at an origin, below the universe's identifier. */
    static npm(origin: string, id: Identifier<"universe">): string {
        return `${new URL(origin).origin}${NPM_PATH}/${id}`;
    }

    /** Read what a path addresses below a universe's origin. */
    static path(pathname: string): UniversePath | undefined {
        // read the paths the universe answers before the issuer's, which they are below
        if (pathname === `${OAUTH_PATH}${STOP_PATH}`) {
            return "stop";
        } else if (pathname === OAUTH_PATH || pathname.startsWith(`${OAUTH_PATH}/`)) {
            return "issuer";
        } else if (UniverseOrigin.link(pathname) !== undefined) {
            return "link";
        } else if (ObjectPermalink.from(pathname) !== undefined) {
            return "object";
        } else if (pathname.startsWith(`${NPM_PATH}/`)) {
            return "npm";
        } else if (pathname === SCHEMA_PATH) {
            return "schema";
        } else if (MCP_PATHS.has(pathname)) {
            return "mcp";
        } else if (PackageMount.parse(pathname) !== undefined) {
            return "package";
        }

        return undefined;
    }

    /** Read the app view or repository link a path holds below `/@<handle>`. */
    static link(pathname: string): UniverseLink | undefined {
        // split the path below its `@`
        const [handle, space, name, ...rest] = pathname.replace(/\/$/u, "").split("/").slice(1);
        if (handle === undefined || !handle.startsWith("@")) {
            return undefined;
        }
        const account = handle.slice(1);
        const isHandle = AccountHandle.safeParse(account).success;
        const repository = RepositoryName.safeParse(space?.replace(/\.git$/u, ""));
        const below = [name, ...rest].filter((each) => each !== undefined);
        const app = name ?? HOME_INSTALLATION;

        // read a repository with the Git path below it
        if (isHandle && space?.endsWith(".git") === true && repository.success) {
            const path = below.length === 0 ? "" : `/${below.join("/")}`;

            return { kind: "repository", handle: account, name: repository.data, path };
        }
        // read an app with the path of its view below it, Home for the space alone
        else if (
            isHandle &&
            space !== undefined &&
            SpaceName.safeParse(space).success &&
            InstallationName.safeParse(app).success
        ) {
            const path = rest.length === 0 ? "" : `/${rest.join("/")}`;

            return { kind: "app", installation: { name: app, space, handle: account }, path };
        }

        return undefined;
    }

    /** The URL of the universe's issuer, such as `https://destack.app/oauth`. */
    get issuer(): string {
        return UniverseOrigin.issuer(this.origin);
    }

    /** Build the URL at which Git reads and writes a repository. */
    static repository(origin: string, handle: string, name: string): string {
        return new URL(`/@${handle}/${name}.git`, origin).href;
    }

    /** Build the path of one of the universe's pages, such as `/sign-in`. */
    static page(page: keyof typeof UNIVERSE_PAGES): string {
        return `/${UNIVERSE_PAGES[page]}`;
    }

    /** Add a return to `here` to the URL of a universe page, leaving other URLs as they are. */
    static leave(url: string, universe: string, here: string): string {
        // leave another site's URL as it is
        const target = new URL(url);
        if (target.origin !== new URL(universe).origin) {
            return target.href;
        }

        // set the return address
        target.searchParams.set(RETURN_PARAMETER, here);

        return target.href;
    }

    /** Write anew the object or app an address links at a universe, undefined for any other. */
    static linked(address: string, universe: string): string | undefined {
        // require an address at the universe's origin, without an encoded separator
        const { origin } = new URL(universe);
        const url = URL.parse(address);
        if (url === null || url.origin !== origin || ENCODED_SEPARATOR.test(url.pathname)) {
            return undefined;
        }

        // write the path from what it links, without a query
        const object = ObjectPermalink.from(url.pathname);
        const link = UniverseOrigin.link(url.pathname);
        if (object !== undefined) {
            return `${origin}${ObjectPermalink.of(object)}`;
        } else if (link?.kind === "app") {
            const { installation, path } = link;

            return `${origin}${SpaceAddress.link(installation, `/${installation.name}${path}`)}`;
        } else {
            return undefined;
        }
    }

    /** Redirect public universe paths arriving at Home's origin with 307, absent elsewhere. */
    redirect(request: Request): Response | undefined {
        // leave requests to the universe itself or non-universe paths alone
        const url = new URL(request.url);
        if (url.origin !== this.pages || this.pages === this.origin) {
            return undefined;
        }
        const kind = UniverseOrigin.path(url.pathname);
        if (kind === "link" || kind === "object" || kind === "npm" || kind === "schema") {
            return new Response(null, {
                status: 307,
                headers: {
                    location: `${this.origin}${url.pathname}${url.search}`,
                },
            });
        }

        return undefined;
    }

    /** The origin of Home's account pages, such as `https://destack.app`. */
    get pages(): string {
        return this.url(this.domains.home);
    }

    /** The redirect of the universe's phone app, which no other app receives (RFC 8252 7.2). */
    get mobileRedirect(): string {
        const { pages } = this;

        return pages.startsWith("https:") ? `${pages}${MOBILE_PATH}` : MOBILE_LOCAL_REDIRECT;
    }

    /** Build the URL of one of Home's account pages, such as `https://destack.app/sign-in`. */
    page(page: keyof typeof UNIVERSE_PAGES): URL {
        return new URL(UniverseOrigin.page(page), this.pages);
    }

    /** The universe's own domain, its origin's host name. */
    get domain(): string {
        return new URL(this.origin).hostname;
    }

    /** Read what a URL addresses at the universe's origin. */
    serves(url: string): UniversePath | undefined {
        const { origin, pathname } = new URL(url);

        return origin === this.origin ? UniverseOrigin.path(pathname) : undefined;
    }

    /** Report whether a hostname or wildcard lies at or below one of the universe's domains. */
    covers(hostname: string): boolean {
        return [this.domain, ...Object.values(this.domains)].some(
            (domain) => hostname === domain || hostname.endsWith(`.${domain}`),
        );
    }

    /** Write the URL a name below the universe's domains answers at: its scheme and port. */
    url(hostname: string): string {
        const url = new URL(this.origin);
        url.hostname = hostname;

        return url.origin;
    }

    /** Write the URL a machine answers at below the machines' domain, by its identifier. */
    machine(machineId: Identifier<"machine">): string {
        return this.url(MachineOrigin.format(machineId, this.domains.machine));
    }

    /** Write the URL an installation origin answers at on a machine. */
    installation(origin: InstallationOrigin, machine: string): string {
        return this.#at((domain) => InstallationOrigin.format(origin, domain), machine);
    }

    /** Write the URL a space origin answers at on a machine. */
    space(origin: SpaceOrigin, machine: string): string {
        return this.#at((domain) => SpaceOrigin.format(origin, domain), machine);
    }

    /** Read the space whose Home answers at a URL's origin, on this computer too. */
    home(url: URL): SpaceOrigin | undefined {
        return (
            SpaceOrigin.parse(url.hostname, this.domains.space) ??
            SpaceOrigin.parse(url.hostname, LOOPBACK_DOMAIN)
        );
    }

    /** Write the URL a hostname answers at, a loopback machine's below its own port. */
    #at(hostname: (domain: string) => string, machine: string): string {
        // keep a loopback machine's port below the loopback domain
        const url = new URL(machine);
        if (url.hostname === LOOPBACK_DOMAIN || HostAddress.isLoopback(url.hostname)) {
            url.hostname = hostname(LOOPBACK_DOMAIN);

            return url.origin;
        }

        return this.url(hostname(this.domains.space));
    }

    /** Write the universe's address as JSON. */
    toJSON(): schema.Infer<typeof UniverseOrigin.schema> {
        return { origin: this.origin, domains: this.domains };
    }

    /** Request headers Home pages send to the universe, shared by CORS preflight and clients. */
    static readonly corsRequestHeaders: readonly string[] = [
        "accept",
        "authorization",
        "content-type",
        "traceparent",
        "tracestate",
        BOOKMARK_HEADER,
        EDITION_HEADER,
        TIMEOUT_HEADER,
        VERSION_HEADER,
    ];

    /** Response headers the universe exposes to Home pages across origins. */
    static readonly corsResponseHeaders: readonly string[] = [BOOKMARK_HEADER];
}

/** A machine of an account: `<machine>--<handle>.destack.computer`. */
export interface MachineAddress {
    /** The machine's name within its account. */
    readonly machine: string;
    /** The handle of the account the machine belongs to. */
    readonly handle: string;
}

/** Read machine addresses from server names. */
export const MachineAddress = {
    /** Read the machine address of a server name under a domain, absent for any other name. */
    parse(serverName: string, domain: string): MachineAddress | undefined {
        // take the two names of the label below the domain
        const label = labelBelow(serverName, domain);
        const [machine, handle, ...rest] = label?.split(NAME_SEPARATOR_PATTERN) ?? [];
        const isValid =
            machine !== undefined &&
            handle !== undefined &&
            rest.length === 0 &&
            MachineName.safeParse(machine).success &&
            AccountHandle.safeParse(handle).success;

        return isValid ? { machine, handle } : undefined;
    },

    /** Write the server name of a machine address under a domain. */
    format(address: MachineAddress, domain: string): string {
        return `${address.machine}${NAME_SEPARATOR}${address.handle}.${domain}`;
    },
};

/** Read and write a machine's origin below the machines' domain, by its unchanging identifier. */
export const MachineOrigin = {
    /** Read the machine of an origin's host name under a domain, absent for any other name. */
    parse(hostname: string, domain: string): Identifier<"machine"> | undefined {
        const parsed = MACHINE_IDENTIFIER.safeParse(labelBelow(hostname, domain));

        return parsed.success ? parsed.data : undefined;
    },

    /** Write the host name of a machine's origin under a domain. */
    format(machine: Identifier<"machine">, domain: string): string {
        return `${machine}.${domain}`;
    },
};

/** A space's name within its account: a label of at most 20 characters. */
export const SpaceName = Object.assign(Label.schema(SPACE_NAME_LENGTH), {
    /** Make a space's title the name suggested for its address, empty without its characters. */
    slug(title: string): string {
        return Label.slug(title, SPACE_NAME_LENGTH);
    },

    /** Read a name, or its first numbered variant that is free. */
    free(name: string, taken: ReadonlySet<string>): string {
        return Label.free(name, taken, SPACE_NAME_LENGTH);
    },
});

/** A space's address: its account's handle, then its name unless it is the home. */
export const SpaceAddress = Object.assign(
    schema
        .string()
        .regex(
            /^@[a-z0-9]+(?:-[a-z0-9]+)*(?:\/[a-z0-9]+(?:-[a-z0-9]+)*)?$/u,
            "space addresses are @handle for an account's home, else @handle/space: lowercase letters, digits and single inner hyphens",
        )
        .regex(
            new RegExp(
                `^@[a-z0-9-]{1,${HANDLE_LENGTH}}(?:/[a-z0-9-]{1,${SPACE_NAME_LENGTH}})?$`,
                "u",
            ),
            `handles take at most ${HANDLE_LENGTH} characters, space names ${SPACE_NAME_LENGTH}`,
        )
        .regex(
            new RegExp(`^@[^/]+(?:/${otherThan(HOME_SPACE)})?$`, "u"),
            `the home is @handle alone, never @handle/${HOME_SPACE}`,
        ),
    {
        /** Write the address of a space origin, leaving out its branch and the home's name. */
        of(origin: Pick<SpaceOrigin, "space" | "handle">): string {
            return origin.space === HOME_SPACE
                ? `${HANDLE_SIGIL}${origin.handle}`
                : `${HANDLE_SIGIL}${origin.handle}/${origin.space}`;
        },

        /** Write the universe's link to a path within a space, as `UniverseOrigin.link` reads. */
        link(origin: Pick<SpaceOrigin, "space" | "handle">, path: string): string {
            return `/${HANDLE_SIGIL}${origin.handle}/${origin.space}${path}`;
        },

        /** Read the origin of the space of an address. */
        origin(address: SpaceAddress): SpaceOrigin {
            return present(readAddress(address), `the space ${address}`);
        },
    },
);
/** A space's address. */
export type SpaceAddress = schema.Infer<typeof SpaceAddress>;

/** The origin a space answers at. */
export interface SpaceOrigin {
    /** The branch as the label writes it: its name, or the digest of a name too long for it. */
    readonly branch?: string;
    /** The space's name within its account. */
    readonly space: string;
    /** The handle of the space's account. */
    readonly handle: string;
}

/** The origin an installation answers at, serving its views and its package. */
export type InstallationOrigin = SpaceOrigin &
    (
        | {
              /** The installation's name. */
              readonly name: string;
              /** Absent beside a name. */
              readonly digest?: never;
          }
        | {
              /** The digest of the name and branch of a label longer than 63 characters. */
              readonly digest: string;
              /** Absent beside a digest. */
              readonly name?: never;
              /** Absent beside a digest. */
              readonly branch?: never;
          }
    );

/** Read and write installation origins under a domain. */
export const InstallationOrigin = {
    /** Read the installation origin of a hostname under a domain, or of a bare one without it. */
    parse(hostname: string, domain?: string): InstallationOrigin | undefined {
        // split the label at its branch separator and read its space and handle
        const { before, names } = splitLabel(hostname, domain);
        const [first, ...after] = names;
        const space = readSpace(before === undefined ? after : names);
        const [name, branch, ...rest] = before?.split(NAME_SEPARATOR_PATTERN) ?? [];

        // refuse a label without a space
        if (space === undefined) {
            return undefined;
        }
        // read the name of the space itself
        else if (before === undefined) {
            const isValid = first !== undefined && InstallationName.safeParse(first).success;

            return isValid ? { name: first, ...space } : undefined;
        }
        // read the name and branch of a readable branch
        else if (branch !== undefined) {
            const isValid =
                rest.length === 0 &&
                InstallationName.safeParse(name).success &&
                SpaceName.safeParse(branch).success;

            return isValid && name !== undefined ? { name, branch, ...space } : undefined;
        }
        // read the digest of a name and branch too long for the label
        else {
            return DIGEST_PATTERN.test(before) ? { digest: before, ...space } : undefined;
        }
    },

    /** Write the hostname an installation origin answers at under a domain. */
    format(origin: InstallationOrigin, domain?: string): string {
        // write the label of the installation, a branch or a branch digest
        const label =
            origin.digest !== undefined
                ? branchedLabel(origin.digest, origin)
                : origin.branch === undefined
                  ? installationLabel(origin)
                  : branchedLabel(`${origin.name}${NAME_SEPARATOR}${origin.branch}`, origin);

        return domain === undefined ? label : `${label}.${domain}`;
    },

    /** Read the installation origin of a request under a domain. */
    of(request: Request, domain: string): InstallationOrigin | undefined {
        return InstallationOrigin.parse(Forwarded.hostname(request), domain);
    },

    /** Report whether two origins are installations of one space, on one domain and port. */
    isSameSpace(left: URL, right: URL): boolean {
        // read each origin's installation and the domain after its first label
        const [leftLabel = "", ...leftDomain] = left.hostname.split(".");
        const [rightLabel = "", ...rightDomain] = right.hostname.split(".");
        const first = SpaceOrigin.read(leftLabel);
        const second = SpaceOrigin.read(rightLabel);

        // compare the space, handle and branch, and where both are served
        return (
            first !== undefined &&
            second !== undefined &&
            first.space === second.space &&
            first.handle === second.handle &&
            first.branch === second.branch &&
            leftDomain.join(".") === rightDomain.join(".") &&
            left.protocol === right.protocol &&
            left.port === right.port
        );
    },

    /** Write the origin of another installation of a URL's space, on its domain and port. */
    sibling(url: URL, name: string): string {
        // read the URL's space
        const [label = "", ...domain] = url.hostname.split(".");
        const { space, handle, branch } = present(
            SpaceOrigin.read(label),
            `the space of '${url.host}'`,
        );

        // write the other installation's label in its place
        const sibling = new URL(url.origin);
        const formatted = InstallationOrigin.format({
            space,
            handle,
            name,
            ...(branch === undefined ? {} : { branch }),
        });
        sibling.hostname = [formatted, ...domain].join(".");

        return sibling.origin;
    },
};

/** Read and write space origins under a domain. */
export const SpaceOrigin = {
    /** Read the space origin of a hostname under a domain, or of a bare one without it. */
    parse(hostname: string, domain?: string): SpaceOrigin | undefined {
        // read the space
        const { before, names } = splitLabel(hostname, domain);
        const space = readSpace(names) ?? readHandle(names);
        if (space === undefined) {
            return undefined;
        }

        // read the branch by its name or digest
        const isBranch = before === undefined || SpaceName.safeParse(before).success;

        return isBranch
            ? { ...(before === undefined ? {} : { branch: before }), ...space }
            : undefined;
    },

    /** Read the space of a space or an installation origin under a domain. */
    read(hostname: string, domain?: string): SpaceOrigin | undefined {
        // read a space origin as it is
        const space = SpaceOrigin.parse(hostname, domain);
        if (space !== undefined) {
            return space;
        }

        // refuse a hostname of neither
        const installation = InstallationOrigin.parse(hostname, domain);
        if (installation === undefined) {
            return undefined;
        }

        // read an installation's space and branch
        const branch = installation.branch ?? installation.digest;
        const { space: name, handle } = installation;

        return { space: name, handle, ...(branch === undefined ? {} : { branch }) };
    },

    /** Write the origin of a URL's space, on its domain and port. */
    sibling(url: URL): string {
        // read the URL's space
        const [label = "", ...domain] = url.hostname.split(".");
        const space = present(SpaceOrigin.read(label), `the space of '${url.host}'`);

        // write the space's label in its place
        const sibling = new URL(url.origin);
        sibling.hostname = [SpaceOrigin.format(space), ...domain].join(".");

        return sibling.origin;
    },

    /** Read the installation serving a space origin: the space's Home. */
    installation(origin: SpaceOrigin): InstallationOrigin {
        return { ...origin, name: HOME_INSTALLATION };
    },

    /** Read the space of a request's space or installation origin under a domain. */
    of(request: Request, domain: string): SpaceOrigin | undefined {
        return SpaceOrigin.read(Forwarded.hostname(request), domain);
    },

    /** Write the hostname a space origin answers at under a domain. */
    format(origin: SpaceOrigin, domain?: string): string {
        // write a branch's label
        let label: string;
        if (origin.branch !== undefined) {
            label = branchedLabel(origin.branch, origin);
        }
        // write the home space's label
        else if (origin.space === HOME_SPACE) {
            label = origin.handle;
        }
        // write another space's label
        else {
            label = `${origin.space}${NAME_SEPARATOR}${origin.handle}`;
        }

        return domain === undefined ? label : `${label}.${domain}`;
    },
};

/** Read and write the origins of spaces' buckets over S3: `s3--<space>` below a domain. */
export const S3Origin = {
    /** Read the space of an S3 origin's host name under a domain, absent for any other name. */
    parse(hostname: string, domain: string): Identifier<"space"> | undefined {
        // take the identifier after the S3 name in the label below the domain
        const [name, space, ...rest] =
            labelBelow(hostname, domain)?.split(NAME_SEPARATOR_PATTERN) ?? [];
        const parsed = SPACE_IDENTIFIER.safeParse(space);

        return name === S3_NAME && rest.length === 0 && parsed.success ? parsed.data : undefined;
    },

    /** Write the host name of a space's S3 origin under a domain. */
    format(space: Identifier<"space">, domain: string): string {
        return `${S3_NAME}${NAME_SEPARATOR}${space}.${domain}`;
    },

    /** Read the space of a request's S3 origin under a domain, the forwarded host first. */
    of(request: Request, domain: string): Identifier<"space"> | undefined {
        return S3Origin.parse(Forwarded.hostname(request), domain);
    },
};

/** Write an installation's label. */
function installationLabel(origin: {
    readonly name: string;
    readonly space: string;
    readonly handle: string;
}): string {
    return [origin.name, origin.space, origin.handle].join(NAME_SEPARATOR);
}

/** Write a branch's label. */
function branchedLabel(before: string, origin: SpaceOrigin): string {
    // use the readable label while it fits
    const after = `${BRANCH_SEPARATOR}${origin.space}${NAME_SEPARATOR}${origin.handle}`;
    const readable = `${before}${after}`;

    return readable.length <= LABEL_LENGTH ? readable : `${labelDigest(before)}${after}`;
}

/** Read the home space of a handle. */
function readHandle(names: readonly string[]): Pick<SpaceOrigin, "space" | "handle"> | undefined {
    // read one valid handle
    const [handle, ...rest] = names;
    const isHandle =
        handle !== undefined && rest.length === 0 && AccountHandle.safeParse(handle).success;

    return isHandle ? { space: HOME_SPACE, handle } : undefined;
}

/** Match a segment other than a word as RE2 can: longer, shorter, or differing at a character. */
function otherThan(word: string): string {
    // match a longer segment, or one that differs at a character after a shared prefix
    const differing = Array.from(word, (character, index) => {
        const prefix = word.slice(0, index);
        const rest = index === 0 ? "[^/]*" : "(?:[^/]*)";

        return `${prefix}[^${character}/]${rest}`;
    });
    const shorter = Array.from(word.slice(1), (_, index) => word.slice(0, index + 1));

    return `(?:${[...differing, ...shorter, `${word}[^/]+`].join("|")})`;
}

/** Read the handle and the space of a space address, the home's for a handle alone. */
function readAddress(text: string): Pick<SpaceOrigin, "space" | "handle"> | undefined {
    // split the sigil, the handle and the optional space name
    const [handle, space = HOME_SPACE, ...rest] = text.startsWith(HANDLE_SIGIL)
        ? text.slice(HANDLE_SIGIL.length).split("/")
        : [];
    const isValid =
        rest.length === 0 &&
        handle !== undefined &&
        AccountHandle.safeParse(handle).success &&
        SpaceName.safeParse(space).success &&
        !text.endsWith(`/${HOME_SPACE}`);

    return isValid ? { space, handle } : undefined;
}

/** Read a space's name and handle from the last two names of a label, absent for other names. */
function readSpace(names: readonly string[]): Pick<SpaceOrigin, "space" | "handle"> | undefined {
    // take the last two names as a valid space and handle
    const [space, handle, ...rest] = names;
    const isValid =
        rest.length === 0 &&
        space !== undefined &&
        handle !== undefined &&
        SpaceName.safeParse(space).success &&
        AccountHandle.safeParse(handle).success;

    return isValid ? { space, handle } : undefined;
}

/** Split the label of a hostname below a domain. */
function splitLabel(
    hostname: string,
    domain: string | undefined,
): { readonly before?: string; readonly names: string[] } {
    // take the label below the domain
    const label = labelBelow(hostname, domain);
    if (label === undefined) {
        return { names: [] };
    }

    // split the label at the first branch separator
    const separator = label.indexOf(BRANCH_SEPARATOR);
    const after = separator < 0 ? label : label.slice(separator + BRANCH_SEPARATOR.length);
    const names = after.split(NAME_SEPARATOR_PATTERN);

    return separator < 0 ? { names } : { before: label.slice(0, separator), names };
}

/** Digest a label piece too long for 63 characters. */
function labelDigest(text: string): string {
    // fold each UTF-8 byte into the hash
    let hash = FNV_OFFSET_BASIS;
    for (const byte of new TextEncoder().encode(text)) {
        hash = ((hash ^ BigInt(byte)) * FNV_PRIME) & FNV_MASK;
    }

    return hash.toString(16).padStart(FNV_HEX_LENGTH, "0").slice(0, DIGEST_LENGTH);
}

/** Take the one label of a hostname below a domain, or a bare one without it. */
function labelBelow(hostname: string, domain: string | undefined): string | undefined {
    // take the label before the domain, refusing more than one
    const suffix = domain === undefined ? "" : `.${domain}`;
    const label = hostname.slice(0, hostname.length - suffix.length);
    const isLabel = hostname.endsWith(suffix) && !label.includes(".");

    return isLabel ? label : undefined;
}
