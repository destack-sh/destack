import { Random } from "@destack/environment";
import { SimulatedRandom } from "@destack/environment/simulation";
import { PackageId } from "@destack/package";
import { JsonValue, MergePatch } from "@destack/schema";
import { expect, test } from "@destack/test";
import { Screen, ScreenArea, type ScreenSize } from "./screen.ts";

/** The package of the widgets. */
const PACKAGE = PackageId.parse("package-00000000-0000-7000-8000-000000000001");

/** List a screen's widgets with their places and sizes. */
function read(screen: Screen): readonly string[] {
    return Screen.list(screen).map(
        ({ id, place, size }) =>
            `${id} ${String(place.column)},${String(place.row)} ${String(size.columns)}x${String(size.rows)}`,
    );
}

/** Add widgets of some sizes. */
function lay(sizes: Readonly<Record<string, ScreenSize>>): Screen {
    return Object.entries(sizes).reduce(
        (screen, [id, size]) =>
            Screen.add(screen, id, {
                widget: { packageId: PACKAGE, name: "list" },
                size,
                ground: "card",
                properties: {},
            }),
        Screen.parse({ name: "start", title: "Start", widgets: {} }),
    );
}

/** Move a widget to a place. */
function move(screen: Screen, id: string, column: number, row: number): Screen {
    // read the step from where the widget stands
    const home = Screen.list(screen).find((each) => each.id === id)?.place;
    const [fromColumn, fromRow] = [home?.column ?? 0, home?.row ?? 0];

    return Screen.move(screen, [id], { columns: column - fromColumn, rows: row - fromRow });
}

/** Two halves beside each other, above another two. */
const HALVES = {
    one: { columns: 6, rows: 2 },
    two: { columns: 6, rows: 4 },
    three: { columns: 6, rows: 2 },
    four: { columns: 6, rows: 2 },
};

test("arrange widgets", () => {
    // resize, move, configure and remove
    const screen = lay(HALVES);
    const configured = Screen.configure(screen, "two", { layout: "board" });
    expect({
        laid: read(screen),
        taller: read(Screen.resize(screen, "one", { column: 0, row: 0, columns: 6, rows: 5 })),
        wider: read(Screen.resize(screen, "one", { column: 0, row: 0, columns: 8, rows: 2 })),
        fromStart: read(Screen.resize(screen, "two", { column: 4, row: 0, columns: 8, rows: 4 })),
        down: read(move(screen, "one", 0, 2)),
        across: read(move(screen, "one", 6, 0)),
        below: read(move(screen, "one", 3, 12)),
        together: read(Screen.move(screen, ["one", "three"], { columns: 9, rows: 0 })),
        edge: read(Screen.move(screen, ["one", "two"], { columns: -3, rows: -1 })),
        removed: read(Screen.remove(screen, ["one", "three"])),
        plain: Screen.list(Screen.ground(screen, ["one", "two"], "plain")).map(
            ({ ground }) => ground,
        ),
        configured: configured.widgets["two"]?.properties,
    }).toEqual({
        laid: ["one 0,0 6x2", "two 6,0 6x4", "three 0,2 6x2", "four 0,4 6x2"],
        taller: ["one 0,0 6x5", "two 6,0 6x4", "three 0,5 6x2", "four 0,7 6x2"],
        wider: ["one 0,0 8x2", "three 0,2 6x2", "two 6,2 6x4", "four 0,4 6x2"],
        fromStart: ["two 4,0 8x4", "one 0,4 6x2", "three 0,6 6x2", "four 0,8 6x2"],
        down: ["three 0,0 6x2", "two 6,0 6x4", "one 0,2 6x2", "four 0,4 6x2"],
        across: ["one 6,0 6x2", "three 0,2 6x2", "two 6,2 6x4", "four 0,4 6x2"],
        below: ["two 6,0 6x4", "three 0,2 6x2", "four 0,4 6x2", "one 3,12 6x2"],
        together: ["one 6,0 6x2", "three 6,2 6x2", "four 0,4 6x2", "two 6,4 6x4"],
        edge: ["one 0,0 6x2", "two 6,0 6x4", "three 0,2 6x2", "four 0,4 6x2"],
        removed: ["two 6,0 6x4", "four 0,4 6x2"],
        plain: ["plain", "plain", "card", "card"],
        configured: { layout: "board" },
    });
});

test("settle random areas", () => {
    const random = new SimulatedRandom(3);
    const pick = (count: number) => Random.int(random, count);
    for (let round = 0; round < 200; round += 1) {
        // draw areas anywhere, and one that pushes the others
        const areas = new Map(
            Array.from({ length: 1 + pick(10) }, (_, index): [string, ScreenArea] => {
                const columns = 1 + pick(12);

                return [
                    String(index),
                    { columns, rows: 1 + pick(6), column: pick(13 - columns), row: pick(20) },
                ];
            }),
        );
        const settled = ScreenArea.settle(areas, ["0"]);

        // cover each cell once, and stay where they are
        const all = [...settled.values()];
        const overlaps = all.filter((one, index) =>
            all.slice(index + 1).some((other) => ScreenArea.isOver(one, other)),
        );
        expect(overlaps).toEqual([]);
        expect(settled.size).toBe(areas.size);
        expect(ScreenArea.settle(settled)).toEqual(settled);
    }
});

test("merge the changes of two people", () => {
    // change the same screen on two devices at once
    const screen = lay(HALVES);
    const ada = Screen.configure(move(screen, "four", 6, 0), "three", { layout: "board" });
    const bob = Screen.resize(screen, "two", { column: 6, row: 0, columns: 6, rows: 5 });

    // write both as patches, in either order
    const [first, second] = [ada, bob].map((next) => MergePatch.diff(Screen, screen, next));
    const merge = (patches: readonly unknown[]) =>
        read(
            Screen.parse(
                patches.reduce<JsonValue>(
                    (value, patch) => MergePatch.apply(Screen, value, JsonValue.of(patch)),
                    JsonValue.of(screen),
                ),
            ),
        );
    const merged = ["one 0,0 6x2", "four 6,0 6x2", "three 0,2 6x2", "two 6,2 6x5"];
    expect([merge([first, second]), merge([second, first])]).toEqual([merged, merged]);
});
