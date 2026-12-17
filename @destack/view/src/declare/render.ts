import { schema } from "@destack/schema";
import { CONTEXT_ELEMENT, HOST_PARAMETER, ViewContext } from "./context.ts";
import { ViewError } from "../error/error.ts";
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

/** What a page's head links: its entry, stylesheets, preloads, telemetry endpoint and context. */
const pageHead = schema.object({
    /** The module the page loads. */
    script: schema.string().min(1),
    /** The stylesheets the page links, in order. */
    stylesheets: schema.array(schema.string()).readonly(),
    /** The modules the page preloads beside its entry. */
    preloads: schema.array(schema.string()).readonly(),
    /** The path the origin serving the page takes its telemetry at, absent where it takes none. */
    telemetry: schema.string().exactOptional(),
    /** What the host gives a client view, absent on a static page. */
    context: ViewContext.exactOptional(),
});
/** What a page's head links: its entry, stylesheets, preloads, telemetry endpoint and context. */
export const PageHead = Object.assign(pageHead, {
    /** Write the links of a head's telemetry endpoint, stylesheets, preloads and entry. */
    links(head: Omit<PageHead, "context">): string {
        return [
            ...(head.telemetry === undefined
                ? []
                : [`<meta name="${TELEMETRY_META}" content="${escape(head.telemetry)}">`]),
            ...head.stylesheets.map((href) => `<link rel="stylesheet" href="${escape(href)}">`),
            ...head.preloads.map((href) => `<link rel="modulepreload" href="${escape(href)}">`),
            `<script>${FRAME_SCRIPT}</script>`,
            `<script type="module" src="${escape(head.script)}" async></script>`,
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
    document(context: ViewContext, head: Omit<PageHead, "context">, domain: URL | null): Response {
        // escape the context for its script element, and link the head
        const json = JSON.stringify(ViewContext.parse(context)).replaceAll("<", "\\u003c");
        const html = `<!doctype html>
<html>
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="color-scheme" content="light dark">
<link rel="icon" href="data:,">
<script type="application/json" id="${CONTEXT_ELEMENT}">${json}</script>
${domain === null ? "" : PageHead.speculation(domain)}
${PageHead.links(head)}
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
