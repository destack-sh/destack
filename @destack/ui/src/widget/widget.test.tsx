import type { ScreenPlace } from "@destack/object";
import { present } from "@destack/schema";
import { expect, test } from "@destack/test";
import { flush } from "@destack/view";
import { render } from "@destack/view/test";
import { WidgetGrid, WidgetItem, WidgetPreview } from "./widget.tsx";

/** Send a platform's drag event to an element. */
function send(element: Element, type: string, transfer: Readonly<Record<string, unknown>>): void {
    const event = new Event(type, { bubbles: true, cancelable: true });
    Object.assign(event, {
        clientX: 10,
        clientY: 200,
        relatedTarget: null,
        view: element.ownerDocument.defaultView,
        dataTransfer: { effectAllowed: "all", items: [], types: [], ...transfer },
    });
    element.dispatchEvent(event);
    flush();
}

test("add a dragged preview below a widget", () => {
    // show a screen with a widget beside a preview
    const added: { readonly widget: string; readonly place: ScreenPlace }[] = [];
    const { container } = render(() => (
        <>
            <WidgetGrid
                label="Home"
                isEditing
                onAdd={(widget, place) => void added.push({ widget, place })}
            >
                <WidgetItem
                    id="search"
                    label="Search"
                    place={{ column: 0, row: 0 }}
                    size={{ columns: 4, rows: 2 }}
                >
                    Search
                </WidgetItem>
            </WidgetGrid>
            <WidgetPreview widget="today" size={{ columns: 3, rows: 3 }}>
                Today
            </WidgetPreview>
        </>
    ));
    flush();
    const grid = present(container.querySelector("[data-slot=widget-grid]"), "the grid");
    grid.getBoundingClientRect = () => new DOMRect(0, 0, 400, 400);

    // lift the preview
    const brought = new Map<string, string>();
    const preview = present(container.querySelector("[data-slot=widget-preview]"), "the preview");
    send(preview, "dragstart", {
        setData: (type: string, value: string) => void brought.set(type, value),
    });

    // drag it over the grid, which a browser repeats, and drop it
    const types = [...brought.keys()];
    const items = [...brought].map(([type, value]) => ({
        kind: "string",
        type,
        getAsString: (receive: (text: string) => void) => receive(value),
    }));
    send(grid, "dragover", { types });
    send(grid, "dragover", { types });
    const announced = container.querySelector("[data-slot=drag-announcer]")?.textContent;
    send(grid, "drop", { types, items, getData: (type: string) => brought.get(type) ?? "" });

    expect({ announced: announced?.replaceAll(/[⁦-⁩]/gu, ""), added }).toEqual({
        announced: "the dragged item moved to column 1, row 3 in Home.",
        added: [{ widget: "today", place: { column: 0, row: 2 } }],
    });
});
