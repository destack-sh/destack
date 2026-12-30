import type { Endpoint } from "@destack/view/declare";
import { siteEndpoints } from "@destack/view/static";
import { pageSources, policies, posts, setup } from "./content/collection.ts";
import { plainTextFor } from "./content/markdown/text.ts";
import { metadata } from "./metadata.ts";

/** Every page: the home, then each post and policy. */
export const paths = [
    "/",
    ...posts.map((post) => post.route),
    ...policies.map((page) => page.route),
];

/** The path rendering the not-found page. */
export const notFound = "/404";

/** The site's files: its metadata, the setup text for agents, and each page's sources. */
export const endpoints: Readonly<Record<string, Endpoint>> = {
    ...siteEndpoints(metadata(paths)),
    "/setup.md": () => text(setup, "text/markdown"),
    ...Object.fromEntries(
        pageSources.flatMap((source): [string, Endpoint][] => [
            [source.markdownRoute, () => text(source.markdown, "text/markdown")],
            [source.textRoute, () => text(plainTextFor(source.markdown), "text/plain")],
        ]),
    ),
};

/** Answer a page source in a text format. */
function text(source: string, type: string): Response {
    return new Response(`${source.trim()}\n`, {
        headers: { "content-type": `${type}; charset=utf-8` },
    });
}
