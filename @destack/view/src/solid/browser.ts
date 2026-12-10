import { createMemo, untrack } from "solid-js";

/**
 * Set up reactive work in the browser alone, below one node the server creates too.
 *
 * The server and the browser give each reactive node the next key of its owner.
 * A node only one side creates shifts the keys of every later sibling, so hydration misses them.
 * The node this creates takes one key on both sides, and the work below it keys under it.
 */
export function onBrowser(setup: () => void): void {
    createMemo(() => untrack(setup), { ssrSource: "client" });
}
