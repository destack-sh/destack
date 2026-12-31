import { principal } from "@destack/access";
import { SpaceAddress } from "@destack/account/address";
import { LEVELS } from "@destack/environment";
import { DeclarationName, OriginPath } from "@destack/package";
import { type PackageFile, VERSION_PARAMETER } from "@destack/package/file";
import { InstallationName } from "@destack/object";
import { Catalog, LocaleTag } from "@destack/locale";
import { Digest, type DigestCrypto, schema, TimeZone, Version } from "@destack/schema";
import { Subject } from "@destack/sync";
import { ViewError } from "../error/error.ts";

/** The identifier of the script element with the view's context. */
export const CONTEXT_ELEMENT = "destack-view";

/** The query parameter of the command palette's path with the link of the window it opens over. */
export const FOCUS_PARAMETER = "focus";

/** The query parameter of the command palette's path with the command to run right away. */
export const ACTION_PARAMETER = "action";

/** The query parameter of a page's address with the access token signing its person in. */
export const TOKEN_PARAMETER = "token";

/** The query parameter of a view's address with a share link's secret. */
export const LINK_PARAMETER = "link";

/** The query parameter of a page with the origin of the installation of its space framing it. */
export const HOST_PARAMETER = "host";

/** The query parameter of a framed page with the category its shell opens its view in. */
export const CATEGORY_PARAMETER = "category";

/** The query parameter of a framed page with the panel of its view its shell opens. */
export const PANEL_PARAMETER = "panel";

/** The query parameter with the confirmation a person returns to its page with. */
export const CONFIRMATION_PARAMETER = "confirmation";

/** The query parameter with an extra window's identifier. */
export const WINDOW_PARAMETER = "window";

/** The query parameter of a page naming the lowest level its console logs, such as `debug`. */
export const LOG_PARAMETER = "log";

/** The query parameter with the link of the page's build, as a reload stream compares it. */
export const BUILD_PARAMETER = "build";

/** The query parameters of a scenario page's address, beside the page it shows. */
export const SCENARIO_PARAMETERS = [
    "name",
    "globals",
    "properties",
    "matrix",
    "start",
    "time",
    "view",
] as const;

/** The query parameters a page's hosts own, which a nested location leaves to them. */
export const HOSTED_PARAMETERS: ReadonlySet<string> = new Set([
    TOKEN_PARAMETER,
    HOST_PARAMETER,
    CATEGORY_PARAMETER,
    PANEL_PARAMETER,
    CONFIRMATION_PARAMETER,
    LOG_PARAMETER,
    BUILD_PARAMETER,
    ...SCENARIO_PARAMETERS,
]);

/** The event a reload stream sends once its origin serves another build than the page's. */
export const RELOAD_EVENT = "change";

/** The data of the reload event: the versions the origin serves now. */
export const ReloadVersions = schema.looseObject({
    /** The version of the page's package. */
    version: Version,
    /** The version of Destack. */
    destack: Version,
});
/** The data of the reload event: the versions the origin serves now. */
export type ReloadVersions = schema.Infer<typeof ReloadVersions>;

/** The scopes a host opens for a view, by their key in its context. */
export const CONTEXT_SCOPES = ["space", "account", "home"] as const;

/** A scope a host opens for a view. */
export type ContextScope = (typeof CONTEXT_SCOPES)[number];

/** The catalogs of one language that a page reads together. */
const catalogSet = schema.object({
    /** The language. */
    locale: LocaleTag,
    /** The digest of the catalogs, part of their address. */
    digest: Digest,
    /** The path of each catalog below the page's base. */
    paths: schema.array(schema.string()),
});

