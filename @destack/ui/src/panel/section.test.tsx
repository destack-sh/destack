import { t } from "@destack/locale";
import { defineAction } from "@destack/object";
import { expect, test } from "@destack/test";
import { createSignal, flush, onCleanup, useActions } from "@destack/view";
import { render } from "@destack/view/test";
import { PanelSection, PanelSectionList } from "./index.ts";

/** Add a guest. */
const addGuest = defineAction({
    name: "guest.add",
    title: t.context("action")`Add guest`,
    icon: "plus",
});

/** Remove every guest. */
const clearGuests = defineAction({
    name: "guest.clear",
    title: t.context("action")`Remove guests`,
    icon: "minus",
});

/** Read the headings and buttons of a panel in their order, hidden ones included. */
function shownIn(container: Element): string[] {
    const shown = [...container.querySelectorAll("h3, button, p")];

    return shown.map(
        (each) => `${each.tagName} ${each.getAttribute("aria-label") ?? each.textContent ?? ""}`,
    );
}

/** Render a panel of guests and a note, with the two values a person changes. */
function renderPanel() {
    // follow the guests and the object the panel shows
    const [guests, setGuests] = createSignal<readonly string[]>([]);
    const [shown, setShown] = createSignal("dinner");
    const Panel = () => {
        const actions = useActions();
        onCleanup(actions.handle(addGuest, { run: () => void setGuests(["Ada"]) }));
        onCleanup(actions.handle(clearGuests, { run: () => void setGuests([]) }));

        return (
            <PanelSectionList of={shown()}>
                <PanelSection
                    label={t.context("label")`guests`}
                    icon="users"
                    add={addGuest}
                    remove={clearGuests}
                    when={guests().length > 0}
                >
                    <p>{guests().join(", ")}</p>
                </PanelSection>
                <PanelSection label={t.context("label")`note`} icon="text" add={null}>
                    <p>Bring bread</p>
                </PanelSection>
            </PanelSectionList>
        );
    };
    const { container } = render(() => <Panel />);

    return { container, setGuests, setShown };
}

test("open a section once it has content, and place it with the next object", () => {
    // offer the empty one in the list of what to add
    const { container, setGuests, setShown } = renderPanel();
    expect(shownIn(container)).toEqual(["H3 Note", "P Bring bread", "BUTTON Add", "BUTTON Guests"]);

    // leave the list in place while the section opens
    setGuests(["Ada"]);
    flush();
    expect(shownIn(container).toSorted()).toEqual([
        "BUTTON Add",
        "BUTTON Guests",
        "BUTTON Remove guests",
        "H3 Guests",
        "H3 Note",
        "P Ada",
        "P Bring bread",
    ]);

    // place it for the next object
    setShown("lunch");
    flush();
    expect(shownIn(container)).toEqual([
        "H3 Guests",
        "BUTTON Remove guests",
        "P Ada",
        "H3 Note",
        "P Bring bread",
        "BUTTON Add",
    ]);

    // leave the heading in place once its content goes
    setGuests([]);
    flush();
    expect(shownIn(container)).toEqual([
        "H3 Guests",
        "BUTTON Add guest",
        "H3 Note",
        "P Bring bread",
        "BUTTON Add",
    ]);
});
