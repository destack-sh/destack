import { expect, test } from "@destack/test";
import { render, type JSX } from "@solidjs/web";
import { createSignal, Errored, flush } from "solid-js";
import { createMemo } from "./memo.ts";

/** Draw a width from a memo that compares widths, failing without one. */
function Box(properties: {
    /** The width, null to fail. */
    readonly width: () => number | null;
    /** Take the widths of each comparison. */
    readonly onCompare: (widths: readonly number[]) => void;
}): JSX.Element {
    const box = createMemo(
        () => {
            const width = properties.width();
            if (width === null) {
                throw new Error("width failed");
            }

            return { width };
        },
        {
            equals: (before, after) => {
                properties.onCompare([before.width, after.width]);

                return before.width === after.width;
            },
        },
    );

    return <i>{box().width}</i>;
}

test("compare a value only with one before", () => {
    // fail the first run, then draw two widths
    const element = document.createElement("div");
    const [width, setWidth] = createSignal<number | null>(null);
    const compared: (readonly number[])[] = [];
    const dispose = render(
        () => (
            <Errored fallback={(error) => <b>{String(error())}</b>}>
                <Box width={width} onCompare={(widths) => void compared.push(widths)} />
            </Errored>
        ),
        element,
    );
    flush();
    const shown = [element.textContent];
    for (const next of [1, 2]) {
        setWidth(next);
        flush();
        shown.push(element.textContent);
    }
    dispose();

    // expect no comparison with the failed run
    expect([shown, compared[0]]).toEqual([
        ["Error: width failed", "1", "2"],
        [1, 2],
    ]);
});
