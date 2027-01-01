import { none } from "@destack/access";
import { MemoryNavigation } from "@destack/environment/browser";
import { argument, plural, t } from "@destack/locale";
import { defineObject, field } from "@destack/object";
import { Repeat, schema } from "@destack/schema";
import { Scope } from "@destack/sync";
import { expect, onTestFinished, test, vi } from "@destack/test";
import { ActionRegistry, createSignal, flush, For, LocationState } from "@destack/view";
import { render, stubPopovers, testBrowser, wait } from "@destack/view/test";
import { TableHead, TableHeader, TableRow } from "../table/index.ts";
import { ObjectTable, ObjectTableRow, ObjectTableRows, ObjectTableValue } from "./object-table.tsx";
import { layOutElements, layOutItems } from "../virtualizer/test/layout.ts";

/** A class of a gym, with fields a menu asks for and structures it does not. */
const lesson = defineObject(
    {
        name: "lesson",
        plural: "lessons",
        title: t`${plural(argument("count"), { one: "lesson", other: "lessons" })}`,
        scope: Scope.universe.id,
        fields: {
            level: field.enum(["easy", "hard"]).labeled(t`level`),
            repeat: field
                .json(Repeat)
                .optional()
                .labeled(t`repeat`),
            rooms: field
                .json(schema.array(schema.string()))
                .default([])
                .labeled(t`rooms`),
        },
        access: { permissions: { read: none(), write: none() } },
    },
    (method) => ({ update: method.update({ permission: "write" }) }),
);

/** A lesson as its table stores it. */
const ROW = {
    id: "lesson-01996ab0-0000-7000-8000-000000000001",
    scope: Scope.universe.id,
    level: "easy",
    repeat: {
        rules: [{ frequency: "weekly", interval: 1, until: "2027-04-28" }],
        firstDay: 1,
        added: [],
        skipped: [],
    },
    rooms: ["Hall", "Yard"],
};

test("show a structure as it is, beside the selects of other fields", async () => {
    stubPopovers();
    const { container } = render(
        () => (
            <table>
                <tbody>
                    <ObjectTableRow object={lesson} row={ROW}>
                        <For each={["level", "repeat", "rooms"]}>
                            {(name) => (
                                <td>
                                    <ObjectTableValue object={lesson} row={ROW} name={name} />
                                </td>
                            )}
                        </For>
                    </ObjectTableRow>
                </tbody>
            </table>
        ),
        { actions: new ActionRegistry() },
    );
    await wait(0);
    flush();

    // expect a select for the level alone, and both structures in words
    const cells = [...container.querySelectorAll("td")];
    const selects = cells.map((cell) => cell.querySelector("[data-slot=action-select]") !== null);
    const [, ...structures] = cells.map((cell) =>
        cell.textContent.replaceAll(/[\u2066-\u2069]/gu, ""),
    );
    expect({ selects, structures }).toEqual({
        selects: [true, false, false],
        structures: ["Every week until Apr 28, 2027", "HallYard"],
    });
});

test("render the rows in view and some after them", () => {
    // render a thousand lessons in a table with room for ten
    const height = 41;
    layOutElements({ client: 10 * height, scroll: 1000 * height });
    layOutItems(() => height);
    const rows = Array.from({ length: 1000 }, (_, index) => ({ ...ROW, id: String(index) }));
    const { container } = render(
        () => (
            <ObjectTable object={lesson}>
                <ObjectTableRows each={rows}>
                    {(row) => (
                        <ObjectTableRow object={lesson} row={row()}>
                            <td>{row().level}</td>
                        </ObjectTableRow>
                    )}
                </ObjectTableRows>
            </ObjectTable>
        ),
        { actions: new ActionRegistry() },
    );
    flush();

    // expect the ten and eight more
    const shown = [...container.querySelectorAll("tr[data-anchor]")].map((row) =>
        Number(row.getAttribute("data-anchor")),
    );
    expect(shown).toEqual(Array.from({ length: 18 }, (_, index) => index));
});

