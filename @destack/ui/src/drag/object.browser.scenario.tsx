import { Transfer } from "@destack/object";
import { Submission } from "@destack/object/client";
import { defineScenario } from "@destack/scenario";
import {
    createSignal,
    EnvironmentContext,
    For,
    type JSX,
    Loading,
    Outlet,
    PageEntryContext,
    Show,
    untrack,
    useClient,
    useEnvironment,
    useLink,
    usePageEntry,
    useQuery,
} from "@destack/view";
import { ShellRoot, useShell } from "@destack/view/frame";
import { viewInteraction } from "@destack/view/scenario";
import {
    Board,
    BoardColumn,
    BoardColumnContent,
    BoardColumnHeader,
    BoardColumnList,
} from "../board/index.ts";
import {
    ObjectChip,
    ObjectChipIcon,
    ObjectChipTitle,
    ObjectChipTrigger,
    ObjectNavigationContext,
} from "../object-chip/index.ts";
import { Canvas, CanvasShapes, CanvasViewport } from "../canvas/canvas.tsx";
import { CanvasChange } from "../canvas/state.ts";
import type { CanvasShape } from "../canvas/shape.ts";
import { ObjectEmbed } from "../object-embed/index.ts";
import { Breadcrumb, BreadcrumbList } from "../breadcrumb/index.ts";
import { ObjectTrail } from "../breadcrumb/object.tsx";
import { FrameContext } from "../frame/context.ts";
import { Gallery, GalleryItem, GridLayout } from "../gallery/index.ts";
import { PanelMenu, PanelMenuObject } from "../panel/index.ts";
import { Rail, RailItem } from "../rail/index.ts";
import { errand, errandRoute, errands } from "../test/errand.ts";
import { letter } from "../test/letter.ts";
import { session } from "../test/session.ts";
import { letterRoutes, sessionRoute, wiki } from "../test/wiki.ts";
import { DragItem, LINK_TYPE } from "./item.ts";
import { useObjectDrag } from "./object.ts";

/** The calls that write two letters. */
const LETTERS = [
    { call: "person.create", as: "owner", input: { name: "Mira Sander" }, bind: "mira" },
    ...["Posters for the launch", "Demo film"].map(
        (title, index) =>
            ({
                call: "letter.create",
                as: "owner",
                input: {
                    author: "$mira.reference",
                    title,
                    excerpt: "",
                    receivedAt: Date.UTC(2026, 8, 30 - index),
                },
            }) as const,
    ),
] as const;

/** The layout of the letters as pictures. */
const PICTURES = new GridLayout({ minimum: 110 });

/** Where the objects land. */
const COLUMN = { css: "[data-slot=board-column-content]" } as const;

/** The canvas where objects land on cards. */
const VIEWPORT = { css: "[data-slot=canvas-viewport]" } as const;

/** Drag an element with the mouse to the column, which adds the titles as cards. */
const dragOf = (css: string, titles: readonly string[]) =>
    [
        { pointerMove: { css, nth: 0 } },
        { pointerDown: {} },
        { pointerMove: COLUMN },
        { pointerUp: {}, then: [{ text: { css: "output" }, is: titles.join(", ") }] },
    ] as const;

/** Drag an object from every place that shows one to another view's board. */
export const objectDragPlaces = defineScenario({
    of: wiki,
    interaction: viewInteraction,
    name: "places",
    layout: "fullscreen",
    parameters: {},
    render: () => (
        <Shelled>
            <Places />
            <Cards />
        </Shelled>
    ),
    when: [
        ...LETTERS,
        { click: { role: "link", name: "List" } },
        // a list's row
        ...dragOf("[role=gridcell][draggable=true]", ["Posters for the launch"]),
        // a favorite
        ...dragOf("[data-slot=panel-menu-button]", [
            "Posters for the launch",
            "Posters for the launch",
        ]),
        // a chip
        ...dragOf("[data-slot=hover-card-trigger]", [
            "Posters for the launch",
            "Posters for the launch",
            "Posters for the launch",
        ]),
        // the page's own step in the breadcrumb
        ...dragOf("[data-slot=breadcrumb-page]", [
            "Posters for the launch",
            "Posters for the launch",
            "Posters for the launch",
            "Posters for the launch",
        ]),
        // a gallery's item
        ...dragOf("[data-slot=gallery-open]", [
            "Posters for the launch",
            "Posters for the launch",
            "Posters for the launch",
            "Posters for the launch",
            "Posters for the launch",
        ]),
    ],
});

