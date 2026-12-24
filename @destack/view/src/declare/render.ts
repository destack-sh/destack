import { SOURCE_LOCALE, SOURCE_LOCALIZATION, t } from "@destack/locale";
import { OriginPath } from "@destack/package";
import { schema } from "@destack/schema";
import { CONTEXT_ELEMENT, HOST_PARAMETER, ViewContext } from "./context.ts";
import { ViewError } from "../error/error.ts";
import { LOWEST_ASSURANCE, ViewState } from "./state.ts";
import { Failure } from "@destack/error";

/** The message a framed page sends its shell when it shows no app. */
const frameFailure = schema.object({
    /** The method that tells of the failure. */
    destack: schema.literal("frame.fail"),
    /** Why the page shows no app. */
    failure: Failure,
});

/** The message a framed page sends its shell when it shows no app, and the page that sends it. */
export const FrameFailure = Object.assign(frameFailure, {
    /** Write the page that tells the host framing it why it shows no app. */
    page(failure: Failure, host: URL): string {
        // post the failure to the host's origin, escaped for its script element
        const message: FrameFailure = { destack: "frame.fail", failure };
        const posted = JSON.stringify(message).replaceAll("<", "\\u003c");
        const origin = JSON.stringify(host.origin).replaceAll("<", "\\u003c");

        return `<!doctype html><script>parent.postMessage(${posted}, ${origin});</script>`;
    },
});
/** The message a framed page sends its shell once it shows no app. */
export type FrameFailure = schema.Infer<typeof FrameFailure>;

/** The message a framed page sends its shell as it starts, before it loads. */
export const FrameStart = schema.object({
    /** The method that tells the page speaks to its shell. */
    destack: schema.literal("frame.start"),
});
/** The message a framed page sends its shell as it starts. */
export type FrameStart = schema.Infer<typeof FrameStart>;

/** The message a framed page sends its shell as it starts. */
const START: FrameStart = { destack: "frame.start" };

/** The message a framed page sends its shell once the browser fails to fetch its modules. */
const MODULE_FAILURE: FrameFailure = {
    destack: "frame.fail",
    failure: Failure.of(
        ViewError.of(
            "VIEW_UNAVAILABLE",
            "view is unavailable: the browser could not fetch its modules",
        ),
    ),
};

/**
 * The classic script telling a framing shell that the page starts, and that a module failed.
 *
 * The page runs it before its entry, so it runs where no module loads.
 * It posts to the shell's origin from the page's host parameter, and to none on an unframed page.
 */
const FRAME_SCRIPT = `{
const host = new URL(location.href).searchParams.get(${JSON.stringify(HOST_PARAMETER)});
if (host !== null) {
    parent.postMessage(${JSON.stringify(START)}, new URL(host).origin);
    addEventListener("error", (event) => {
        if (event.target instanceof HTMLScriptElement && event.target.type === "module") {
            parent.postMessage(${JSON.stringify(MODULE_FAILURE)}, new URL(host).origin);
        }
    }, { capture: true });
}
}`;

/** The browser storage key a page keeps the variables of the person's theme under. */
export const THEME_KEY = "destack-theme";

/**
 * The classic script that styles the page in the theme the person last saw, before it paints.
 *
 * It leaves the page in its package's theme where the browser has none or refuses its storage.
 */
const THEME_SCRIPT = `try {
    const variables = JSON.parse(localStorage.getItem(${JSON.stringify(THEME_KEY)}) ?? "{}");
    for (const [name, value] of Object.entries(variables)) {
        document.documentElement.style.setProperty(name, value);
    }
} catch {}`;

