import { none } from "@destack/access";
import * as style from "@destack/style";
import { Icon } from "../icon/index.ts";
import { argument, plural, t } from "@destack/locale";
import {
    creating,
    defineAction,
    defineObject,
    field,
    nested,
    orderable,
    Layout,
} from "@destack/object";
import { defineScenario } from "@destack/scenario";
import { present, schema } from "@destack/schema";
import { ObjectReference, Scope } from "@destack/sync";
import { color, radius, stroke } from "@destack/theme/tokens.stylex";
import { createSignal, type JSX, omit, onCleanup, useActions, useLocale } from "@destack/view";
import { viewInteraction } from "@destack/view/scenario";
import { ActionBarClear, ActionBarCount } from "../action/index.ts";
import { Button } from "../button/index.ts";
import { ObjectNavigationContext, type ObjectNavigation } from "../object-chip/index.ts";
import { ObjectGroupIcon } from "../object-group/index.ts";
import { ObjectListItemContent, ObjectListItemEnd, ObjectListItemLabel } from "./end.tsx";
import {
    ObjectList,
    ObjectListActionBar,
    ObjectListState,
    ObjectListGroupCheck,
    ObjectListGroupCount,
    ObjectListGroupCreate,
    ObjectListGroupFold,
    ObjectListGroupHeader,
    ObjectListItem,
    ObjectListItemCheck,
    ObjectListItemFold,
    ObjectListItemIcon,
    ObjectListItemMeta,
    ObjectListItemTitle,
    ObjectListRows,
    ObjectListGroupTitle,
    ObjectListViewport,
} from "./object-list.tsx";

/** The styles of a note's row. */
const styles = style.create({
    frame: {
        display: "flex",
        flexDirection: "column",
        width: "100%",
        maxWidth: "36rem",
        height: "24rem",
        marginInline: "auto",
        borderWidth: stroke.border,
        borderStyle: "solid",
        borderColor: color.border,
        borderRadius: radius[4],
        overflow: "hidden",
    },
    tall: { height: "44rem" },
    ends: { display: "flex", height: "7rem" },
    width: (width: string) => ({ width }),
});

/** The scope the notes live in. */
const SCOPE = "notebook-1";

/** A notebook with notes. */
const notebook = defineObject({
    name: "notebook",
    plural: "notebooks",
    title: t`${plural(argument("count"), { one: "notebook", other: "notebooks" })}`,
    scope: Scope.universe.id,
    fields: {},
    container: "scope",
});

/** A note, which moves from an idea to a draft to done, and nests under another note. */
const note = defineObject({
    name: "note",
    plural: "notes",
    title: t`${plural(argument("count"), { one: "note", other: "notes" })}`,
    scope: notebook,
    fields: {
        /** What the note says. */
        title: field.string(schema.string()).labeled(t.context("label")`title`),
        /** How far the note is. */
        stage: field
            .state({
                initial: "idea",
                final: ["done"],
                states: {
                    idea: {
                        title: t.context("option")`Idea`,
                        icon: "circle-dashed",
                        color: "gray",
                    },
                    draft: {
                        title: t.context("option")`Draft`,
                        icon: "contrast",
                        color: "yellow",
                    },
                    done: {
                        title: t.context("option")`Done`,
                        icon: "circle-check",
                        color: "green",
                    },
                },
                transitions: {
                    write: { from: ["idea"], to: "draft", permission: "write" },
                    finish: { from: ["idea", "draft"], to: "done", permission: "write" },
                },
            })
            .labeled(t.context("label")`stage`),
    },
    traits: [
        orderable({ within: [] }),
        nested({ in: "self", optional: true, delete: "trash", add: "write", move: "write" }),
    ],
});

/** A note as the list reads it. */
type Note = {
    /** The note's identifier. */
    readonly id: string;
    /** The notebook's scope. */
    readonly scope: string;
    /** What the note says. */
    readonly title: string;
    /** How far the note is. */
    readonly stage: "idea" | "draft" | "done";
    /** The note it nests under, none at the top. */
    readonly parent: ReturnType<typeof note.reference> | null;
};

/** The stages in the order the list shows them. */
const STAGES = ["idea", "draft", "done"] as const;

