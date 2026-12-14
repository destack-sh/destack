import { expect, test } from "@destack/test";
import { render } from "@destack/view/test";
import { Switcher } from "./index.ts";

test("pass the threshold to sizes", () => {
    const { container } = render(() => (
        <>
            <Switcher />
            <Switcher threshold="40rem" space="2" />
        </>
    ));
    const switchers = [...container.querySelectorAll("[data-slot=switcher]")];

    // each switcher marks its threshold for its elements' sizes to read
    expect(switchers.map((switcher) => switcher.getAttribute("style"))).toEqual([
        "--x---switcher-threshold: calc(12 * var(--destack-size-3)); --x-gap: var(--destack-space-4);",
        "--x---switcher-threshold: 40rem; --x-gap: var(--destack-space-2);",
    ]);
});

test("limit a row's elements", () => {
    const { container } = render(() => (
        <>
            <Switcher />
            <Switcher limit={2} />
        </>
    ));
    const limits = [...container.querySelectorAll("[data-slot=switcher]")].map((switcher) =>
        switcher.getAttribute("data-limit"),
    );

    expect(limits).toEqual(["4", "2"]);
});
