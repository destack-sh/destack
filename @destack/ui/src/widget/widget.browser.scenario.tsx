import { ObjectError, ScreenArea, type ScreenPlace, type ScreenSize } from "@destack/object";
import { defineScenario } from "@destack/scenario";
import { createSignal, For, type JSX } from "@destack/view";
import { viewInteraction } from "@destack/view/scenario";
import { Emblem } from "../emblem/index.ts";
import { Tile, TileMedia, TileTitle } from "../tile/index.ts";
import { WidgetContent, WidgetGrid, WidgetItem } from "./widget.tsx";

/** A widget of the scenarios. */
interface Example {
    /** The id and title. */
    readonly id: string;
    /** How many cells it covers. */
    readonly size: ScreenSize;
    /** The place. */
    readonly place: ScreenPlace;
}

/** The widgets of a small screen. */
const EXAMPLES: readonly Example[] = [
    { id: "Greeting", size: { columns: 6, rows: 4 }, place: { column: 0, row: 0 } },
    { id: "Search", size: { columns: 6, rows: 1 }, place: { column: 6, row: 0 } },
    { id: "Tasks", size: { columns: 1, rows: 2 }, place: { column: 6, row: 1 } },
    { id: "Pages", size: { columns: 1, rows: 2 }, place: { column: 7, row: 1 } },
    { id: "Up next", size: { columns: 4, rows: 6 }, place: { column: 8, row: 1 } },
    { id: "Today", size: { columns: 3, rows: 6 }, place: { column: 0, row: 4 } },
    { id: "Board", size: { columns: 5, rows: 4 }, place: { column: 3, row: 7 } },
    { id: "Drawing", size: { columns: 2, rows: 4 }, place: { column: 3, row: 4 } },
];

/** Render the widgets, which a person arranges. */
function Screen(properties: {
    /** Whether a person arranges the widgets. */
    readonly isEditing: boolean;
}): JSX.Element {
    const [widgets, setWidgets] = createSignal(EXAMPLES);
    const [selected, setSelected] = createSignal<readonly string[]>([]);

    return (
        <WidgetGrid
            label="Home"
            isEditing={properties.isEditing}
            selected={selected()}
            onSelectedChange={(ids) => void setSelected(ids)}
            onMove={(places) =>
                void setWidgets((all) =>
                    all.map((each) => ({ ...each, place: places.get(each.id) ?? each.place })),
                )
            }
        >
            <For each={widgets()} keyed={({ id }) => id}>
                {(widget) => {
                    const isApp = () => widget().size.columns === 1;

                    return (
                        <WidgetItem
                            id={widget().id}
                            label={widget().id}
                            place={widget().place}
                            size={widget().size}
                            variant={isApp() ? "plain" : "card"}
                            onResize={({ column, row, columns, rows }) =>
                                void setWidgets((all) => {
                                    // push what the area covers
                                    const size = { columns, rows };
                                    const areas = new Map(
                                        all.map((each) => [
                                            each.id,
                                            each.id === widget().id
                                                ? { column, row, ...size }
                                                : { ...each.place, ...each.size },
                                        ]),
                                    );
                                    const settled = ScreenArea.settle(areas, [widget().id]);

                                    return all.map((each) => ({
                                        ...each,
                                        size: each.id === widget().id ? size : each.size,
                                        place: settled.get(each.id) ?? each.place,
                                    }));
                                })
                            }
                        >
                            <WidgetContent>
                                {isApp() ? (
                                    <Tile href="#app">
                                        <TileMedia
                                            color={widget().id === "Tasks" ? "green" : "yellow"}
                                        >
                                            <Emblem
                                                icon={
                                                    widget().id === "Tasks"
                                                        ? "square-check"
                                                        : "files"
                                                }
                                            />
                                        </TileMedia>
                                        <TileTitle>{widget().id}</TileTitle>
                                    </Tile>
                                ) : (
                                    widget().id
                                )}
                            </WidgetContent>
                        </WidgetItem>
                    );
                }}
            </For>
        </WidgetGrid>
    );
}

/** A screen of widgets. */
export const widgetScreen = defineScenario({
    of: WidgetItem,
    interaction: viewInteraction,
    name: "screen",
    render: () => <Screen isEditing={false} />,
    when: [],
});

/** Fail as content does that the server refuses. */
function Broken(): JSX.Element {
    throw ObjectError.of("SERVER_UNAVAILABLE", "space is unavailable: it is off");
}

/** Show a failure in a wide, a narrow and a low widget. */
export const widgetFailures = defineScenario({
    of: WidgetItem,
    interaction: viewInteraction,
    name: "failures",
    render: () => (
        <WidgetGrid label="Home" isEditing={false}>
            <For
                each={EXAMPLES.filter(({ id }) => ["Greeting", "Search", "Today"].includes(id))}
                keyed={({ id }) => id}
            >
                {(widget) => (
                    <WidgetItem
                        id={widget().id}
                        label={widget().id}
                        place={widget().place}
                        size={widget().size}
                    >
                        <WidgetContent>
                            <Broken />
                        </WidgetContent>
                    </WidgetItem>
                )}
            </For>
        </WidgetGrid>
    ),
    when: [],
});

/** Move a widget to the end by the keys, then enlarge the widget. */
export const widgetArrange = defineScenario({
    of: WidgetItem,
    interaction: viewInteraction,
    name: "arrange",
    render: () => <Screen isEditing />,
    when: [
        { focus: { role: "button", name: "Move Search" } },
        { press: " " },
        { press: "ArrowDown" },
        {
            press: " ",
            then: [
                {
                    text: { role: "status" },
                    is: "Search dropped at column 7, row 2 in Home.",
                },
            ],
        },
        { focus: { role: "button", name: "Resize Search" } },
        { press: "ArrowDown" },
    ],
});

/** Drag a widget by the pointer over another. */
export const widgetDrag = defineScenario({
    of: WidgetItem,
    interaction: viewInteraction,
    name: "drag",
    render: () => <Screen isEditing />,
    when: [
        { pointerMove: { role: "button", name: "Move Drawing" } },
        { pointerDown: {} },
        {
            pointerMove: { role: "button", name: "Move Greeting" },
            position: { x: 60, y: 60 },
        },
        { wait: 400 },
        {
            pointerUp: {},
            then: [
                {
                    text: { role: "status" },
                    is: "Drawing dropped at column 1, row 1 in Home.",
                },
            ],
        },
    ],
});

/** Drag the start edge of a widget, with the end in place. */
export const widgetResize = defineScenario({
    of: WidgetItem,
    interaction: viewInteraction,
    name: "resize",
    render: () => <Screen isEditing />,
    when: [
        { pointerMove: { role: "region", name: "Drawing" }, position: { x: 2, y: 60 } },
        { pointerDown: {} },
        {
            pointerMove: { role: "region", name: "Drawing" },
            position: { x: 190, y: 60 },
        },
        { pointerUp: {} },
    ],
});

/** A screen of widgets on a phone. */
export const widgetPhone = defineScenario({
    of: WidgetItem,
    interaction: viewInteraction,
    name: "phone",
    globals: { device: "phone" },
    render: () => <Screen isEditing={false} />,
    when: [],
});
