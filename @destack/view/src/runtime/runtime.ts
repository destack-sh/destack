import * as web from "@solidjs/web";

export * from "@solidjs/web";

/** Create the clones of a component's markup in the page's document, before they are inserted. */
export function template(html: string, flag?: 1 | 2): () => Element {
    const clone = web.template(html, flag);

    return () => document.adoptNode(clone());
}