test("leave the focus in a table that stops ordering rows", () => {
    // focus a row of a table whose rows a drag moves
    layOutElements({ client: 410, scroll: 410 });
    layOutItems(() => 41);
    const [isManual, setManual] = createSignal(true);
    const { container } = render(
        () => (
            <ObjectTable object={lesson} onMove={isManual() ? () => undefined : undefined}>
                <ObjectTableRows each={[ROW]}>
                    {(row) => (
                        <ObjectTableRow object={lesson} row={row()}>
                            <td>
                                <button type="button">{row().level}</button>
                            </td>
                        </ObjectTableRow>
                    )}
                </ObjectTableRows>
            </ObjectTable>
        ),
        { actions: new ActionRegistry() },
    );
    flush();
    const button = container.querySelector("button");
    button?.focus();

    // read whether the row stays in place, and where the focus is
    const read = () => ({
        isDisabled: container.querySelector("tr[data-anchor]")?.hasAttribute("data-disabled"),
        isFocused: button !== null && document.activeElement === button,
    });
    const before = read();
    setManual(false);
    flush();

    expect([before, read()]).toEqual([
        { isDisabled: false, isFocused: true },
        { isDisabled: true, isFocused: true },
    ]);
});

test("draw the rows of the entry's place first", () => {
    // go back to an entry scrolled to row 300 of 400
    const height = 41;
    layOutElements({ client: 10 * height, scroll: 400 * height });
    layOutItems(() => height);
    const navigation = new MemoryNavigation("https://gym.example.test/lessons");
    LocationState.update(navigation, navigation.currentEntry.key, {
        scroll: { top: 300 * height, anchor: { key: "300", offset: 0 } },
    });

    // move the rows up as their viewport scrolls
    const place = vi
        .spyOn(HTMLTableSectionElement.prototype, "getBoundingClientRect")
        .mockImplementation(function (this: HTMLTableSectionElement) {
            const viewport = this.closest("[data-slot=object-table-viewport]");

            return new DOMRect(0, -(viewport?.scrollTop ?? 0));
        });
    onTestFinished(() => place.mockRestore());
    const rows = Array.from({ length: 400 }, (_, index) => ({ ...ROW, id: String(index) }));

    // record each row drawn
    const drawn = new Set<number>();
    render(
        () => (
            <ObjectTable object={lesson}>
                <ObjectTableRows each={rows}>
                    {(row) => {
                        drawn.add(Number(row().id));

                        return (
                            <ObjectTableRow object={lesson} row={row()}>
                                <td>{row().level}</td>
                            </ObjectTableRow>
                        );
                    }}
                </ObjectTableRows>
            </ObjectTable>
        ),
        { actions: new ActionRegistry(), environment: { ...testBrowser(), navigation } },
    );
    flush();

    // expect the ten in view, with eight more on either side
    expect([...drawn].toSorted((left, right) => left - right)).toEqual(
        Array.from({ length: 26 }, (_, index) => 292 + index),
    );
});

test("fix the column widths as a person scrolls, until the room across changes", () => {
    // resize the elements by hand
    const resizes = new Set<() => void>();
    vi.stubGlobal(
        "ResizeObserver",
        class {
            /** Tell of a resize by hand. */
            constructor(callback: () => void) {
                resizes.add(callback);
            }
            /** Watch nothing. */
            observe(): void {}
            /** Watch nothing. */
            unobserve(): void {}
            /** Watch nothing. */
            disconnect(): void {}
        },
    );
    onTestFinished(() => void vi.unstubAllGlobals());
    const size = { client: 800, scroll: 800 };
    layOutElements(size);
    const { container } = render(
        () => (
            <ObjectTable object={lesson}>
                <TableHeader>
                    <TableRow>
                        <TableHead>Level</TableHead>
                        <TableHead>Room</TableHead>
                    </TableRow>
                </TableHeader>
            </ObjectTable>
        ),
        { actions: new ActionRegistry() },
    );
    flush();
    const count = () => container.querySelectorAll("col").length;
    const resize = () => {
        resizes.forEach((each) => each());
        flush();
    };
    const counts = [count()];

    // scroll, report a resize with the same width, then a narrower one
    container.querySelector("thead")?.dispatchEvent(new WheelEvent("wheel", { bubbles: true }));
    flush();
    counts.push(count());
    resize();
    counts.push(count());
    size.client = 400;
    resize();
    counts.push(count());

    expect(counts).toEqual([0, 2, 2, 0]);
});