/** A launch's notes: two ideas, a draft with a note under it, and one done. */
const NOTES: readonly Note[] = [
    { id: "pricing", scope: SCOPE, title: "Pricing page", stage: "idea", parent: null },
    { id: "faq", scope: SCOPE, title: "Answers for the FAQ", stage: "idea", parent: null },
    { id: "post", scope: SCOPE, title: "Launch post", stage: "draft", parent: null },
    {
        id: "quotes",
        scope: SCOPE,
        title: "Customer quotes",
        stage: "draft",
        parent: note.reference(SCOPE, "post"),
    },
    { id: "brief", scope: SCOPE, title: "Press brief", stage: "done", parent: null },
];

/** The kinds of launch note the long list cycles through. */
const KINDS = [
    "Launch post",
    "Pricing page",
    "Answers for the FAQ",
    "Customer quote",
    "Press brief",
    "Changelog entry",
    "Release email",
    "Demo video",
] as const;

/** The notes of a long launch: every tenth nests under the note before it. */
const MANY: readonly Note[] = Array.from({ length: 10_000 }, (_, index) => ({
    id: `note-${String(index)}`,
    scope: SCOPE,
    title: `${KINDS[index % KINDS.length] ?? KINDS[0]} ${String(index + 1)}`,
    stage: STAGES[index % STAGES.length] ?? "idea",
    parent: index % 10 === 9 ? note.reference(SCOPE, `note-${String(index - 1)}`) : null,
}));

/** The notes by stage, as a list. */
const VIEW = Layout.of({
    name: "stages",
    title: t.context("title")`Notes by stage`,
    groupBy: ["stage"],
    hasEmptyGroups: true,
    children: "tree",
    display: { kind: "list" },
});

/** The layout of one note's row, under its stage. */
const ENDS_VIEW = Layout.of({
    name: "all",
    title: t.context("title")`Notes`,
    groupBy: ["stage"],
    display: { kind: "list" },
});

/** Create a note, taking the values of the group it starts in. */
const createNote = defineAction({
    name: "note.create",
    title: t.context("action")`New note`,
    icon: "circle",
});

/** Render notes in a stand-in for a frame, which shows the title of the note last opened. */
function OpenedNotes(properties: { readonly notes: readonly Note[] }): JSX.Element {
    // open a note by showing its title
    const [opened, setOpened] = createSignal("");
    const open = (reference: ObjectReference) => {
        const found = present(
            properties.notes.find((each) => each.id === reference.id),
            `the note '${reference.id}'`,
        );
        setOpened(found.title);
    };
    const navigation: ObjectNavigation = {
        link: () => undefined,
        open,
        enter: open,
        show: () => {},
    };

    return (
        <ObjectNavigationContext value={navigation}>
            <Notes notes={properties.notes} />
            <output>{opened()}</output>
        </ObjectNavigationContext>
    );
}

