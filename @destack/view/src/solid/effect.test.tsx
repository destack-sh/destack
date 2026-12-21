import { expect, test } from "@destack/test";
import { render, type JSX } from "@solidjs/web";
import { createMemo, createSignal, Errored, flush } from "solid-js";
import { createEffect } from "./effect.ts";

/** Follow a source with a bare effect, failing the source once its signal says so. */
function Follower(properties: { readonly fails: () => boolean }): JSX.Element {
    // fail the source on demand, as a refused query does
    const source = createMemo(() => {
        if (properties.fails()) {
            throw new Error("source failed");
        }

        return "read";
    });
    createEffect(source, () => {});

    return <i>{source()}</i>;
}

test("hand an effect's failing source to the nearest boundary", () => {
    // draw the follower, then fail its source
    const element = document.createElement("div");
    const [fails, setFails] = createSignal(false);
    const dispose = render(
        () => (
            <Errored fallback={(error) => <b>{String(error())}</b>}>
                <Follower fails={fails} />
            </Errored>
        ),
        element,
    );
    flush();
    const before = element.textContent;
    setFails(true);
    flush();
    const after = element.textContent;
    dispose();

    // show the failure in the boundary, logging nothing
    expect([before, after]).toEqual(["read", "Error: source failed"]);
});
