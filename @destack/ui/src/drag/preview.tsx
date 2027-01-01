import { present } from "@destack/schema";
import * as style from "@destack/style";
import { color, radius, shadow, stroke } from "@destack/theme/tokens.stylex";
import { createMemo, type JSX, onSettled, Show } from "@destack/view";
import type { DragManager } from "./drag.ts";
import { surfaces } from "@destack/theme/surface.stylex";

/** The styles of a drag's preview. */
const styles = style.create({
    preview: {
        position: "fixed",
        top: 0,
        right: "auto",
        bottom: "auto",
        left: 0,
        margin: 0,
        padding: 0,
        borderStyle: "none",
        overflow: "visible",
        color: "inherit",
        backgroundColor: "transparent",
        pointerEvents: "none",
    },
    raised: {
        backgroundColor: surfaces.ground,
        borderRadius: radius[2],
        boxShadow: `0 0 0 ${stroke.border} ${color.border}, ${shadow.overlay}`,
    },
    // round the ground as the item is, so it stays behind it
    rounded: (corners: string) => ({
        borderRadius: corners,
    }),
    place: (x: number, y: number, width: number, height: number) => ({
        width: `${String(width)}px`,
        height: `${String(height)}px`,
        translate: `${String(x)}px ${String(y)}px`,
    }),
});

/** The properties of a drag's preview. */
export interface DragPreviewProperties {
    /** The drags. */
    readonly manager: DragManager;
    /** Read the element a dragged item shows as. */
    readonly element: (id: string) => HTMLElement | undefined;
}

/** Render a copy of the item a pointer drags above the page. */
export function DragPreview(properties: DragPreviewProperties): JSX.Element {
    // preview a pointer's drag that the browser draws no picture of
    const source = createMemo(() => {
        const operation = properties.manager.operation();

        return operation === undefined ||
            operation.pointer === "keyboard" ||
            operation.picture === "browser"
            ? undefined
            : operation.draggable;
    });

    return (
        <Show when={source()} keyed>
            {(id) => {
                // copy the item where it stands as the drag lifts
                const element = properties.element(id);
                const bounds = element?.getBoundingClientRect();
                const copy = element?.cloneNode(true);
                if (bounds === undefined || !(copy instanceof HTMLElement)) {
                    return null;
                }

                // show the copy at full strength under no id of the item's
                copy.style.opacity = "1";
                for (const each of [copy, ...copy.querySelectorAll("[id]")]) {
                    each.removeAttribute("id");
                }

                // set a table row's cells at their widths inside a table around it
                const shown =
                    element instanceof HTMLTableRowElement ? previewOf(element, copy) : copy;
                const operation = () => properties.manager.operation();
                const corners = element === undefined ? undefined : cornersOf(element);

                // raise the copy above the page once it stands in the document
                let preview: HTMLDivElement | undefined;
                onSettled(() => preview?.showPopover());

                return (
                    <div
                        popover="manual"
                        inert
                        aria-hidden="true"
                        data-slot="drag-preview"
                        ref={(created) => {
                            preview = created;
                            created.append(shown);
                        }}
                        {...style.attrs(
                            styles.preview,
                            styles.raised,
                            corners !== undefined && styles.rounded(corners),
                            styles.place(
                                bounds.left + (operation()?.offsetX ?? 0),
                                bounds.top + (operation()?.offsetY ?? 0),
                                bounds.width,
                                bounds.height,
                            ),
                        )}
                    />
                );
            }}
        </Show>
    );
}

/** Read the corners an item draws: its own, else those of the part that fills it. */
function cornersOf(item: HTMLElement): string | undefined {
    // follow the first parts laid out as large as the item, until one is round
    let part: Element | null = item;
    while (
        part instanceof HTMLElement &&
        part.offsetWidth === item.offsetWidth &&
        part.offsetHeight === item.offsetHeight
    ) {
        const { borderRadius } = getComputedStyle(part);
        if (borderRadius !== "" && borderRadius !== "0px") {
            return borderRadius;
        }
        part = part.firstElementChild;
    }

    return undefined;
}

/** Wrap a row's copy in a table, each cell as wide as the row's. */
function previewOf(row: HTMLTableRowElement, copy: HTMLElement): HTMLElement {
    // match each cell's width to the row's
    const cells = [...row.cells];
    for (const [index, cell] of [...copy.children].entries()) {
        const width = present(
            cells[index],
            `the dragged row's cell ${String(index)}`,
        ).getBoundingClientRect().width;
        if (cell instanceof HTMLElement) {
            cell.style.width = `${String(width)}px`;
            cell.style.minWidth = `${String(width)}px`;
            cell.style.maxWidth = `${String(width)}px`;
        }
    }

    // put the row in a table and body of the row's width, the table styled as the row's table
    const source = present(row.closest("table"), "the dragged row's table");
    const table = row.ownerDocument.createElement("table");
    const body = row.ownerDocument.createElement("tbody");
    table.className = source.className;
    table.style.width = `${String(row.getBoundingClientRect().width)}px`;
    body.append(copy);
    table.append(body);

    return table;
}