/** The breadcrumb's own step, whose title is a field. */
const STEP = { css: "[data-slot=breadcrumb-page]" } as const;

/** Mark text in a title the person edits, whose step a drag takes otherwise. */
export const objectDragTitle = defineScenario({
    of: wiki,
    interaction: viewInteraction,
    name: "title",
    layout: "fullscreen",
    parameters: {},
    render: () => (
        <Shelled>
            <Places />
            <Cards />
        </Shelled>
    ),
    when: [
        ...LETTERS,
        { click: { role: "link", name: "List" } },
        // edit the title from the clicked letter on
        { click: STEP },
        { press: "Home" },
        { compose: ["The "], then: [{ text: STEP, is: "The Posters for the launch" }] },
        // mark the title from the first letter past the last
        { pointerMove: STEP, position: { x: 21, y: 8 } },
        { pointerDown: {} },
        { pointerMove: { css: "[data-slot=gallery-open]" } },
        { pointerUp: {}, then: [{ text: { css: "output" }, is: "" }] },
        { compose: ["Demo"], then: [{ text: STEP, is: "Demo" }] },
    ],
});

/** Open a place of the rail by waiting over it with a drag, then drop there. */
export const objectDragWait = defineScenario({
    of: wiki,
    interaction: viewInteraction,
    name: "wait",
    layout: "fullscreen",
    parameters: {},
    render: () => {
        // show the board once the place opens
        const [isOpen, setOpen] = createSignal(false);

        return (
            <Shelled>
                <div>
                    <Places />
                    <Rail>
                        <RailItem aria-label="Board" onClick={() => void setOpen(true)}>
                            B
                        </RailItem>
                    </Rail>
                </div>
                <Show when={isOpen()}>
                    <Cards />
                </Show>
            </Shelled>
        );
    },
    when: [
        ...LETTERS,
        { click: { role: "link", name: "List" } },
        { pointerMove: { css: "[data-slot=hover-card-trigger]" } },
        { pointerDown: {} },
        { pointerMove: { role: "button", name: "Board" } },
        { wait: 400, then: [{ count: COLUMN, is: 0 }] },
        { wait: 200, then: [{ count: COLUMN, is: 1 }] },
        { pointerMove: COLUMN },
        { pointerUp: {}, then: [{ text: { css: "output" }, is: "Posters for the launch" }] },
    ],
});

/** Drag the selected letters together. */
export const objectDragSelected = defineScenario({
    of: wiki,
    interaction: viewInteraction,
    name: "selected",
    layout: "fullscreen",
    parameters: {},
    render: () => (
        <Shelled>
            <Places />
            <Cards />
        </Shelled>
    ),
    when: [
        ...LETTERS,
        { click: { role: "link", name: "List" } },
        { press: "j" },
        { press: "x" },
        { press: "j" },
        { press: "x", then: [{ count: { text: "2 selected" }, is: 1 }] },
        ...dragOf("[role=gridcell][draggable=true]", ["Posters for the launch", "Demo film"]),
    ],
});

