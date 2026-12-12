import { present } from "@destack/schema";
import type { TimingFunction } from "@destack/style";
import { expect, test } from "@destack/test";
import { createSignal, flush } from "@destack/view";
import { render } from "@destack/view/test";
import { TimingField } from "./index.ts";

test("switch kinds", () => {
    const [timing, setTiming] = createSignal<TimingFunction>([0.25, 0.1, 0.25, 1]);
    const { container } = render(() => (
        <TimingField label="Easing" value={timing()} onValueChange={setTiming} />
    ));
    choose(container, "Steps");

    expect(timing()).toEqual({ kind: "steps", count: 4, position: "jump-end" });

    choose(container, "Spring");

    expect(timing()).toEqual({ kind: "spring", duration: { milliseconds: 400 }, bounce: 0.2 });
});

/** Select a kind by its title. */
function choose(container: HTMLElement, title: string): void {
    // find the kind's option, failing on a title the field does not offer
    const select = present(
        container.querySelector<HTMLSelectElement>("select[aria-label=Kind]"),
        "the kind's select",
    );
    const option = present(
        [...select.options].find((each) => each.textContent.trim() === title),
        `the kind '${title}'`,
    );

    // select it as a person does
    select.value = option.value;
    select.dispatchEvent(new Event("change", { bubbles: true }));
    flush();
}