/** The catalogs of one language that a page reads together. */
export const CatalogSet = Object.assign(catalogSet, {
    /** Group the catalog files of a page by their language. */
    async group(
        files: readonly Pick<PackageFile, "path" | "digest">[],
        crypto: DigestCrypto,
    ): Promise<CatalogSet[]> {
        const byLocale = Map.groupBy(files, ({ path }) => Catalog.at(path)?.locale);

        return await Promise.all(
            [...byLocale].flatMap(([locale, listed]) =>
                locale === undefined
                    ? []
                    : [
                          CatalogSet.digest(listed, crypto).then((digest) => ({
                              locale,
                              digest,
                              paths: listed.map(({ path }) => path),
                          })),
                      ],
            ),
        );
    },

    /** Digest the catalog files of one address. */
    digest(
        files: readonly Pick<PackageFile, "path" | "digest">[],
        crypto: DigestCrypto,
    ): Promise<Digest> {
        return Digest.json(
            files.map(({ path, digest }) => [path, digest]),
            crypto,
        );
    },

    /** Address catalogs below a page's base, unchanging with their digest. */
    url(base: string, { digest, paths }: Partial<CatalogSet> & Pick<CatalogSet, "paths">): string {
        const query = new URLSearchParams(
            digest === undefined ? {} : { [VERSION_PARAMETER]: digest },
        );
        for (const path of paths) {
            query.append("path", path);
        }

        return `${base}${OriginPath.catalog}?${query.toString()}`;
    },
});
/** The catalogs of one language that a page reads together. */
export type CatalogSet = schema.Infer<typeof catalogSet>;

/** What the host gives a view: where and for whom it runs. */
const viewContext = schema.object({
    /** The installation serving the view. */
    installation: schema.object({
        /** The installation's id. */
        id: schema.identifier("installation"),
        /** The installation's name, as view addresses use it. */
        name: InstallationName,
    }),
    /** The space of the installation. */
    space: schema.identifier("space"),
    /** The account of the space. */
    account: schema.identifier("account"),
    /** The space's address, such as `@ada` or `@ada/work`. */
    address: SpaceAddress,
    /** The declared view's name. */
    view: DeclarationName,
    /** The image of the build the page was served from. */
    build: Digest,
    /** The build's image as its machine links it to the platform, whose modules the page runs. */
    link: Digest,
    /** The route path the page serves below, empty at its installation's own origin. */
    base: schema.string().regex(/^(?:\/[^\s?#/]+)*$/u),
    /** The path the view's routes sit below: the base, then the view's path for a named view. */
    root: schema.string().regex(/^(?:\/[^\s?#/]+)*$/u),
    /** The person using the view, or an anonymous visitor. */
    user: Subject,
    /** The person's session at the space, absent for a visitor and where the host has none. */
    session: schema.identifier("space-session").exactOptional(),
    /** The person's home space, absent where the host opens none for the view. */
    home: schema.identifier("space").exactOptional(),
    /** The language and region the page renders in: the person's own, else the visitor's. */
    locale: LocaleTag,
    /** The time zone the page writes instants in: the person's own, else UTC for a visitor. */
    timeZone: TimeZone,
    /** The computer's device whose local objects the page opens, absent for none. */
    device: schema.identifier("device").exactOptional(),
    /** The universe's origin, serving its issuer, packages and APIs. */
    universe: schema.url(),
    /** The origin of Home's account pages, such as `https://destack.app`. */
    pages: schema.url(),
    /** The catalogs the page's builds serve, each language's together. */
    catalogs: schema.array(catalogSet),
    /** The lowest level of the log records the page and its worker emit, info when absent. */
    logLevel: schema.enum(LEVELS).exactOptional(),
});

/** The view name in a scenario page's context. */
export const SCENARIO_VIEW = "scenario";

/** The address of a scenario page's space, the account's home under the fixtures' handle. */
export const SCENARIO_ADDRESS = "@example";

/** What the host gives a view: where and for whom it runs. */
export const ViewContext = Object.assign(viewContext, {
    /** Read one of a context's scopes, or its person's own, asking a visitor to sign in. */
    scope(context: ViewContext, name: ContextScope | "user"): string {
        // read the person's own scope, else one the host opens
        const isPerson = principal.user.is(context.user);
        const found = name === "user" ? (isPerson ? context.user.id : undefined) : context[name];

        // ask a visitor to sign in for a missing scope
        if (found === undefined && !isPerson) {
            throw ViewError.of(
                "SCOPE_UNAUTHENTICATED",
                `authentication required: a visitor cannot open '${name}'`,
            );
        }
        // refuse a scope the host does not open
        else if (found === undefined) {
            throw ViewError.of(
                "SCOPE_BLOCKED",
                `cannot open '${name}': the host does not open it for this view`,
            );
        }

        return found;
    },
});
/** What the host gives a view. */
export type ViewContext = schema.Infer<typeof viewContext>;
