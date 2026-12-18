import { expect, onTestFinished, test } from "@destack/test";
import { createRoot, flush } from "@destack/view";
import { render } from "@destack/view/test";
import { ListBox, ListBoxItem } from "../list-box/index.ts";
import { Autocomplete, AutocompleteState, AutocompleteInput } from "./index.ts";

/** Create an autocomplete disposed after the test. */
function createAutocomplete(
    properties: ConstructorParameters<typeof AutocompleteState>[0],
): AutocompleteState {
    return createRoot((dispose) => {
        onTestFinished(dispose);

        return new AutocompleteState(properties);
    });
}

/** Read whether three fruits match an autocomplete's search. */
function matched(state: AutocompleteState): boolean[] {
    return [
        state.matches(
            () => "Mango",
            () => [],
        ),
        state.matches(
            () => "Banana",
            () => ["tropical"],
        ),
        state.matches(
            () => "Apple",
            () => ["smash"],
        ),
    ];
}

test("match items by search", () => {
    // search for "ma" three ways
    const words = createAutocomplete({ defaultValue: " MA " });
    const filtered = createAutocomplete({
        defaultValue: "ma",
        filter: (value, search) => value.startsWith(search),
    });
    const unfiltered = createAutocomplete({ defaultValue: "ma", filter: null });

    expect({
        words: matched(words),
        filtered: matched(filtered),
        unfiltered: matched(unfiltered),
        empty: createAutocomplete({}).matches(
            () => "Apple",
            () => [],
        ),
    }).toEqual({
        words: [true, false, true],
        filtered: [false, false, false],
        unfiltered: [true, true, true],
        empty: true,
    });
});

test("rank items by search", () => {
    // list blocks by title and keywords, one matching only inside a keyword
    const blocks = [
        { title: "Text", keywords: ["paragraph"] },
        { title: "Quote", keywords: ["blockquote"] },
        { title: "Heading 1", keywords: ["h1"] },
        { title: "Toggle heading 1", keywords: ["h1", "collapse"] },
    ];
    const rank = (search: string, filter?: null) =>
        createAutocomplete({ defaultValue: search, ...(filter === null ? { filter } : {}) })
            .rank(blocks, (block) => [block.title, ...block.keywords])
            .map((block) => block.title);

    // put word starts before matches inside a word, and keep every item without a search or filter
    expect({ heading: rank("h"), empty: rank(""), unfiltered: rank("h", null) }).toEqual({
        heading: ["Heading 1", "Toggle heading 1", "Text"],
        empty: ["Text", "Quote", "Heading 1", "Toggle heading 1"],
        unfiltered: ["Text", "Quote", "Heading 1", "Toggle heading 1"],
    });
});

test("read no words without a search", () => {
    // match against an empty search and an unfiltered one
    const reads: string[] = [];
    const word = (text: string) => () => {
        reads.push(text);

        return text;
    };
    createAutocomplete({}).matches(word("empty"), () => []);
    createAutocomplete({ defaultValue: "ma", filter: null }).matches(word("unfiltered"), () => []);
    createAutocomplete({ defaultValue: "ma" }).matches(word("searched"), () => []);

    // only the search that filters reads the item's words
    expect(reads).toEqual(["searched"]);
});

test("drive the list from the field", () => {
    // render a search over three fruits and move down once
    const { container } = render(() => (
        <Autocomplete>
            <AutocompleteInput aria-label="Fruit" />
            <ListBox aria-label="Fruits">
                <ListBoxItem>Apple</ListBoxItem>
                <ListBoxItem>Banana</ListBoxItem>
                <ListBoxItem>Mango</ListBoxItem>
            </ListBox>
        </Autocomplete>
    ));
    flush();
    const input = container.querySelector("input");
    const press = (key: string): boolean => {
        const event = new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true });
        input?.dispatchEvent(event);
        flush();

        return event.defaultPrevented;
    };
    const taken = [press("ArrowDown"), press("ArrowLeft"), press("Home")];
    const focused = () =>
        document.getElementById(input?.getAttribute("aria-activedescendant") ?? "");
    const moved = focused()?.textContent;
    if (input !== null) {
        input.value = "an";
        input.dispatchEvent(new InputEvent("input", { bubbles: true }));
    }
    flush();

    // the caret takes the left and right arrows, and a new search focuses its first match
    expect({
        controls:
            input?.getAttribute("aria-controls") === container.querySelector("[role=listbox]")?.id,
        taken,
        moved,
        searched: focused()?.textContent,
    }).toEqual({ controls: true, taken: [true, false, true], moved: "Apple", searched: "Banana" });
});
