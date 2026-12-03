import { expect, test } from "@destack/test";
import { createSignal, flush } from "@destack/view";
import { render } from "@destack/view/test";
import { ListBox, ListBoxItem, ListBoxItemDescription, ListBoxSection } from "./index.ts";

test("select a single option", () => {
    // render two sections of notebooks and click the third
    const chosen: (string | undefined)[] = [];
    const actions: string[] = [];
    const { container } = render(() => (
        <ListBox
            aria-label="Notebook"
            selection={{ defaultValue: "work", onValueChange: (value) => chosen.push(value) }}
            onAction={(option) => actions.push(option.value())}
        >
            <ListBoxSection>
                <ListBoxItem value="trips">Trips</ListBoxItem>
                <ListBoxItem value="work">Work</ListBoxItem>
            </ListBoxSection>
            <ListBoxItem value="taxes" disabled onSelect={(value) => actions.push(`own ${value}`)}>
                Taxes
            </ListBoxItem>
            <ListBoxItem value="recipes" onSelect={(value) => actions.push(`own ${value}`)}>
                Recipes
            </ListBoxItem>
        </ListBox>
    ));
    flush();
    for (const option of container.querySelectorAll<HTMLElement>("[role=option]")) {
        option.click();
        flush();
    }

    // the unavailable option ignores its click, and the last click wins the single selection
    expect({
        options: [...container.querySelectorAll("[role=option]")].map((option) =>
            [
                option.textContent,
                option.getAttribute("aria-selected"),
                option.getAttribute("tabindex"),
                option.getAttribute("aria-disabled"),
            ].join(" "),
        ),
        chosen,
        actions,
    }).toEqual({
        options: ["Trips false -1 ", "Work false -1 ", "Taxes false -1 true", "Recipes true 0 "],
        chosen: ["trips", "work", "recipes"],
        actions: ["trips", "work", "own recipes", "recipes"],
    });
});

test("toggle multiple options", () => {
    const { container } = render(() => (
        <ListBox aria-label="Tags" selection={{ multiple: true, defaultValue: ["travel"] }}>
            <ListBoxItem value="travel">travel</ListBoxItem>
            <ListBoxItem value="food">food</ListBoxItem>
        </ListBox>
    ));
    for (const option of container.querySelectorAll<HTMLElement>("[role=option]")) {
        option.click();
        flush();
    }

    expect({
        multiselectable: container
            .querySelector("[role=listbox]")
            ?.getAttribute("aria-multiselectable"),
        selected: [...container.querySelectorAll("[role=option]")].map((option) =>
            option.getAttribute("aria-selected"),
        ),
    }).toEqual({ multiselectable: "true", selected: ["false", "true"] });
});

test("follow a controlled selection", () => {
    // choose from outside the list box
    const [value, setValue] = createSignal("trips", { ownedWrite: true });
    const { container } = render(() => (
        <ListBox
            aria-label="Notebook"
            selectionBehavior="replace"
            selection={{ value: value(), onValueChange: (next) => void setValue(next ?? "") }}
        >
            <ListBoxItem value="trips">Trips</ListBoxItem>
            <ListBoxItem value="work">Work</ListBoxItem>
        </ListBox>
    ));
    flush();
    const chosen = () =>
        [...container.querySelectorAll("[role=option]")].map((option) => [
            option.getAttribute("aria-selected"),
            option.querySelector("svg") !== null,
        ]);
    const before = chosen();
    setValue("work");
    flush();

    expect({ before, after: chosen() }).toEqual({
        before: [
            ["true", false],
            ["false", false],
        ],
        after: [
            ["false", false],
            ["true", false],
        ],
    });
});

test("describe an option by its details, outside its value", () => {
    const chosen: string[] = [];
    const { container } = render(() => (
        <ListBox aria-label="Status" onAction={(option) => chosen.push(option.value())}>
            <ListBoxItem>
                Done
                <ListBoxItemDescription id="done-shortcut">4</ListBoxItemDescription>
            </ListBoxItem>
        </ListBox>
    ));
    flush();
    const option = container.querySelector("[role=option]");
    if (!(option instanceof HTMLElement)) {
        throw new TypeError("the test option did not render");
    }
    option.click();

    // describe the option by the detail, which its name skips as hidden
    expect({
        describedBy: option.getAttribute("aria-describedby"),
        detail: container.querySelector("#done-shortcut")?.getAttribute("aria-hidden"),
        chosen,
    }).toEqual({ describedBy: "done-shortcut", detail: "true", chosen: ["Done"] });
});
