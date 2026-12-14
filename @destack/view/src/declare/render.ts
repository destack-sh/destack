import { ExchangeSubject } from "@destack/access/token";
import { schema } from "@destack/schema";
import { CONTEXT_ELEMENT, HOST_PARAMETER, ViewContext } from "./context.ts";
import { ViewError } from "../error/error.ts";
import { Failure } from "@destack/error";

/** The message a framed page sends its shell once its app fails to load or its origin refuses. */
export const FrameFailure = schema.object({
    /** The method that tells of the failure. */
    destack: schema.literal("frame.fail"),
    /** Why the page shows no app. */
    failure: Failure,
});
/** The message a framed page sends its shell once it shows no app. */
export type FrameFailure = schema.Infer<typeof FrameFailure>;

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
 * The classic script that tells a framing shell once the browser fails to fetch a module.
 *
 * The page runs it before its entry, so it runs where no module loads.
 * It posts to the shell's origin from the page's host parameter, and to none on an unframed page.
 */
const FAILURE_SCRIPT = `{
const host = new URL(location.href).searchParams.get(${JSON.stringify(HOST_PARAMETER)});
if (host !== null) {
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
            `<script>${FAILURE_SCRIPT}</script>`,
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

    /** Write the document mounting a view. */
    document(context: ViewContext, head: Omit<PageHead, "context">): Response {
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

/** What a host asks its view workload for: a view's page at its address, as the view renders. */
export const RenderRequest = schema.discriminatedUnion("mode", [
    schema.object({
        /** A client view's page, rendered as its visitor. */
        mode: schema.literal("client"),
        /** The view's name in its package. */
        view: schema.string().min(1),
        /** The page's address, which the view's router reads. */
        url: schema.url(),
        /** What the page's head links beside its context. */
        head: PageHead.omit({ context: true }),
        /** What the host gives the view. */
        context: ViewContext,
        /** Whom the render reads as: a person under their grant in their session, or anyone. */
        visitor: ExchangeSubject,
    }),
    schema.object({
        /** A static view's page, rendered as its build prerenders it. */
        mode: schema.literal("static"),
        /** The view's name in its package. */
        view: schema.string().min(1),
        /** The page's address, whose path the view's site answers. */
        url: schema.url(),
        /** What the page's head links. */
        head: PageHead.omit({ context: true }),
    }),
]);
/** What a host asks its view workload for. */
export type RenderRequest = schema.Infer<typeof RenderRequest>;

/** Escape a URL for a double-quoted attribute. */
function escape(url: string): string {
    return url.replaceAll("&", "&amp;").replaceAll('"', "&quot;").replaceAll("<", "&lt;");
}