/** Render a launch's notes by stage, which the person folds, opens and adds to. */
function Notes(properties: { readonly notes: readonly Note[] }): JSX.Element {
    // keep the notes and the layout
    const [notes, setNotes] = createSignal<readonly Note[]>(properties.notes);
    const [layout, setView] = createSignal(VIEW);
    const actions = useActions();
    const groups = () => note.groups(layout(), notes(), [STAGES], {});

    // add an untitled note in the stage of the group it starts in
    onCleanup(
        actions.handle(createNote, {
            run: ({ element }) => {
                // read the stage the group gives
                const given = creating(note).read(actions.places(element));
                const stage = schema.enum(STAGES).parse(given["stage"]);
                const id = `note-${String(notes().length + 1)}`;
                setNotes((all) => [
                    ...all,
                    { id, scope: SCOPE, title: "Untitled", stage, parent: null },
                ]);
            },
        }),
    );

    // move notes into a group's stage
    onCleanup(
        actions.handle(note.action("move"), {
            run: ({ values }) => {
                // place the notes after the one given
                const stage = schema.enum(STAGES).parse(values["stage"]);
                const parent =
                    values["parent"] === undefined
                        ? undefined
                        : ObjectReference.nullable().parse(values["parent"]);
                const ids = new Set(
                    schema
                        .array(ObjectReference)
                        .parse(values["id"])
                        .map(({ id }) => id),
                );
                const after = schema.string().nullable().parse(values["after"]);
                const moved = notes().flatMap((each) =>
                    ids.has(each.id)
                        ? [{ ...each, stage, ...(parent === undefined ? {} : { parent }) }]
                        : [],
                );
                const others = notes().filter((each) => !ids.has(each.id));
                const index =
                    after === null ? 0 : others.findIndex((each) => each.id === after) + 1;
                setNotes([...others.slice(0, index), ...moved, ...others.slice(index)]);
            },
        }),
    );

    // list the notes by the layout
    const list = new ObjectListState({
        object: note,
        layout,
        groups,
        onLayoutChange: setView,
    });

    return (
        <div {...style.attrs(styles.frame)}>
            <ObjectList state={list}>
                <ObjectListViewport>
                    <ObjectListRows
                        state={list}
                        heading={(section) => (
                            <ObjectListGroupHeader state={list} {...section}>
                                <ObjectListGroupCheck />
                                <ObjectListGroupFold />
                                <ObjectGroupIcon
                                    object={note}
                                    layout={layout()}
                                    group={section.group}
                                />
                                <ObjectListGroupTitle />
                                <ObjectListGroupCount />
                                <ObjectListGroupCreate action={createNote} />
                            </ObjectListGroupHeader>
                        )}
                    >
                        {(cell) => (
                            <ObjectListItem {...omit(cell, "item", "depth", "onPick")}>
                                <ObjectListItemCheck />
                                <ObjectListItemFold />
                                <ObjectListItemIcon>
                                    <Icon icon="file" />
                                </ObjectListItemIcon>
                                <ObjectListItemTitle>{cell.item.title}</ObjectListItemTitle>
                            </ObjectListItem>
                        )}
                    </ObjectListRows>
                </ObjectListViewport>
                <ObjectListActionBar state={list}>
                    <ActionBarCount />
                    <ActionBarClear />
                </ObjectListActionBar>
            </ObjectList>
            <Button
                variant="ghost"
                size="sm"
                onClick={() =>
                    setNotes((all) =>
                        all.map((each) =>
                            each.id === "post" || each.id === "note-0"
                                ? { ...each, title: "Launch post, final" }
                                : each,
                        ),
                    )
                }
            >
                Rename the launch post
            </Button>
        </div>
    );
}

/** Render a note's row in a list of a width, with a tag, a place, a day and a mark at its end. */
function NoteEnds(properties: { readonly width: string }): JSX.Element {
    // list the one note
    const list = new ObjectListState({
        object: note,
        layout: () => ENDS_VIEW,
        groups: () => note.groups(ENDS_VIEW, NOTES.slice(0, 1), [STAGES], {}),
        onLayoutChange: () => {},
    });

    return (
        <div {...style.attrs(styles.ends, styles.width(properties.width))}>
            <ObjectList state={list}>
                <ObjectListViewport>
                    <ObjectListRows
                        state={list}
                        heading={(section) => (
                            <ObjectListGroupHeader state={list} {...section}>
                                <ObjectListGroupTitle />
                            </ObjectListGroupHeader>
                        )}
                    >
                        {(cell) => (
                            <ObjectListItem {...omit(cell, "item", "depth", "onPick")}>
                                <ObjectListItemCheck />
                                <ObjectListItemMeta>NOTE-128</ObjectListItemMeta>
                                <ObjectListItemContent>
                                    <ObjectListItemTitle>
                                        {`${cell.item.title} with a plan for every team`}
                                    </ObjectListItemTitle>
                                    <ObjectListItemEnd data-value="day">
                                        <span data-label="day">Jan 14</span>
                                    </ObjectListItemEnd>
                                    <ObjectListItemEnd data-value="tag">
                                        <Icon icon="tag" />
                                        <ObjectListItemLabel data-label="tag">
                                            Urgent
                                        </ObjectListItemLabel>
                                    </ObjectListItemEnd>
                                    <ObjectListItemEnd data-value="place">
                                        <Icon icon="box" />
                                        <ObjectListItemLabel data-label="place">
                                            Launch
                                        </ObjectListItemLabel>
                                    </ObjectListItemEnd>
                                </ObjectListItemContent>
                                <Icon icon="user" />
                            </ObjectListItem>
                        )}
                    </ObjectListRows>
                </ObjectListViewport>
            </ObjectList>
        </div>
    );
}