/** The style of a failure's page: a planet over its words, in the colors of the theme last seen. */
const FAILURE_STYLE = `:root {
    --ground: var(--destack-color-background, light-dark(#fbf8f3, #17161d));
    --ink: var(--destack-color-foreground, light-dark(#25222b, #f3eee6));
    --planet: var(--destack-color-solid, #f4713f);
}
body {
    min-height: 100dvh;
    margin: 0;
    padding: 24px;
    box-sizing: border-box;
    display: grid;
    place-content: center;
    justify-items: center;
    text-align: center;
    font: 16px/1.5 system-ui, sans-serif;
    color: var(--ink);
    background: radial-gradient(circle at 50% 38%, color-mix(in oklab, var(--planet) 9%, var(--ground)), var(--ground) 420px);
}
main { display: grid; justify-items: center; }
svg { width: 104px; height: 104px; margin-bottom: 20px; overflow: visible; }
.globe { fill: var(--planet); }
.shade { fill: color-mix(in oklab, var(--planet) 75%, black); }
.ring { fill: var(--ink); fill-rule: evenodd; }
.moon { fill: var(--ink); stroke: var(--ground); stroke-width: 1; offset-path: path("M1.1 16.15a14.9 4.15 0 1 1 29.8 0a14.9 4.15 0 1 1 -29.8 0Z"); }
[role=status] .moon { animation: orbit 2.4s linear infinite; }
[role=alert] .moon { display: none; }
h1 { margin: 0; font: 500 32px/1.2 Fraunces, ui-serif, Georgia, serif; letter-spacing: -0.01em; }
p { margin: 8px 0 0; max-width: 36ch; opacity: 0.7; }
a {
    display: inline-block;
    margin-top: 24px;
    padding: 10px 20px;
    border-radius: 10px;
    font-weight: 600;
    text-decoration: none;
    color: var(--ground);
    background: var(--ink);
}
a:focus-visible { outline: 2px solid var(--planet); outline-offset: 3px; }
@keyframes orbit { to { offset-distance: 100%; } }
@media (prefers-reduced-motion: reduce) { .moon { animation: none !important; } }`;

/** The flat ring of a failure's planet, with the moon on it. */
const FAILURE_RING = `<g transform="rotate(-22 16 16)">
<path class="ring" d="M-1.6 16.3a17.6 5.3 0 1 1 35.2 0a17.6 5.3 0 1 1 -35.2 0ZM3.8 16a12.2 3 0 1 1 24.4 0a12.2 3 0 1 1 -24.4 0Z"/>
<circle class="moon" r="2.4"/>
</g>`;

/** The planet over a failure's words, whose moon turns while the page starts. */
const FAILURE_PLANET = `<svg viewBox="0 0 32 32" aria-hidden="true">
<defs>
<clipPath id="globe"><circle cx="16" cy="16" r="9.6"/></clipPath>
<clipPath id="front"><path d="M-8 16H40V40H-8Z" transform="rotate(-22 16 16)"/></clipPath>
<mask id="room" maskUnits="userSpaceOnUse" x="-8" y="-8" width="48" height="48">
<rect x="-8" y="-8" width="48" height="48" fill="#fff"/>
<g clip-path="url(#front)"><path d="M-2.3 16.3a18.3 6 0 1 1 36.6 0a18.3 6 0 1 1 -36.6 0ZM4.5 16a11.5 2.3 0 1 1 23 0a11.5 2.3 0 1 1 -23 0Z" fill-rule="evenodd" transform="rotate(-22 16 16)"/></g>
</mask>
</defs>
${FAILURE_RING}
<g mask="url(#room)">
<circle class="globe" cx="16" cy="16" r="9.6"/>
<circle class="shade" cx="21.5" cy="18.4" r="10" clip-path="url(#globe)"/>
</g>
<g clip-path="url(#front)">${FAILURE_RING}</g>
</svg>`;

/**
 * The style of a page until its view renders: the theme's background, and a turning ring at 1 s.
 *
 * A wait below a second leaves a train of thought whole, so a quick page shows no ring.
 * The body has at most the page's icons until then.
 */
const START_STYLE = `body:not(:has(> :not([data-sprite], :empty))) {
    background: var(--destack-color-background, Canvas);
}
body:not(:has(> :not([data-sprite], :empty)))::before {
    content: "";
    position: fixed;
    inset: 0;
    box-sizing: border-box;
    width: 20px;
    height: 20px;
    margin: auto;
    border: 2px solid var(--destack-color-muted-foreground, GrayText);
    border-top-color: transparent;
    border-radius: 50%;
    animation: destack-start-show 200ms ease-out 1s both, destack-start-turn 1s linear infinite;
}
@keyframes destack-start-show { from { opacity: 0; } }
@keyframes destack-start-turn { to { transform: rotate(1turn); } }`;

/**
 * How soon a page asks again a server that named no time, in milliseconds.
 *
 * A new space knows its app's release one to two seconds after it answers.
 */
const REFUSED_RETRY_MILLISECONDS = 2000;

/** How the page of a person without a session reads, apart from one whose session ended. */
const SIGN_IN = {
    title: t.context("title")`Sign in`,
    description: t`This page opens once you sign in.`,
};

