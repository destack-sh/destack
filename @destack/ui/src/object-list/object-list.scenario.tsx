import * as style from "@destack/style";
import { argument, plural, t } from "@destack/locale";
import {
    creating,
    defineAction,
    defineObject,
    field,
    nested,
    type ObjectView,
} from "@destack/object";
import { defineScenario } from "@destack/scenario";
import { present, schema } from "@destack/schema";
import { ObjectReference, Scope } from "@destack/sync";
import { color, radius, space, stroke } from "@destack/theme/tokens.stylex";
import { createSignal, type JSX, omit, onCleanup, useActions } from "@destack/view";
import { viewInteraction } from "@destack/view/scenario";
import { ActionBarClear, ActionBarCount } from "../action/index.ts";
import { Button } from "../button/index.ts";
import { ObjectNavigationContext, type ObjectNavigation } from "../object-chip/index.ts";
import { ObjectGroupIcon } from "../object-group/index.ts";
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
    nested: (depth: number) => ({
        paddingInlineStart: `calc(${String(depth)} * ${space[6]})`,
    }),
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
    traits: [nested({ in: "self", optional: true, delete: "trash", add: "write", move: "write" })],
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
const VIEW: ObjectView = {
    name: "stages",
    title: t.context("title")`Notes by stage`,
    groupBy: ["stage"],
    hasEmptyGroups: true,
    layout: { kind: "list" },
};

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
    const navigation: ObjectNavigation = {
        link: () => undefined,
        open: (reference) => {
            const found = present(
                properties.notes.find((each) => each.id === reference.id),
                `the note '${reference.id}'`,
            );
            setOpened(found.title);
        },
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
    // keep the notes and the view
    const [notes, setNotes] = createSignal<readonly Note[]>(properties.notes);
    const [view, setView] = createSignal(VIEW);
    const actions = useActions();
    const groups = () => note.groups(view(), notes(), [STAGES], {});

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

    // move notes into a group's stage, after another note or first
    onCleanup(
        actions.handle(note.action("move"), {
            run: ({ values }) => {
                // take the group's stage, then place the notes after the one given
                const stage = schema.enum(STAGES).parse(values["stage"]);
                const ids = new Set(
                    schema
                        .array(ObjectReference)
                        .parse(values["target"])
                        .map(({ id }) => id),
                );
                const after = schema.string().nullable().parse(values["after"]);
                const moved = notes().flatMap((each) =>
                    ids.has(each.id) ? [{ ...each, stage }] : [],
                );
                const others = notes().filter((each) => !ids.has(each.id));
                const index =
                    after === null ? 0 : others.findIndex((each) => each.id === after) + 1;
                setNotes([...others.slice(0, index), ...moved, ...others.slice(index)]);
            },
        }),
    );

    // list the notes by the view
    const list = new ObjectListState({
        object: note,
        view,
        groups,
        onViewChange: setView,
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
                                    view={view()}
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
                                <ObjectListItemTitle xstyle={styles.nested(cell.depth)}>
                                    {cell.item.title}
                                </ObjectListItemTitle>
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

/** A launch's notes by stage, with the quotes nested under the post. */
export const objectListNotes = defineScenario({
    of: ObjectList,
    name: "notes",
    description: t`A launch's notes by stage, with the customer quotes nested under the launch post.`,
    layout: "padded",
    render: () => <OpenedNotes notes={NOTES} />,
});

/** A long launch's ten thousand notes by stage. */
export const objectListMany = defineScenario({
    of: ObjectList,
    name: "many",
    description: t`A long launch's ten thousand notes by stage, every tenth nested under the one before.`,
    layout: "padded",
    render: () => <OpenedNotes notes={MANY} />,
});

/** Fold the ideas, leaving their heading. */
export const objectListFold = defineScenario({
    of: ObjectList,
    interaction: viewInteraction,
    name: "fold",
    description: t`Fold the ideas, leaving their heading and the other stages' notes.`,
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

/** Add a note to the drafts from their heading. */
export const objectListCreateInGroup = defineScenario({
    of: ObjectList,
    interaction: viewInteraction,
    name: "createInGroup",
    description: t`Add a note to the drafts from their heading, where it starts as a draft.`,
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
    description: t`Open the launch post by pressing it, select another with Command, then open it by Enter.`,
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
    description: t`Move into the list with j from the page, landing on its first note.`,
    from: objectListNotes,
    parameters: {},
    when: [{ press: "j", then: [{ focused: {}, is: "Pricing page" }] }],
});

/** Rename a note while the list shows it, its row following. */
export const objectListRename = defineScenario({
    of: ObjectList,
    interaction: viewInteraction,
    name: "rename",
    description: t`Rename the launch post while the list shows it, and its row reads the new title.`,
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

/** Drag an idea onto the done heading, where it becomes done. */
export const objectListDragToGroup = defineScenario({
    of: ObjectList,
    interaction: viewInteraction,
    name: "dragToGroup",
    description: t`Drag the pricing page onto the Done heading, where it becomes done.`,
    from: objectListNotes,
    parameters: {},
    when: [
        { pointerMove: { text: "Pricing page" } },
        { pointerDown: {} },
        { pointerMove: { role: "columnheader", name: "Done" } },
        {
            pointerUp: {},
        },
    ],
});
