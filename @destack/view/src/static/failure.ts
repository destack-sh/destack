import {
    CatalogSource,
    Locale,
    type LocaleTag,
    type Message,
    Localization,
    SOURCE_LOCALE,
    t,
} from "@destack/locale";
import { Failure } from "@destack/error";
import { OriginPath } from "@destack/package";
import { TimeZone } from "@destack/schema";
import de from "../../locale/de.json" with { type: "json" };
import es from "../../locale/es.json" with { type: "json" };
import fr from "../../locale/fr.json" with { type: "json" };
import it from "../../locale/it.json" with { type: "json" };
import nl from "../../locale/nl.json" with { type: "json" };
import pt from "../../locale/pt.json" with { type: "json" };
import { FAILURE_TEMPLATES, PageHead, THEME_SCRIPT } from "../declare/render.ts";
import { LOWEST_ASSURANCE, ViewState } from "../declare/state.ts";

/** The translations of the package, which a server renders without a build to read. */
const CATALOGS = [de, es, fr, it, nl, pt];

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
    background: var(--ground);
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

/** The style of what a page shows when its files stay away: its words in the middle. */
const TEMPLATE_STYLE =
    "position:fixed;inset:0;display:grid;place-content:center;justify-items:center;gap:16px;font:16px/1.5 system-ui,sans-serif;color:var(--destack-color-foreground,CanvasText);background:var(--destack-color-background,Canvas)";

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
 * How soon a page asks again a server that named no time, in milliseconds.
 *
 * A new space knows its app's release one to two seconds after it answers.
 */
const REFUSED_RETRY_MILLISECONDS = 2000;

/** How the page of a person without a session reads, apart from one whose session ended. */
const SIGN_IN = {
    title: t.context("title")`Sign in`,
    description: t`Sign in to see this page.`,
};

/** The page a document shows in place of a view its server refused, which loads no module. */
export const FailurePage = {
    /** Write the state a failure leaves a request's page in, in the browser's language. */
    document(failure: Failure, request: Request): string {
        // read the browser's language
        const accepted = request.headers.get("accept-language") ?? "";
        const localization = FailurePage.localization(Locale.accepted(accepted));

        // load the page again after a second at least, the shortest wait a refresh counts in
        const isPassing = Failure.isTransient(failure);
        const wait = failure.retryAfter ?? REFUSED_RETRY_MILLISECONDS;
        const seconds = Math.max(1, Math.ceil(wait / 1000));
        const refresh = isPassing ? `\n<meta http-equiv="refresh" content="${seconds}">` : "";

        // read the words of its state, which contain no markup: a page that asks again is starting
        const read = ViewState.of(failure);
        const state = isPassing && read === "unavailable" ? "starting" : read;
        const isNew = state === "unauthorized" && failure.reason !== "SESSION_UNAUTHENTICATED";
        const described = isNew ? SIGN_IN : ViewState.describe(state);
        const title = localization.render(described.title);
        const description =
            described.description === null
                ? ""
                : `\n<p>${localization.render(described.description)}</p>`;

        // link to what lifts the refusal, returning here
        const asked = FailurePage.request(failure, new URL(request.url));
        const linked = (path: string, action: Message) =>
            `\n<a href="${PageHead.escape(path)}">${localization.render(action)}</a>`;
        let link = "";
        if (asked !== undefined) {
            const isSignIn = state === "unauthorized";
            const action = isSignIn ? t.context("action")`Sign in` : t.context("action")`Continue`;
            link = linked(asked, action);
        }
        // load a page that failed again by an empty link, which reads its own address
        else if (state === "failed" && request.method === "GET") {
            link = linked("", t.context("action")`Reload`);
        }

        return `<!doctype html>
<html lang="${localization.tag}">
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
<h1>${title}</h1>${description}${link}
</main>
</body>
</html>
`;
    },

    /** Write the templates of what a page shows when its files stay away. */
    templates(locale: LocaleTag): string {
        // write each state's words with a button that loads the page again
        const localization = FailurePage.localization([locale]);
        const reload = PageHead.escape(localization.render(t.context("action")`Reload`));

        return (["unreachable", "outdated"] as const)
            .map((state) => {
                const title = PageHead.escape(localization.render(ViewState.describe(state).title));

                return `<template id="${FAILURE_TEMPLATES[state]}"><main role="alert" style="${TEMPLATE_STYLE}"><h1 style="margin:0;font-size:20px">${title}</h1><button>${reload}</button></main></template>`;
            })
            .join("");
    },

    /** Localize a page in the first preferred language the package has. */
    localization(preferred: readonly LocaleTag[]): Localization {
        // negotiate the language
        const catalogs = CATALOGS.map((catalog) => CatalogSource.parse(catalog));
        const available = [SOURCE_LOCALE, ...catalogs.map((catalog) => catalog.locale)];
        const locale = Locale.negotiate(preferred, available) ?? SOURCE_LOCALE;

        // render with its catalog
        const translated = catalogs
            .filter((catalog) => catalog.locale === locale)
            .map((catalog) => CatalogSource.compile(catalog));

        return Localization.of(locale, translated, { timeZone: TimeZone.utc });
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