/** The page a document shows in place of a view its server refused, which loads no module. */
export const FailurePage = {
    /** Write the state a failure leaves the page of a URL in, and the way out of it. */
    document(failure: Failure, url: URL): string {
        // load the page again after a second at least, the shortest wait a refresh counts in,
        //  as an app too old for the platform follows its next release
        const read = ViewState.of(failure);
        const isPassing = Failure.isTransient(failure);
        const wait = failure.retryAfter ?? REFUSED_RETRY_MILLISECONDS;
        const seconds = Math.max(1, Math.ceil(wait / 1000));
        const refresh =
            isPassing || read === "unsupported"
                ? `\n<meta http-equiv="refresh" content="${seconds}">`
                : "";

        // read the words of its state, which contain no markup: a page that asks again is starting
        const state = isPassing && read === "unavailable" ? "starting" : read;
        const isNew = state === "unauthorized" && failure.reason !== "SESSION_UNAUTHENTICATED";
        const described = isNew ? SIGN_IN : ViewState.describe(state);
        const title = SOURCE_LOCALIZATION.render(described.title);
        const description = SOURCE_LOCALIZATION.render(described.description);

        // link to what lifts the refusal, returning here
        const asked = FailurePage.request(failure, url);
        const action =
            state === "unauthorized" ? t.context("action")`Sign in` : t.context("action")`Continue`;
        const link =
            asked === undefined
                ? ""
                : `\n<a href="${escape(asked)}">${SOURCE_LOCALIZATION.render(action)}</a>`;

        return `<!doctype html>
<html lang="${SOURCE_LOCALE}">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="color-scheme" content="light dark">${refresh}
<script>${THEME_SCRIPT}</script>
<link rel="icon" href="data:,">
<title>${title}</title>
<style>${FAILURE_STYLE}</style>
</head>
<body>
<main role="${state === "starting" ? "status" : "alert"}">
${FAILURE_PLANET}
<h1>${title}</h1>
<p>${description}</p>${link}
</main>
</body>
</html>
`;
    },

    /** Write the path that asks the person of a URL to lift a refusal, if they can. */
    request(failure: Failure, url: URL): string | undefined {
        // ask what the refusal asks for, else a signed-out person to sign in
        const isSignedOut = ViewState.of(failure) === "unauthorized";
        const asked =
            ViewState.request(failure) ??
            (isSignedOut ? { assurance: String(LOWEST_ASSURANCE) } : undefined);
        if (asked === undefined) {
            return undefined;
        }

        // return to the page, or to the start from a path of the origin itself
        const isReserved = url.pathname.startsWith(`${OriginPath.root}/`);
        const back = isReserved ? "/" : `${url.pathname}${url.search}`;
        const query = new URLSearchParams({ return: back, ...asked });

        return `${OriginPath.request}?${query.toString()}`;
    },
};

/**
 * The longest a page's server render runs before it fails, in milliseconds.
 *
 * A render reads in-process replicas of the visitor's scopes, which open and sync in milliseconds.
 * 5 s is three orders above that and half of Bun's 10 s idle timeout, so the failure is ours.
 */
export const RENDER_DEADLINE = 5000;

/** The meta tag naming where a page's serving origin takes telemetry, absent where none does. */
export const TELEMETRY_META = "destack-telemetry";

/** The placeholder in a prerendered page's head where its host injects the page's head. */
export const HEAD_PLACEHOLDER = "<!--destack:head-->";

/** The element holding a server-preloaded mount head for the page's initial route. */
export const MOUNT_ELEMENT = "destack-mount";