/** One note in lists from wide to narrow. */
export const objectListWidths = defineScenario({
    of: ObjectList,
    name: "widths",
    layout: "padded",
    render: () => (
        <>
            <NoteEnds width="56rem" />
            <NoteEnds width="36rem" />
            <NoteEnds width="30rem" />
            <NoteEnds width="24rem" />
        </>
    ),
});

/** A launch's notes by stage, with the quotes nested under the post. */
export const objectListNotes = defineScenario({
    of: ObjectList,
    name: "notes",
    layout: "padded",
    render: () => <OpenedNotes notes={NOTES} />,
});

/** A long launch's ten thousand notes by stage. */
export const objectListMany = defineScenario({
    of: ObjectList,
    name: "many",
    layout: "padded",
    render: () => <OpenedNotes notes={MANY} />,
});

/** The day the chores are drawn on. */
const TODAY = "2026-10-15";

/** A chore due on a day. */
const chore = defineObject(
    {
        name: "chore",
        plural: "chores",
        title: t`${plural(argument("count"), { one: "chore", other: "chores" })}`,
        scope: Scope.universe.id,
        fields: {
            /** What the chore is. */
            title: field.string().labeled(t.context("label")`title`),
            /** When the chore is due. */
            dueOn: field
                .date()
                .optional()
                .labeled(t.context("label")`due`),
        },
        access: { permissions: { write: none() } },
    },
    (method) => ({ update: method.update({ fields: ["title", "dueOn"] }) }),
);

/** The chores grouped by due date. */
const CHORES_VIEW = Layout.of({
    name: "due",
    title: t.context("title")`Chores`,
    groupBy: [{ field: "dueOn", by: "relative" }],
    orderBy: { dueOn: "asc" },
    display: { kind: "list" },
});

/** The chores in due order. */
const CHORES = [
    ["Pay the rent", "2026-08-31"],
    ["Order filters", "2026-10-03"],
    ["Call the plumber", "2026-10-10"],
    ["Water the plants", "2026-10-14"],
    ["Take out the bins", "2026-10-15"],
    ["Clean the oven", "2026-10-15"],
    ["Return the books", "2026-10-16"],
    ["Wash the car", "2026-10-19"],
    ["Service the boiler", "2026-10-28"],
    ["Paint the fence", "2027-04-12"],
    ["Sort the attic", null],
].map(([title, dueOn], index) => ({
    id: `chore-${String(index)}`,
    scope: Scope.universe.id,
    title: present(title, "the title of a chore"),
    dueOn: dueOn ?? null,
}));

/** Render the chores under the times they are due. */
function Chores(): JSX.Element {
    // split the chores by day
    const locale = useLocale();
    const list = new ObjectListState({
        object: chore,
        layout: () => CHORES_VIEW,
        groups: () => Layout.split(CHORES_VIEW, CHORES, TODAY, locale()),
        onLayoutChange: () => {},
    });

    return (
        <div {...style.attrs(styles.frame, styles.tall)}>
            <ObjectList state={list}>
                <ObjectListViewport>
                    <ObjectListRows
                        state={list}
                        heading={(section) => (
                            <ObjectListGroupHeader state={list} {...section}>
                                <ObjectListGroupTitle />
                                <ObjectListGroupCount />
                            </ObjectListGroupHeader>
                        )}
                    >
                        {(cell) => (
                            <ObjectListItem {...omit(cell, "item", "depth", "onPick")}>
                                <ObjectListItemTitle>{cell.item.title}</ObjectListItemTitle>
                                <ObjectListItemMeta>{cell.item.dueOn}</ObjectListItemMeta>
                            </ObjectListItem>
                        )}
                    </ObjectListRows>
                </ObjectListViewport>
            </ObjectList>
        </div>
    );
}

/** Chores grouped by due date. */
export const objectListPeriods = defineScenario({
    of: ObjectList,
    name: "periods",
    layout: "padded",
    render: Chores,
});

/** Fold the ideas, leaving their heading. */
export const objectListFold = defineScenario({
    of: ObjectList,
    interaction: viewInteraction,
    name: "fold",
    from: objectListNotes,
    parameters: {},
    when: [
        {
            click: { role: "button", name: "Idea" },
            then: [
                { count: { role: "gridcell", name: "Pricing page" }, is: 0 },
                { count: { role: "gridcell", name: "Launch post" }, is: 1 },
                { count: { role: "columnheader", name: "Idea" }, is: 1 },
            ],
        },
    ],
});

