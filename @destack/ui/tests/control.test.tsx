import { Scenario } from "@destack/scenario";
import { expect, test, vi } from "@destack/test";
import { flush } from "@destack/view";
import { accessibleName, render, stubPopovers } from "@destack/view/test";
import { SCENARIOS } from "./fixture/scenarios.ts";

/** What a person operates, hidden inputs of a form left out. */
const CONTROLS =
    ":is(button, input, select, textarea, a[href], [role=checkbox], [role=switch], [role=radio], [role=slider], [role=spinbutton], [role=combobox], [role=textbox]):not([type=hidden], [aria-hidden=true])";

/** The attributes that list the ids of other elements on the page. */
const REFERENCES = ["aria-labelledby", "aria-describedby", "for"];

test.each(SCENARIOS)(
    "render %s quietly, its controls named, typed and referring to elements there are",
    (_name, scenario) => {
        // listen to the console while the scenario renders alone
        stubPopovers();
        const said: string[] = [];
        const listen =
            (kind: string) =>
            (...values: unknown[]) =>
                void said.push(`${kind}: ${String(values[0]).split("\n")[0] ?? ""}`);
        const warn = vi.spyOn(console, "warn").mockImplementation(listen("warning"));
        const error = vi.spyOn(console, "error").mockImplementation(listen("error"));
        const { container, unmount } = render(() =>
            scenario.render?.(Scenario.properties(scenario)),
        );
        flush();

        // check its controls, then let it go and stop listening
        const problems = problemsOf(container);
        unmount();
        warn.mockRestore();
        error.mockRestore();

        expect({ problems: [...new Set(problems)], said }).toEqual({ problems: [], said: [] });
    },
);

/** List what is wrong with the controls in an element. */
function problemsOf(container: HTMLElement): string[] {
    // name every control, and tell every button what it does in a form
    const page = container.ownerDocument;
    const controls = [...page.body.querySelectorAll<HTMLElement>(CONTROLS)].filter(
        (control) =>
            !control.hasAttribute("hidden") &&
            control.closest("[aria-hidden=true], [inert], select :scope") === null,
    );
    const unnamed = controls
        .filter((control) => accessibleName(control) === "")
        .map((control) => `unnamed ${describe(control)}`);
    const untyped = controls
        .filter((control) => control.localName === "button" && !control.hasAttribute("type"))
        .map((control) => `untyped ${describe(control)}`);
    const ordered = controls
        .filter((control) => control.tabIndex > 0)
        .map((control) => `ordered ${describe(control)}`);

    // lead references to elements there are, each with an id of its own
    const all = [...page.body.querySelectorAll<HTMLElement>("*")];
    const ids = all.map((element) => element.id).filter((id) => id !== "");
    const doubled = ids
        .filter((id, index) => ids.indexOf(id) !== index)
        .map((id) => `doubled id of ${describe(page.getElementById(id))}`);
    const lost = all.flatMap((element) =>
        REFERENCES.flatMap((attribute) =>
            (element.getAttribute(attribute)?.split(" ") ?? [])
                .filter((id) => id !== "" && page.getElementById(id) === null)
                .map(() => `lost ${attribute} of ${describe(element)}`),
        ),
    );

    return [...unnamed, ...untyped, ...ordered, ...doubled, ...lost];
}

/** The slotted ancestors that place an element, enough to find a field on a page. */
const PLACES = 4;

/** Write an element by its slot, else its tag, then the slots it sits in, innermost first. */
function describe(element: Element | null): string {
    // name the element, then each slotted ancestor up to the limit
    const own = element?.getAttribute("data-slot") ?? element?.localName ?? "nothing";
    const places: string[] = [];
    for (let place = element?.parentElement?.closest("[data-slot]"); place;) {
        const name = place instanceof HTMLElement ? accessibleName(place) : "";
        places.push(`${place.getAttribute("data-slot") ?? ""}${name === "" ? "" : ` '${name}'`}`);
        place = places.length < PLACES ? place.parentElement?.closest("[data-slot]") : null;
    }

    return places.length === 0 ? own : `${own} in ${places.join(" in ")}`;
}
