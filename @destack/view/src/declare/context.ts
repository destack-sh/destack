import { principal } from "@destack/access";
import { SpaceAddress } from "@destack/account/address";
import { PackageMount } from "@destack/object";
import { DeclarationName, OriginPath } from "@destack/package";
import { Digest, schema } from "@destack/schema";
import { ObjectReference, Subject } from "@destack/sync";
import { ViewError } from "../error/error.ts";
import type { PageHead } from "./render.ts";

/** A scope: the universe, or an identifier such as `space-<uuid>`. */
const SCOPE_SEGMENT =
    /^(?:universe|[a-z][a-z0-9]*(?:-[a-z0-9]+)*-[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})$/u;

/** The same-origin path of a scope, below which a page calls its packages. */
export const ScopePath = {
    /** Write a scope's path, such as `/.destack/space-<uuid>`, the packages' mounts below it. */
    of(scope: string): `${typeof OriginPath.root}/${string}` {
        return `${OriginPath.root}/${scope}`;
    },

    /** Write the path of a package's mount below a scope's path, where its store serves. */
    package(scope: string, packageId: string): string {
        return `${ScopePath.of(scope)}${PackageMount.path(packageId)}`;
    },

    /** Read the scope a path addresses and the path below it, absent for another reserved path. */
    parse(pathname: string): { readonly scope: string; readonly path: string } | undefined {
        // take the first segment below the root as a scope, refusing the other reserved names
        if (!pathname.startsWith(`${OriginPath.root}/`)) {
            return undefined;
        }
        const [scope = "", ...rest] = pathname.slice(OriginPath.root.length + 1).split("/");

        return SCOPE_SEGMENT.test(scope) ? { scope, path: `/${rest.join("/")}` } : undefined;
    },
};

/** The identifier of the script element with the view's context. */
export const CONTEXT_ELEMENT = "destack-view";

/** The query parameter of the command palette's path with the link of the window it opens over. */
export const FOCUS_PARAMETER = "focus";

/** The query parameter of the command palette's path with the command to run right away. */
export const ACTION_PARAMETER = "action";

/** The query parameter of the open path with the address to open. */
export const ADDRESS_PARAMETER = "address";

/** The query parameter of a view's address with the access token launching it. */
export const TOKEN_PARAMETER = "token";

/** The query parameter of a view's address with a share link's secret. */
export const LINK_PARAMETER = "link";

/** The query parameter of a page with the origin of the installation of its space framing it. */
export const HOST_PARAMETER = "host";

/** The query parameter of a framed page with the category its shell opens its view in. */
export const CATEGORY_PARAMETER = "category";

/** The query parameter of a page naming the lowest level its console logs, such as `debug`. */
export const LOG_PARAMETER = "log";

/** The query parameter of a reload stream with the image of the page's build. */
export const BUILD_PARAMETER = "build";

/** The event a reload stream sends once its origin serves another build than the page's. */
export const RELOAD_EVENT = "change";

/** The scopes a host opens for a view, by their key in its context. */
export const CONTEXT_SCOPES = ["space", "account", "home"] as const;

/** A scope a host opens for a view. */
export type ContextScope = (typeof CONTEXT_SCOPES)[number];

/** What the host gives a view: where and for whom it runs. */
const viewContext = schema.object({
    /** The installation serving the view. */
    installation: schema.string().min(1),
    /** The space of the installation. */
    space: schema.string().min(1),
    /** The account of the space. */
    account: schema.string().min(1),
    /** The space's address, such as `@ada` or `@ada/work`. */
    address: SpaceAddress,
    /** The declared view's name. */
    view: DeclarationName,
    /** The image of the build the page was served from. */
    build: Digest,
    /** The route path the page serves below, empty at its installation's own origin. */
    base: schema.string().regex(/^(?:\/[^\s?#/]+)*$/u),
    /** The person using the view, or an anonymous visitor. */
    user: Subject,
    /** The person's home space, absent where the host opens none for the view. */
    home: schema.string().min(1).exactOptional(),
    /** The computer's device whose local objects the page opens, absent for none. */
    device: schema.string().min(1).exactOptional(),
    /** The objects the page's address opens, by the parameter of the screen showing them. */
    objects: schema.record(schema.string(), ObjectReference),
    /** The universe's origin, whose pages keep the person's account. */
    universe: schema.url(),
    /** The catalogs the page's builds serve, by path below its base. */
    catalogs: schema.array(schema.string()),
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

    /** Write the document mounting a view. */
    document(context: ViewContext, head: Omit<PageHead, "context">): Response {
        // escape the context for its script element, and link the stylesheets and preloads
        const json = JSON.stringify(viewContext.parse(context)).replaceAll("<", "\\u003c");
        const links = head.stylesheets.map((href) => `<link rel="stylesheet" href="${href}">\n`);
        const preloaded = head.preloads.map(
            (href) => `<link rel="modulepreload" href="${href}">\n`,
        );
        const html = `<!doctype html>
<html>
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="color-scheme" content="light dark">
<link rel="icon" href="data:,">
<script type="application/json" id="${CONTEXT_ELEMENT}">${json}</script>
${links.join("")}${preloaded.join("")}<script type="module" src="${head.script}"></script>
</head>
<body></body>
</html>
`;

        return new Response(html, {
            headers: {
                "content-type": "text/html; charset=utf-8",
                "cache-control": "no-store",
            },
        });
    },
});
/** What the host gives a view. */
export type ViewContext = schema.Infer<typeof viewContext>;