/** Fold the launch post over the quotes under it, then show them again. */
export const objectListFoldObject = defineScenario({
    of: ObjectList,
    interaction: viewInteraction,
    name: "foldObject",
    from: objectListNotes,
    parameters: {},
    when: [
        {
            click: { role: "button", name: "Launch post" },
            then: [
                { count: { role: "gridcell", name: "Customer quotes" }, is: 0 },
                { count: { role: "gridcell", name: "Launch post" }, is: 1 },
            ],
        },
        {
            click: { role: "button", name: "Launch post" },
            then: [{ count: { role: "gridcell", name: "Customer quotes" }, is: 1 }],
        },
    ],
});

/** Add a note to the drafts from their heading. */
export const objectListCreateInGroup = defineScenario({
    of: ObjectList,
    interaction: viewInteraction,
    name: "createInGroup",
    from: objectListNotes,
    parameters: {},
    when: [
        {
            click: { role: "button", name: "New note in Draft" },
            then: [{ count: { role: "gridcell", name: "Untitled" }, is: 1 }],
        },
    ],
});

/** Open a note by pressing it, select one with Command, and open it by Enter. */
export const objectListOpen = defineScenario({
    of: ObjectList,
    interaction: viewInteraction,
    name: "open",
    from: objectListNotes,
    parameters: {},
    when: [
        {
            click: { role: "gridcell", name: "Launch post" },
            then: [{ text: { css: "output" }, is: "Launch post" }],
        },
        { keyDown: "ControlOrMeta" },
        {
            click: { role: "gridcell", name: "Pricing page" },
            then: [
                { text: { css: "output" }, is: "Launch post" },
                { count: { text: "1 selected" }, is: 1 },
            ],
        },
        { keyUp: "ControlOrMeta" },
        {
            press: "Enter",
            then: [{ text: { css: "output" }, is: "Pricing page" }],
        },
    ],
});

/** Move into the list with j from anywhere on the page. */
export const objectListEnter = defineScenario({
    of: ObjectList,
    interaction: viewInteraction,
    name: "enter",
    from: objectListNotes,
    parameters: {},
    when: [{ press: "j", then: [{ focused: {}, is: "Pricing page" }] }],
});

/** Rename a note while the list shows it, its row following. */
export const objectListRename = defineScenario({
    of: ObjectList,
    interaction: viewInteraction,
    name: "rename",
    from: objectListNotes,
    parameters: {},
    when: [
        {
            click: { role: "button", name: "Rename the launch post" },
            then: [
                { count: { role: "gridcell", name: "Launch post, final" }, is: 1 },
                {
                    count: {
                        text: "Launch post, final",
                        within: { role: "gridcell", name: "Launch post, final" },
                    },
                    is: 1,
                },
            ],
        },
    ],
});

/** Nest a note under the one before it by the move keys, then take it out again. */
export const objectListNestByKeys = defineScenario({
    of: ObjectList,
    interaction: viewInteraction,
    name: "nestByKeys",
    from: objectListNotes,
    parameters: {},
    when: [
        { press: "j" },
        { press: "j", then: [{ focused: {}, is: "Answers for the FAQ" }] },
        {
            press: "ControlOrMeta+Shift+ArrowRight",
            then: [
                { count: { role: "button", name: "Pricing page" }, is: 1 },
                { focused: {}, is: "Answers for the FAQ" },
            ],
        },
        {
            press: "ControlOrMeta+Shift+ArrowLeft",
            then: [{ count: { role: "button", name: "Pricing page" }, is: 0 }],
        },
    ],
});

/** Move a note down past the end of its group, to the start of the next one. */
export const objectListMoveToGroupByKeys = defineScenario({
    of: ObjectList,
    interaction: viewInteraction,
    name: "moveToGroupByKeys",
    from: objectListNotes,
    parameters: {},
    when: [{ press: "j" }, { press: "j" }, { press: "ControlOrMeta+Shift+ArrowDown" }],
    then: [
        {
            names: { role: "gridcell" },
            is: [
                "Pricing page",
                "Answers for the FAQ",
                "Launch post",
                "Customer quotes",
                "Press brief",
            ],
        },
    ],
});