/** What a page's head links: entry, styles, preloads, imports, telemetry and context. */
const pageHead = schema.object({
    /** The module the page loads. */
    script: schema.string().min(1),
    /** The stylesheets the page links, in order. */
    stylesheets: schema.array(schema.string()).readonly(),
    /** The modules the page preloads beside its entry. */
    preloads: schema.array(schema.string()).readonly(),
    /** The import map remapping host shim URLs directly to host chunks, absent when none. */
    imports: schema.record(schema.string(), schema.string()).exactOptional(),
    /** The path the origin serving the page takes its telemetry at, absent where it takes none. */
    telemetry: schema.string().exactOptional(),
    /** What the host gives a client view, absent on a static page. */
    context: ViewContext.exactOptional(),
});
/** What a page's head links: entry, styles, preloads, imports, telemetry and context. */
export const PageHead = Object.assign(pageHead, {
    /** Write the head's telemetry, stylesheets, import map, entry script and preloads. */
    links(head: Omit<PageHead, "context">): string {
        const importmap =
            head.imports === undefined || Object.keys(head.imports).length === 0
                ? []
                : [
                      `<script type="importmap">${JSON.stringify({ imports: head.imports }).replaceAll("<", "\\u003c")}</script>`,
                  ];

        return [
            ...(head.telemetry === undefined
                ? []
                : [`<meta name="${TELEMETRY_META}" content="${escape(head.telemetry)}">`]),
            ...head.stylesheets.map((href) => `<link rel="stylesheet" href="${escape(href)}">`),
            ...importmap,
            `<script>${FRAME_SCRIPT}</script>`,
            `<script type="module" src="${escape(head.script)}" async></script>`,
            ...head.preloads.map((href) => `<link rel="modulepreload" href="${escape(href)}">`),
        ].join("");
    },

    /** Inject a head into a prerendered page's placeholder, refusing a page without one. */
    inject(html: string, head: Omit<PageHead, "context">): string {
        if (!html.includes(HEAD_PLACEHOLDER)) {
            throw ViewError.of("PAGE_INVALID", "page is invalid: its head has no placeholder");
        }

        return html.replace(HEAD_PLACEHOLDER, PageHead.links(head));
    },

    /** Write the rule that prerenders a hovered link to another origin below a domain. */
    speculation(domain: URL): string {
        // match every origin below the domain except the page's own
        const site = `${domain.protocol}//*.${domain.host}/*`;
        const where = { and: [{ href_matches: site }, { not: { href_matches: "/*" } }] };
        const rules = { prerender: [{ source: "document", where, eagerness: "moderate" }] };

        return `<script type="speculationrules">${JSON.stringify(rules).replaceAll("<", "\\u003c")}</script>`;
    },

    /** Write an app's document, prerendering links to the origins below a domain, if any. */
    document(
        context: ViewContext,
        head: Omit<PageHead, "context">,
        domain: URL | null,
        embedded?: EmbeddedMount,
    ): Response {
        // merge any embedded child mount's import map and preloads into the document's head
        const mergedImports =
            head.imports === undefined && embedded?.head.imports === undefined
                ? undefined
                : { ...head.imports, ...embedded?.head.imports };
        const mergedPreloads =
            embedded === undefined
                ? head.preloads
                : [...new Set([...head.preloads, embedded.head.script, ...embedded.head.preloads])];
        const linkedHead = {
            ...head,
            preloads: mergedPreloads,
            ...(mergedImports === undefined ? {} : { imports: mergedImports }),
        };

        // escape the context and optional embedded mount for their script elements
        const json = JSON.stringify(ViewContext.parse(context)).replaceAll("<", "\\u003c");
        const mount =
            embedded === undefined
                ? ""
                : `\n<script type="application/json" id="${MOUNT_ELEMENT}">${JSON.stringify(EmbeddedMount.parse(embedded)).replaceAll("<", "\\u003c")}</script>`;
        const html = `<!doctype html>
<html>
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover">
<meta name="color-scheme" content="light dark">
<script>${THEME_SCRIPT}</script>
<style>${START_STYLE}</style>
<link rel="icon" href="data:,">
<script type="application/json" id="${CONTEXT_ELEMENT}">${json}</script>${mount}
${domain === null ? "" : PageHead.speculation(domain)}
${PageHead.links(linkedHead)}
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
/** What a page's head links. */
export type PageHead = schema.Infer<typeof pageHead>;

/** A mounted child view's session and head embedded in its host page's initial HTML. */
export const EmbeddedMount = schema.object({
    /** The target URL of the mounted view. */
    location: schema.url(),
    /** The bearer session token authorizing the mounted view. */
    session: schema.string().min(1),
    /** The mounted view's head. */
    head: PageHead,
});
/** A mounted child view's session and head embedded in its host page's initial HTML. */
export type EmbeddedMount = schema.Infer<typeof EmbeddedMount>;

/** A host's request for a static view's page. */
export const RenderRequest = schema.object({
    /** The view's name in its package. */
    view: schema.string().min(1),
    /** The page's address. */
    url: schema.url(),
    /** What the page's head links. */
    head: PageHead.omit({ context: true }),
});
/** What a host asks its view workload for. */
export type RenderRequest = schema.Infer<typeof RenderRequest>;

/** Escape a URL for a double-quoted attribute. */
function escape(url: string): string {
    return url.replaceAll("&", "&amp;").replaceAll('"', "&quot;").replaceAll("<", "&lt;");
}
