import { LocaleTag } from "@destack/locale";
import { InstallationName } from "@destack/object";
import { ViewDescription } from "@destack/package/manifest";
import { schema } from "@destack/schema";
import { Subject } from "@destack/sync";
import { planet } from "@destack/theme/planet";
import { CONTEXT_ELEMENT, HOST_PARAMETER, ViewContext } from "./context.ts";
import { ViewError } from "../error/error.ts";
import { OUTAGE_RETRY, OUTAGE_WAIT } from "@destack/environment";
import { Failure } from "@destack/error";

/** The name of the workload a build derives to render its package's views as their visitors. */
export const VIEW_WORKLOAD = "view";

/** The export of a server output running its view workload. */
export const VIEW_EXPORT = `./workload/${VIEW_WORKLOAD}`;

/** The module each view's page starts from, which the view build generates. */
export const ViewEntry = {
    /** The prefix of the generated modules rendering each view. */
    prefix: "virtual:@destack/view/view/",

    /** Read the generated module a view's page starts from, by the view's name. */
    entrypoint(name: string): string {
        return `${ViewEntry.prefix}${name}`;
    },

    /** Read the generated module exporting a client view's module, by the view's name. */
    module(name: string): string {
        return `${ViewEntry.prefix}${name}/module`;
    },
};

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

/** How long a stopped page takes to free its connections, in milliseconds. */
const STOP_WAIT = 50;

/** The statuses below 500 a server also refuses a file with for a while: a timeout, a limit. */
const PASSING_REFUSALS = [408, 429];

/** The template that a page shows for each reason its files stay away. */
export const FAILURE_TEMPLATES = {
    unreachable: "destack-unreachable",
    outdated: "destack-outdated",
};

/**
 * The classic script that starts a page: it tells a framing shell, and loads lost modules again.
 *
 * The page runs it before its entry, so it runs where no module loads.
 * It waits for the whole document first, as stopping the page also stops its parser.
 * WebKit remembers a file it lost until the browser quits, and only a fetch makes it ask again.
 * It also sends nothing from a page whose connections broke, not even a reload, until it stops.
 * A file its server refuses for good ends the wait: only a new page has a version that loads.
 * A framed page leaves a file that stays away to its shell, at its host parameter's origin.
 */
const START_SCRIPT = `{
const host = new URL(location.href).searchParams.get(${JSON.stringify(HOST_PARAMETER)});
const post = (message) => parent.postMessage(message, new URL(host).origin);
if (host !== null) post(${JSON.stringify(START)});
let failures = 0, isRetried = false, shown, timer;
const show = (id) => {
    clearTimeout(timer);
    shown?.remove();
    const template = document.getElementById(id);
    if (template === null) return;
    shown = template.content.firstElementChild.cloneNode(true);
    shown.querySelector("button").onclick = () => location.reload();
    (document.body ?? document.documentElement).append(shown);
};
const read = async (file) => {
    try {
        const response = await fetch(file);
        await response.arrayBuffer();
        return response.status;
    } catch { return 0; }
};
addEventListener("error", async ({ target }) => {
    if (!(target instanceof HTMLScriptElement && target.type === "module")) return;
    const lose = () => host === null ? show(${JSON.stringify(FAILURE_TEMPLATES.unreachable)}) : post(${JSON.stringify(MODULE_FAILURE)});
    if (isRetried) return lose();
    if (host === null) timer = setTimeout(lose, ${OUTAGE_WAIT});
    if (document.readyState === "loading") await new Promise((next) => addEventListener("DOMContentLoaded", next));
    stop();
    const files = [target.src, ...Array.from(document.querySelectorAll("link[rel=modulepreload]"), (link) => link.href)];
    for (;;) {
        const wait = failures === 0 ? ${STOP_WAIT} : Math.random() * Math.min(${OUTAGE_RETRY.initialInterval} * ${OUTAGE_RETRY.backoffCoefficient} ** (failures - 1), ${OUTAGE_RETRY.maximumInterval});
        await new Promise((next) => setTimeout(next, wait));
        failures += 1;
        const statuses = await Promise.all(files.map(read));
        if (statuses.every((status) => status === 200)) break;
        if (host !== null) return lose();
        if (statuses.some((status) => status >= 400 && status < 500 && !${JSON.stringify(PASSING_REFUSALS)}.includes(status))) return show(${JSON.stringify(FAILURE_TEMPLATES.outdated)});
    }
    isRetried = true;
    const script = Object.assign(document.createElement("script"), { type: "module", src: target.src });
    script.onload = () => { clearTimeout(timer); shown?.remove(); };
    target.replaceWith(script);
}, { capture: true });
}`;

/** The browser storage key a page keeps the variables of the person's theme under. */
export const THEME_KEY = "destack-theme";

/**
 * The classic script that styles the page in the theme the person last saw, before it paints.
 *
 * It leaves the page in its package's theme where the browser has none or refuses its storage.
 */
export const THEME_SCRIPT = `try {
    const variables = JSON.parse(localStorage.getItem(${JSON.stringify(THEME_KEY)}) ?? "{}");
    for (const [name, value] of Object.entries(variables)) {
        document.documentElement.style.setProperty(name, value);
    }
} catch {}`;