/** Drag the selected letters onto a canvas, which shows each on a card. */
export const objectDragCanvas = defineScenario({
    of: wiki,
    interaction: viewInteraction,
    name: "canvas",
    layout: "fullscreen",
    parameters: {},
    render: () => (
        <Shelled>
            <Places />
            <Desk />
        </Shelled>
    ),
    when: [
        ...LETTERS,
        { click: { role: "link", name: "List" } },
        { press: "j" },
        { press: "x" },
        { press: "j" },
        { press: "x", then: [{ count: { text: "2 selected" }, is: 1 }] },
        { pointerMove: { css: "[role=gridcell][draggable=true]", nth: 0 } },
        { pointerDown: {} },
        { pointerMove: VIEWPORT },
        {
            pointerUp: {},
            then: [{ count: { css: "[data-slot=object-embed-card]", within: VIEWPORT }, is: 2 }],
        },
    ],
});

/** The day the sessions land on. */
const DAY = "2026-10-14";

/** Drag a session of the month and one of another month onto a day, at the same time of day. */
export const objectDragDay = defineScenario({
    of: wiki,
    interaction: viewInteraction,
    name: "day",
    layout: "fullscreen",
    parameters: {},
    render: () => (
        <Shelled>
            <Chips />
            <Outlet view={wiki} />
        </Shelled>
    ),
    when: [
        { click: { role: "link", name: "Sessions" } },
        ...[
            { title: "Team sync", month: 9, hour: 9 },
            { title: "Winter review", month: 11, hour: 13 },
        ].map(
            ({ title, month, hour }) =>
                ({
                    call: "session.create",
                    as: "owner",
                    input: {
                        title,
                        when: {
                            kind: "timed",
                            startsAt: Date.UTC(2026, month, 5, hour),
                            endsAt: Date.UTC(2026, month, 5, hour + 2),
                            zone: "UTC",
                        },
                    },
                }) as const,
        ),
        ...[0, 1].flatMap(
            (nth) =>
                [
                    { pointerMove: { css: "[data-slot=hover-card-trigger]", nth } },
                    { pointerDown: {} },
                    {
                        pointerMove: {
                            css: `[data-slot=event-calendar-day][data-date="${DAY}"]`,
                        },
                    },
                    {
                        pointerUp: {},
                        then: [
                            {
                                count: {
                                    css: "[data-slot=event-calendar-event]",
                                    within: { css: `[role=gridcell]:has([data-date="${DAY}"])` },
                                },
                                is: nth + 1,
                            },
                        ],
                    },
                ] as const,
        ),
    ],
});

/** Drag a session onto another session's event, which moves the session to the same day. */
export const objectDragOnto = defineScenario({
    of: wiki,
    interaction: viewInteraction,
    name: "onto",
    layout: "fullscreen",
    parameters: {},
    render: () => (
        <Shelled>
            <Chips />
            <Outlet view={wiki} />
        </Shelled>
    ),
    when: [
        { click: { role: "link", name: "Sessions" } },
        ...[
            { title: "Team sync", day: 5 },
            { title: "Winter review", day: 14 },
        ].map(
            ({ title, day }) =>
                ({
                    call: "session.create",
                    as: "owner",
                    input: {
                        title,
                        when: {
                            kind: "timed",
                            startsAt: Date.UTC(2026, 9, day, 9),
                            endsAt: Date.UTC(2026, 9, day, 11),
                            zone: "UTC",
                        },
                    },
                }) as const,
        ),
        { pointerMove: { css: "[data-slot=hover-card-trigger]", nth: 0 } },
        { pointerDown: {} },
        {
            pointerMove: {
                css: "[data-slot=event-calendar-event]",
                within: { css: `[role=gridcell]:has([data-date="${DAY}"])` },
            },
        },
        {
            pointerUp: {},
            then: [
                {
                    count: {
                        css: "[data-slot=event-calendar-event]",
                        within: { css: `[role=gridcell]:has([data-date="${DAY}"])` },
                    },
                    is: 2,
                },
            ],
        },
    ],
});

/** The cards of a board's column. */
const cardsOf = (column: number) =>
    ({
        css: "[data-slot=board-item]",
        within: { css: "[data-slot=board-column-content]", nth: column },
    }) as const;

