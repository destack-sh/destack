import { expect, test } from "@destack/test";
import { createSignal, flush } from "@destack/view";
import { Checkbox, CheckboxIndicator } from "./index.ts";
import { markup, render } from "@destack/view/test";

/** List the state each checkbox of a container reports, in order. */
function checked(container: Element): string[] {
    return [...container.querySelectorAll("[role=checkbox]")].map(
        (box) => box.getAttribute("aria-checked") ?? "",
    );
}

test("toggle a checkbox", () => {
    const { container } = render(() => (
        <>
            <Checkbox aria-label="Terms">
                <CheckboxIndicator />
            </Checkbox>
            <Checkbox indeterminate aria-label="Select all" />
            <Checkbox disabled aria-label="Locked" />
        </>
    ));
    for (const box of container.querySelectorAll<HTMLElement>("[role=checkbox]")) {
        box.click();
    }
    flush();

    expect(markup(container)).toBe(
        '<button data-slot="checkbox" type="button" role="checkbox" aria-checked="true" aria-label="Terms" data-checked=""><span data-slot="checkbox-indicator" data-checked=""><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" width="1em" height="1em" aria-hidden="true" data-slot="icon"></svg></span></button>' +
            '<button data-slot="checkbox" type="button" role="checkbox" aria-checked="mixed" data-indeterminate="" aria-label="Select all"><span data-slot="checkbox-indicator" data-indeterminate=""><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" width="1em" height="1em" aria-hidden="true" data-slot="icon"></svg></span></button>' +
            '<button data-slot="checkbox" type="button" role="checkbox" aria-checked="false" data-unchecked="" data-disabled="" disabled="" aria-label="Locked"></button>',
    );
});

test("control and submit a checkbox", () => {
    const [isChosen, setChosen] = createSignal(false);
    const { container } = render(() => (
        <form>
            <Checkbox name="terms" defaultChecked aria-label="Terms" />
            <Checkbox aria-label="Fixed" checked={false} />
            <Checkbox aria-label="Followed" checked={isChosen()} onCheckedChange={setChosen} />
        </form>
    ));
    for (const box of container.querySelectorAll<HTMLElement>("[role=checkbox]")) {
        box.click();
    }
    flush();
    const submitted = container.querySelector("input");
    const clicked = [checked(container), submitted?.name, submitted?.checked];
    container.querySelector("form")?.reset();
    flush();

    expect([clicked, checked(container)]).toEqual([
        [["false", "false", "true"], "terms", false],
        ["true", "false", "true"],
    ]);
});