/** The mark on its tile as a browser tab shows it, one step lighter in a dark browser. */
const ICON = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 32 32">
<style>@media (prefers-color-scheme: dark) { rect { fill: #24224a; } }</style>
<rect width="32" height="32" rx="7" fill="#18172b"/>
${planet.draw({ size: "tiny", place: "tile", state: "whole", ring: "#f6eedf", globe: "#f4713f", night: "#8f3319", id: "mark" })}
</svg>`;

/** The link to Destack's icon, which a page shows until its view sets one. */
export const ICON_LINK = `<link rel="icon" href="data:image/svg+xml,${encodeURIComponent(ICON)}">`;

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

/** The language a page's root element declares. */
const PAGE_LANGUAGE = /<html\b[^>]*\slang="([^"]*)"/u;

/** The attribute of the links to the catalogs a static page's islands read. */
export const CATALOG_ATTRIBUTE = "data-catalog";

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
    /** The catalogs a static page's islands read, by locale, absent when none. */
    catalogs: schema
        .array(schema.object({ locale: LocaleTag, href: schema.string() }).readonly())
        .readonly()
        .exactOptional(),
    /** What the host gives a client view, absent on a static page. */
    context: ViewContext.exactOptional(),
});
/** What a page's head links: entry, styles, preloads, imports, telemetry and context. */
export const PageHead = Object.assign(pageHead, {
    /** Escape text for HTML content or a double-quoted attribute, such as a URL. */
    escape(text: string): string {
        return text.replaceAll("&", "&amp;").replaceAll('"', "&quot;").replaceAll("<", "&lt;");
    },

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
                : [`<meta name="${TELEMETRY_META}" content="${PageHead.escape(head.telemetry)}">`]),
            ...head.stylesheets.map(
                (href) => `<link rel="stylesheet" href="${PageHead.escape(href)}">`,
            ),
            ...importmap,
            `<script>${START_SCRIPT}</script>`,
            `<script type="module" src="${PageHead.escape(head.script)}" async></script>`,
            // load modules after the stylesheets
            ...head.preloads.map(
                (href) =>
                    `<link rel="modulepreload" href="${PageHead.escape(href)}" fetchpriority="low">`,
            ),
        ].join("");
    },

    /** Inject a head into a static page's placeholder, with the catalogs of the page's language. */
    inject(html: string, head: Omit<PageHead, "context">): string {
        if (!html.includes(HEAD_PLACEHOLDER)) {
            throw ViewError.of("PAGE_INVALID", "page is invalid: its head has no placeholder");
        }

        // link the catalogs of the language the page is in
        const [, language] = PAGE_LANGUAGE.exec(html) ?? [];
        const catalogs = (head.catalogs ?? [])
            .filter(({ locale }) => locale === language)
            .map(
                ({ href }) =>
                    `<link rel="preload" as="fetch" crossorigin href="${PageHead.escape(href)}" ${CATALOG_ATTRIBUTE}>`,
            );

        return html.replace(HEAD_PLACEHOLDER, () => [PageHead.links(head), ...catalogs].join(""));
    },

    /** Write the rule that prerenders a hovered link to another origin below a domain. */
    speculation(domain: URL): string {
        // match every origin below the domain except the page's own
        const site = `${domain.protocol}//*.${domain.host}/*`;
        const where = { and: [{ href_matches: site }, { not: { href_matches: "/*" } }] };
        const rules = { prerender: [{ source: "document", where, eagerness: "moderate" }] };

        return `<script type="speculationrules">${JSON.stringify(rules).replaceAll("<", "\\u003c")}</script>`;
    },

    /**
     * Write an app's document, with the templates of what it shows when its files stay away.
     *
     * It prerenders links to the origins below a domain, if any.
     */
    document(
        context: ViewContext,
        head: Omit<PageHead, "context">,
        templates: string,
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
${ICON_LINK}
<script type="application/json" id="${CONTEXT_ELEMENT}">${json}</script>${mount}
${domain === null ? "" : PageHead.speculation(domain)}
${templates}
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

/** The client views of an app, for offline use. */
export const OfflinePage = schema.object({
    /** The installation's name. */
    installation: InstallationName,
    /** The views, by name. */
    views: schema.record(
        schema.string(),
        ViewDescription.pick({ categories: true, routes: true }).extend({
            /** Whether the view has a separate document, or opens inside Home. */
            mode: schema.enum(["document", "mount"]),
            /** The head of the view, without a credential. */
            head: PageHead,
        }),
    ),
    /** The addresses of every file the views load. */
    files: schema.array(schema.url()).readonly(),
});
/** The client views of an app, for offline use. */
export type OfflinePage = schema.Infer<typeof OfflinePage>;

/** The pages of an origin for one person, for offline use. */
export const OfflinePageSet = schema.object({
    /** The person. */
    user: Subject,
    /** The headers of the origin's documents. */
    headers: schema.record(schema.string(), schema.string()),
    /** The pages of the origin and of the apps inside Home. */
    pages: schema.array(OfflinePage).readonly(),
    /** The names of the apps that failed on the server. */
    unavailable: schema.array(schema.string()).readonly(),
});
/** The pages of an origin for one person, for offline use. */
export type OfflinePageSet = schema.Infer<typeof OfflinePageSet>;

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