/** Drag an errand onto the cards of a full column, where a card takes links of other objects. */
export const objectDragCard = defineScenario({
    of: errands,
    interaction: viewInteraction,
    name: "card",
    layout: "fullscreen",
    parameters: {},
    render: () => (
        <Shelled>
            <Errands />
        </Shelled>
    ),
    when: [
        ...["Order the cake", "Buy candles"].map(
            (title) => ({ call: "errand.create", as: "owner", input: { title } }) as const,
        ),
        ...["Book the room", "Write the list", "Call Mira"].map(
            (title) =>
                ({
                    call: "errand.create",
                    as: "owner",
                    input: { title, status: "done" },
                }) as const,
        ),
        // drop a chip on the upper half of the second card
        { pointerMove: { css: "[data-slot=hover-card-trigger]", nth: 0 } },
        { pointerDown: {} },
        { pointerMove: { ...cardsOf(1), nth: 1 }, position: { x: 40, y: 4 } },
        {
            pointerUp: {},
            then: [
                { texts: cardsOf(0), is: ["Buy candles"] },
                {
                    texts: cardsOf(1),
                    is: ["Book the room", "Order the cake", "Write the list", "Call Mira"],
                },
            ],
        },
    ],
});

/** Render two columns in a shell. */
function Shelled(properties: { readonly children: JSX.Element }): JSX.Element {
    // frame the page in a shell at its own origin
    const entry = usePageEntry();
    const environment = useEnvironment();
    const host = {
        kind: "frame",
        origin: new URL(environment.navigation.currentEntry.url).origin,
        category: "main",
        panel: null,
    } as const;

    // navigate the page itself, as no other page moves it
    return (
        <ShellRoot host={host}>
            <EnvironmentContext value={environment}>
                <PageEntryContext value={entry}>
                    <div style={{ display: "grid", "grid-template-columns": "1fr 1fr" }}>
                        <FrameContext value={wiki}>{properties.children}</FrameContext>
                    </div>
                </PageEntryContext>
            </EnvironmentContext>
        </ShellRoot>
    );
}

/** Refuse to open a letter, which a link does. */
function refuse(): never {
    throw new TypeError("a letter opens by a link");
}

/** Read the route of a letter. */
function target(reference: { readonly id: string; readonly scope: string }) {
    return {
        route: letterRoutes.object,
        parameters: { letter: letter.reference(reference.scope, reference.id) },
    };
}

/** Render the first letter in each place that shows one. */
function Places(): JSX.Element {
    // read the letters
    useObjectDrag();
    const link = useLink(wiki);
    const client = useClient({ letter });
    const rows = useQuery(() => client.letter.findMany({ orderBy: { receivedAt: "desc" } }));

    return (
        <ObjectNavigationContext
            value={{
                link: (reference) => link(target(reference)),
                open: refuse,
                enter: refuse,
                show: refuse,
            }}
        >
            <div>
                <a {...link({ route: letterRoutes.list, parameters: {} })}>List</a>
                <Outlet view={wiki} />
                <Loading fallback={null}>
                    <Show when={rows()[0]}>
                        {(row) => {
                            const reference = () => letter.reference(row().scope, row().id);

                            return (
                                <>
                                    <PanelMenu>
                                        <PanelMenuObject reference={reference()} />
                                    </PanelMenu>
                                    <ObjectChip reference={reference()}>
                                        <ObjectChipTrigger>
                                            <ObjectChipIcon />
                                            <ObjectChipTitle />
                                        </ObjectChipTrigger>
                                    </ObjectChip>
                                    <Breadcrumb>
                                        <BreadcrumbList>
                                            <ObjectTrail view={wiki} reference={reference()} />
                                        </BreadcrumbList>
                                    </Breadcrumb>
                                    <Gallery
                                        aria-label="Pictures"
                                        each={[row()]}
                                        itemKey={({ id }) => id}
                                        layout={PICTURES}
                                    >
                                        {(picture) => (
                                            <GalleryItem
                                                label={picture().title}
                                                reference={reference()}
                                                onOpen={refuse}
                                            >
                                                <div style={{ height: "4rem" }}>
                                                    {picture().title}
                                                </div>
                                            </GalleryItem>
                                        )}
                                    </Gallery>
                                </>
                            );
                        }}
                    </Show>
                </Loading>
            </div>
        </ObjectNavigationContext>
    );
}

/** Render a chip of each session. */
function Chips(): JSX.Element {
    // read the sessions
    useObjectDrag();
    const link = useLink(wiki);
    const client = useClient({ session });
    const rows = useQuery(() => client.session.findMany({ orderBy: { title: "asc" } }));

    return (
        <ul>
            <li>
                <a {...link({ route: sessionRoute, parameters: {} })}>Sessions</a>
            </li>
            <Loading fallback={null}>
                <For each={rows()}>
                    {(row) => (
                        <li>
                            <ObjectChip reference={session.reference(row.scope, row.id)}>
                                <ObjectChipTrigger>
                                    <ObjectChipIcon />
                                    <ObjectChipTitle />
                                </ObjectChipTrigger>
                            </ObjectChip>
                        </li>
                    )}
                </For>
            </Loading>
        </ul>
    );
}

/** Render a chip of the first errand beside the board of all errands. */
function Errands(): JSX.Element {
    // read the errands
    useObjectDrag();
    const link = useLink(errands);
    const client = useClient({ errand });
    const first = useQuery(() => client.errand.findFirst({ where: { title: "Order the cake" } }));

    return (
        <ObjectNavigationContext
            value={{
                link: () => link({ route: errandRoute, parameters: {} }),
                open: refuse,
                enter: refuse,
                show: refuse,
            }}
        >
            <Loading fallback={null}>
                <Show when={first()}>
                    {(row) => (
                        <ObjectChip reference={errand.reference(row().scope, row().id)}>
                            <ObjectChipTrigger>
                                <ObjectChipIcon />
                                <ObjectChipTitle />
                            </ObjectChipTrigger>
                        </ObjectChip>
                    )}
                </Show>
            </Loading>
            <Outlet view={errands} />
        </ObjectNavigationContext>
    );
}

/** Render a board that takes objects by title as cards. */
function Cards(): JSX.Element {
    const shell = useShell();
    const [titles, setTitles] = createSignal<readonly string[]>([]);

    return (
        <div>
            <output>{titles().join(", ")}</output>
            <Board
                label="Cards"
                order="manual"
                dropTypes={[LINK_TYPE]}
                onReceive={({ items }) => {
                    // read the titles the drag brings
                    const source = { getData: (type: string) => DragItem.text(items, type) };
                    const { objects } = Transfer.read(source, (address) => shell?.object(address));
                    setTitles([...untrack(titles), ...objects.map(({ title }) => title)]);
                }}
            >
                <BoardColumnList>
                    <BoardColumn id="todo" label="To do">
                        <BoardColumnHeader>To do</BoardColumnHeader>
                        <BoardColumnContent />
                    </BoardColumn>
                </BoardColumnList>
            </Board>
        </div>
    );
}

/** Render an empty canvas that shows each object on a card. */
function Desk(): JSX.Element {
    const [shapes, setShapes] = createSignal<readonly CanvasShape[]>([]);
    let count = 0;

    return (
        <div style={{ display: "grid", height: "40rem" }}>
            <Canvas
                shapes={shapes()}
                name="Desk"
                newId={() => {
                    // number the shape
                    count += 1;

                    return `shape-${String(count)}`;
                }}
                onShapesChange={(change) => {
                    setShapes((all) => CanvasChange.apply(change, all));

                    return new Submission(Promise.resolve(), Promise.resolve());
                }}
            >
                <CanvasViewport>
                    <CanvasShapes>
                        {(shape) => {
                            const { form } = untrack(shape);

                            return form.kind === "embed" ? (
                                <ObjectEmbed reference={form.object} />
                            ) : null;
                        }}
                    </CanvasShapes>
                </CanvasViewport>
            </Canvas>
        </div>
    );
}
