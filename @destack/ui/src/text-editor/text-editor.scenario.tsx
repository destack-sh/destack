import typescript from "@destack/code/grammar/typescript";
import * as style from "@destack/style";
import fileTextIcon from "@destack/icon/phosphor/file-text";
import { t } from "@destack/locale";
import {
    RICH_TEXT,
    type TextBlockNode,
    type TextMark,
    LocalTextBuffer,
    TextRope,
    TextSchema,
    TextType,
    TextValue,
    type TextSpan,
    type TextTransaction,
} from "@destack/object";
import { present } from "@destack/schema";
import type { Hue } from "@destack/style";
import { Mention } from "@destack/object/markdown";
import { Subject } from "@destack/sync";
import { defineScenario } from "@destack/scenario";
import { text } from "@destack/theme/text";
import { space, weight } from "@destack/theme/tokens.stylex";
import { createEffect, createSignal, For, handle, type JSX, untrack } from "@destack/view";
import { ActionMenu } from "../action/index.ts";
import { Icon } from "../icon/index.ts";
import { Item, ItemContent, ItemDescription, ItemMedia, ItemTitle } from "../item/index.ts";
import { type TextBlockProperties, type TextNodeProperties, TextVoid } from "../text/index.ts";
import { TextEditorBubble, TextEditorBubbleActions } from "./bubble.tsx";
import { TextEditorHandle } from "./handle.tsx";
import { TEXT_EDITOR_BLOCKS } from "./block.tsx";
import { TEXT_EDITOR_MARKS } from "./mark.tsx";
import { TextEditorMenu, TextEditorMenuBlocks, TextEditorMenuItem } from "./menu.tsx";
import { TextEditorGroup } from "./group.tsx";
import { commentText } from "./actions.ts";
import { useTextEditor } from "./control.ts";
import {
    TextEditorCursors,
    TextEditorHighlights,
    type TextEditorRange,
    TextEditorSuggestions,
} from "./range.tsx";
import { TextEditor, TextEditorContent } from "./text-editor.tsx";
import { viewInteraction } from "@destack/view/scenario";

/** The languages code blocks are written in. */
const GRAMMARS = { ts: typescript };

/** The sections of the long text: about a thousand lines of every kind. */
const LARGE_SECTIONS = 200;

/** The package of the plan's objects. */
const PACKAGE = "package-01a1075a-34ee-7343-832f-9faf3e1c456c";

/** The plan's brief, an embedded page. */
const BRIEF = { packageId: PACKAGE, type: "page", scope: "launch", id: "brief" };

/** The mentioned people, by identifier. */
const PEOPLE: readonly { readonly id: string; readonly name: string }[] = [
    { id: "ada", name: "Ada Lovelace" },
    { id: "grace", name: "Grace Hopper" },
    { id: "linus", name: "Linus Pauling" },
];

/** The styles of the scenarios' pages. */
const styles = style.create({
    // leave a gutter for the handle, and limit the line width
    page: {
        maxWidth: `calc(180 * ${space[1]})`,
        paddingInlineStart: `calc(14 * ${space[1]})`,
    },
    // set the title large and bold over the page's body
    title: {
        fontWeight: weight.bold,
        marginBlockEnd: space[4],
    },
});

/** The lines of a launch plan: a heading, a paragraph, a page, a nested list, todos and a quote. */
const PLAN: readonly (readonly TextSpan[])[] = [
    line("heading", { level: 1, isToggle: false }, 0, [{ text: "Launch plan" }]),
    line("paragraph", null, 0, [
        { text: "Ship the " },
        { text: "beta", marks: { bold: true } },
        { text: " to the first ten teams." },
    ]),
    line("embed", { object: BRIEF, view: null }, 0, []),
    line("list", { style: "bullet" }, 0, [{ text: "Invite the teams" }]),
    line("list", { style: "bullet" }, 1, [{ text: "Write the email" }]),
    line("todo", { isChecked: true }, 0, [{ text: "Pick a date" }]),
    line("todo", { isChecked: false }, 0, [{ text: "Book the venue" }]),
    line("quote", null, 0, [{ text: "Small and early beats big and late." }]),
];

/** The lines of a launch document: one block of each kind, with marks and inline nodes. */
const DOCUMENT: readonly (readonly TextSpan[])[] = [
    line("heading", { level: 1, isToggle: false }, 0, [{ text: "Launch plan" }]),
    line("contents", null, 0, []),
    line("paragraph", null, 0, [
        { text: "Ship the " },
        { text: "beta", marks: { bold: true } },
        { text: " to the " },
        { text: "first ten teams", marks: { background: "yellow" } },
        { text: " by " },
        { node: { type: "date", value: "2027-03-01" } },
        { text: ", with " },
        { node: Mention.node(personOf("ada")) },
        { text: " leading and " },
        { text: "red flags", marks: { color: "red", italic: true } },
        { text: " in " },
        { text: "the brief", marks: { link: { href: "https://destack.sh/brief" } } },
        { text: "." },
    ]),
    line("callout", { icon: "💡", color: "blue" }, 0, [
        { text: "Teams get a week of support before the launch." },
    ]),
    line("embed", { object: BRIEF, view: null }, 0, []),
    line("heading", { level: 2, isToggle: false }, 0, [{ text: "Steps" }]),
    line("list", { style: "bullet" }, 0, [{ text: "Invite the teams" }]),
    line("list", { style: "bullet" }, 1, [{ text: "Write the email" }]),
    line("list", { style: "number", start: 1 }, 0, [{ text: "Draft the agenda" }]),
    line("list", { style: "number", start: 1 }, 0, [{ text: "Send the invites" }]),
    line("todo", { isChecked: true }, 0, [{ text: "Pick a date" }]),
    line("todo", { isChecked: false }, 0, [{ text: "Book the venue" }]),
    line("toggle", null, 0, [{ text: "Open questions" }]),
    line("paragraph", null, 1, [{ text: "Who hosts the second session?" }]),
    line("quote", null, 0, [{ text: "Small and early beats big and late." }]),
    line("heading", { level: 2, isToggle: false }, 0, [{ text: "Budget" }]),
    line(
        "table",
        {
            columns: [
                { id: "item", width: 200, align: "start", background: null },
                { id: "cost", width: null, align: "end", background: null },
                { id: "owner", width: null, align: "start", background: "gray" },
            ],
            hasHeaderRow: true,
            hasHeaderColumn: false,
        },
        0,
        [],
    ),
    line("tableRow", { background: null }, 1, []),
    cell("item", "Item"),
    cell("cost", "Cost"),
    cell("owner", "Owner"),
    line("tableRow", { background: null }, 1, []),
    cell("item", "Venue"),
    cell("cost", "4,000"),
    cell("owner", "Grace", "green"),
    line("tableRow", { background: "red" }, 1, []),
    cell("item", "Food"),
    cell("cost", "1,200"),
    cell("owner", "Linus"),
    line("columns", null, 0, []),
    line("column", null, 1, []),
    line("heading", { level: 3, isToggle: false }, 2, [{ text: "Before" }]),
    line("paragraph", null, 2, [{ text: "Send the invites and the agenda." }]),
    line("column", null, 1, []),
    line("heading", { level: 3, isToggle: false }, 2, [{ text: "After" }]),
    line("paragraph", null, 2, [{ text: "Collect feedback within a day." }]),
    line("divider", null, 0, []),
    line("codeBlock", { language: "ts" }, 0, [
        { text: "const launch = await plan.ship({ teams: 10 });\nconsole.log(launch.date);" },
    ]),
    line("mathBlock", null, 0, [{ text: "\\sum_{i=1}^{n} t_i \\le \\frac{B}{2}" }]),
    line("codeBlock", { language: "mermaid" }, 0, [
        { text: "flowchart LR\n    Invite --> Agenda --> Launch" },
    ]),
];

/** Build a line: its block node, then its text. */
function line(
    type: string,
    value: TextBlockNode["value"],
    depth: number,
    spans: readonly TextSpan[],
): readonly TextSpan[] {
    return [{ node: { type, value, depth } }, ...spans];
}

/** Build a cell of the plan's table. */
function cell(column: string, words: string, background: Hue | null = null): readonly TextSpan[] {
    return line("tableCell", { column, background }, 2, [{ text: words }]);
}

/** Write lines into an empty text in one transaction, marks last. */
function seed(field: LocalTextBuffer, lines: readonly (readonly TextSpan[])[]): LocalTextBuffer {
    void field.edit((transaction) => {
        // write each node and text at the end, and note the marks
        const marks: Parameters<TextTransaction["mark"]>[] = [];
        for (const span of lines.flat()) {
            const at = transaction.rope.length;
            if ("text" in span) {
                transaction.change({ from: at, to: at, insert: span.text });
                for (const [name, mark] of Object.entries(span.marks ?? {})) {
                    marks.push([at, at + span.text.length, field.schema.markType(name), mark]);
                }
            } else {
                transaction.change({ from: at, to: at, insert: span.node });
            }
        }

        // add the marks last, so no mark grows over later text
        for (const mark of marks) {
            transaction.mark(...mark);
        }
    });

    return field;
}

/** Write a long text of repeated sections of every block kind. */
function large(sections: number): readonly (readonly TextSpan[])[] {
    return Array.from({ length: sections }, (_, index) => [
        line("heading", { level: 2, isToggle: false }, 0, [
            { text: `Section ${String(index + 1)}` },
        ]),
        ...DOCUMENT.slice(2, 15),
    ]).flat();
}

/** Make the subject of a person of the plan. */
function personOf(id: string): Subject {
    return Subject.parse({
        packageId: PACKAGE,
        type: "person",
        scope: "launch",
        id,
    });
}

/** Render a person mention as their name. */
function PlanMention(properties: TextNodeProperties): JSX.Element {
    const { id } = Subject.parse(properties.value);

    const person = present(
        PEOPLE.find((each) => each.id === id),
        `the person '${id}'`,
    );

    return <span data-mention="">@{person.name}</span>;
}

/** Offer the plan's people to mention. */
function PlanPeople(): JSX.Element {
    return (
        <For each={PEOPLE}>
            {(person) => (
                <TextEditorMenuItem
                    node={Mention.node(personOf(person.id))}
                    textValue={person.name}
                >
                    {person.name}
                </TextEditorMenuItem>
            )}
        </For>
    );
}

/** Render the embedded page through its view. */
function PlanPage(properties: TextBlockProperties): JSX.Element {
    return (
        <TextVoid block={properties.block}>
            <Item variant="outline" size="sm" data-object={properties.block.key}>
                <ItemMedia variant="icon">
                    <Icon icon={fileTextIcon} />
                </ItemMedia>
                <ItemContent>
                    <ItemTitle>Launch brief</ItemTitle>
                    <ItemDescription>Goals, audience and dates</ItemDescription>
                </ItemContent>
            </Item>
        </TextVoid>
    );
}

/** Edit a text with all kit blocks, menus, bubble and handle. */
function PlanEditor(properties: {
    /** The text to edit. */
    readonly text: LocalTextBuffer;
    /** Extra overlays, such as others' cursors. */
    readonly children?: JSX.Element;
}): JSX.Element {
    return (
        <TextEditor text={properties.text} kinds={TEXT_EDITOR_BLOCKS} marks={TEXT_EDITOR_MARKS}>
            <TextEditorContent
                aria-label="Plan"
                components={{ blocks: { embed: PlanPage }, nodes: { mention: PlanMention } }}
                grammars={GRAMMARS}
                xstyle={styles.page}
            />
            <TextEditorMenu trigger="/" aria-label="Blocks">
                <TextEditorMenuBlocks />
            </TextEditorMenu>
            <TextEditorMenu trigger="@" aria-label="People">
                <PlanPeople />
            </TextEditorMenu>
            <TextEditorBubble>
                <TextEditorBubbleActions />
            </TextEditorBubble>
            <TextEditorHandle />
            <ActionMenu />
            {properties.children}
        </TextEditor>
    );
}

/** A launch plan to edit: a heading, a paragraph, a page, a nested list, todos and a quote. */
export const textEditorPlan = defineScenario({
    of: TextEditor,
    name: "plan",
    description: t`A launch plan to edit: a heading, a paragraph, a page, a nested list, todos and a quote.`,
    layout: "padded",
    render: () => (
        <PlanEditor text={seed(new LocalTextBuffer(TextSchema.of(...RICH_TEXT)), PLAN)} />
    ),
});

/** A page with a title and a body; keys move the caret between them. */
export const textEditorPage = defineScenario({
    of: TextEditor,
    name: "page",
    description: t`A page to edit: its title and its body, the caret passing between them by keys.`,
    layout: "padded",
    render: () => {
        // write the title as one line with marks, mentions and dates
        const title = new LocalTextBuffer(
            TextSchema.of(
                TextType.bold,
                TextType.italic,
                TextType.code,
                TextType.mention,
                TextType.date,
            ),
        );
        void title.replace("Q3 launch");

        return (
            <TextEditorGroup>
                <TextEditor text={title} kinds={[]} marks={TEXT_EDITOR_MARKS}>
                    <TextEditorContent
                        aria-label="Title"
                        placeholder="Untitled"
                        xstyle={[text["3xl"], styles.page, styles.title]}
                    />
                    <TextEditorBubble>
                        <TextEditorBubbleActions />
                    </TextEditorBubble>
                </TextEditor>
                <PlanEditor text={seed(new LocalTextBuffer(TextSchema.of(...RICH_TEXT)), PLAN)} />
            </TextEditorGroup>
        );
    },
});

/** Show the plan's comments, and add one with the comment action. */
function PlanComments(properties: {
    /** The comment there at first. */
    readonly first: TextEditorRange;
}): JSX.Element {
    // add a comment on the selection's anchors, as an app would
    const control = useTextEditor();
    const [ranges, setRanges] = createSignal<readonly TextEditorRange[]>(
        [untrack(() => properties.first)],
        { ownedWrite: true },
    );
    const attach = handle(commentText, {
        run: () => {
            const { anchor, head } = control.edges();
            setRanges((before) => [
                ...before,
                {
                    key: `thread${String(before.length)}`,
                    anchor,
                    head,
                    color: "yellow",
                    title: "You",
                },
            ]);
        },
    });
    createEffect(control.content, (element) => {
        if (element !== undefined) {
            attach(element);
        }
    });

    return <TextEditorHighlights ranges={ranges()} />;
}

/** A plan that two others edit: one selects, one types, and a word has a comment. */
export const textEditorTogether = defineScenario({
    of: TextEditor,
    name: "together",
    description: t`A plan two others edit too, one selecting and one typing, with a comment on a word.`,
    layout: "padded",
    render: () => {
        // anchor each range to the characters around a phrase
        const body = seed(new LocalTextBuffer(TextSchema.of(...RICH_TEXT)), PLAN);
        const rope = body.read();
        const around = (phrase: string, isCaret = false) => {
            const from = rope.read().text().indexOf(phrase);
            const to = from + phrase.length;

            return { anchor: rope.anchor(isCaret ? to : from), head: rope.anchor(to) };
        };

        return (
            <PlanEditor text={body}>
                <PlanComments
                    first={{ key: "thread", ...around("beta"), color: "yellow", title: "Ada" }}
                />
                <TextEditorCursors
                    ranges={[
                        { key: "ada", ...around("first ten teams"), color: "purple", title: "Ada" },
                        { key: "ben", ...around("Invite", true), color: "green", title: "Ben" },
                    ]}
                />
            </PlanEditor>
        );
    },
});

/** A plan with Ada's suggestions to accept or reject: a changed word and a new sentence. */
export const textEditorSuggestions = defineScenario({
    of: TextEditor,
    name: "suggestions",
    description: t`A plan with Ada's suggestions to accept or reject: a changed word and a new sentence.`,
    layout: "padded",
    render: () => {
        // write Ada's version of the plan on her run
        const schema = TextSchema.of(...RICH_TEXT);
        const main = seed(new LocalTextBuffer(schema), PLAN);
        const version = new LocalTextBuffer(schema, "ada");
        void version.edit((transaction) => transaction.restore(main.read()));
        void version.edit((transaction) => {
            // change the teams' count
            const ten = version.read().read().text().indexOf("ten");
            transaction.change({ from: ten, to: ten + "ten".length, insert: "twenty" });
        });
        void version.edit((transaction) => {
            // add a sentence after them
            const end = version.read().read().text().indexOf("teams.") + "teams.".length;
            transaction.change({ from: end, to: end, insert: " Start with design partners." });
        });

        // show her changes as suggestions
        const shown = new LocalTextBuffer(schema, "review");
        const suggested = main.read().read().suggest(version.read().read());
        void shown.edit((transaction) => transaction.restore(new TextRope([suggested])));
        const resolve = (mark: TextMark, isAccepted: boolean) =>
            void shown.edit((transaction) => {
                // accept by dropping the mark, or reject by removing the added text
                const rope = shown.read();
                const from = rope.offset(mark.start);
                const to = rope.offset(mark.end);
                const isKept =
                    isAccepted === (TextValue.suggestion.parse(mark.value).kind === "insert");
                if (isKept) {
                    transaction.mark(from, to, TextType.suggestion, null);
                } else {
                    transaction.change({ from, to, insert: "" });
                }
            });

        return (
            <PlanEditor text={shown}>
                <TextEditorSuggestions
                    onAccept={(mark) => resolve(mark, true)}
                    onReject={(mark) => resolve(mark, false)}
                />
            </PlanEditor>
        );
    },
});

/** A launch document with each block kind, colors, dates and mentions. */
export const textEditorDocument = defineScenario({
    of: TextEditor,
    name: "document",
    description: t`A launch document to edit: one of each kind of block, with colors, dates and mentions.`,
    layout: "padded",
    render: () => (
        <PlanEditor text={seed(new LocalTextBuffer(TextSchema.of(...RICH_TEXT)), DOCUMENT)} />
    ),
});

/** A long text to edit: two hundred sections of every kind of block. */
export const textEditorLarge = defineScenario({
    of: TextEditor,
    name: "large",
    description: t`A long text to edit: two hundred sections of every kind of block.`,
    layout: "padded",
    render: () => (
        <PlanEditor
            text={seed(new LocalTextBuffer(TextSchema.of(...RICH_TEXT)), large(LARGE_SECTIONS))}
        />
    ),
});

/** An empty text with a placeholder. */
export const textEditorEmpty = defineScenario({
    of: TextEditor,
    name: "empty",
    description: t`An empty text, asking what to write.`,
    layout: "padded",
    render: () => (
        <TextEditor
            text={new LocalTextBuffer(TextSchema.of(...RICH_TEXT))}
            kinds={TEXT_EDITOR_BLOCKS}
            marks={TEXT_EDITOR_MARKS}
        >
            <TextEditorContent
                aria-label="Notes"
                placeholder="Write, or type / for blocks…"
                xstyle={styles.page}
            />
            <TextEditorMenu trigger="/" aria-label="Blocks">
                <TextEditorMenuBlocks />
            </TextEditorMenu>
            <TextEditorBubble>
                <TextEditorBubbleActions />
            </TextEditorBubble>
            <TextEditorHandle />
            <ActionMenu />
        </TextEditor>
    ),
});

/** A page's title. */
const title = { role: "textbox", name: "Title" };

/** The empty text. */
const notes = { role: "textbox", name: "Notes" };

/** Continue the todos with Enter, then leave them with Enter on an empty one. */
export const textEditorContinueTodos = defineScenario({
    of: TextEditor,
    interaction: viewInteraction,
    name: "continueTodos",
    description: t`Continue the todos with Enter, then leave them with Enter on an empty one.`,
    from: textEditorPlan,
    parameters: {},
    when: [
        { click: { text: "Book the venue" } },
        { press: "End" },
        { press: "Enter" },
        ..."Cater".split("").map((key) => ({ press: key })),
        {
            press: "Enter",
        },
        {
            press: "Enter",
        },
    ],
});

/** Write a heading and a bold word into an empty text with Markdown shortcuts. */
export const textEditorWriteByShortcuts = defineScenario({
    of: TextEditor,
    interaction: viewInteraction,
    name: "writeByShortcuts",
    description: t`Write a heading and a bold word into an empty text, by its shortcuts.`,
    from: textEditorEmpty,
    parameters: {},
    when: [
        { click: notes },
        ..."# Notes".split("").map((key) => ({ press: key })),
        { press: "Enter" },
        ..."Go now".split("").map((key) => ({ press: key })),
        { press: "Shift+ArrowLeft" },
        { press: "Shift+ArrowLeft" },
        { press: "Shift+ArrowLeft" },
        { press: "ControlOrMeta+b" },
        { press: "Backspace" },
    ],
});

/** Turn the quote into a paragraph with Backspace at its start, then join it to the todo before. */
export const textEditorJoinLines = defineScenario({
    of: TextEditor,
    interaction: viewInteraction,
    name: "joinLines",
    description: t`Turn the quote into a paragraph with Backspace at its start, then join it to the todo before.`,
    from: textEditorPlan,
    parameters: {},
    when: [
        {
            click: { text: "Small and early beats big and late." },
        },
        { press: "Home" },
        { press: "Backspace" },
        {
            press: "Backspace",
        },
    ],
});

/** Turn a line into a heading from the slash menu by a keyword. */
export const textEditorTurnFromMenu = defineScenario({
    of: TextEditor,
    interaction: viewInteraction,
    name: "turnFromMenu",
    description: t`Turn a line into a heading from the slash menu, searching it by its keyword.`,
    from: textEditorEmpty,
    parameters: {},
    when: [
        { click: notes },
        { press: "/" },
        { press: "h" },
        { press: "2" },
        { press: "Enter" },
        ..."Goals".split("").map((key) => ({ press: key })),
        { press: "Escape" },
    ],
});

/** Italicize and link selected words from the bubble over them. */
export const textEditorFormatFromBubble = defineScenario({
    of: TextEditor,
    interaction: viewInteraction,
    name: "formatFromBubble",
    description: t`Italicize and link selected words from the bubble over them.`,
    from: textEditorEmpty,
    parameters: {},
    when: [
        { click: notes },
        ..."Read the plan".split("").map((key) => ({ press: key })),
        ...[0, 1, 2, 3].map(() => ({ press: "Shift+ArrowLeft" })),
        {
            click: { role: "button", name: "Italic" },
        },
        { press: "ControlOrMeta+k" },
        ..."https://destack.sh".split("").map((key) => ({ press: key })),
        { press: "Enter" },
    ],
});

/** Turn a line into a quote from the bubble's block select, then open its colors. */
export const textEditorTurnFromBubble = defineScenario({
    of: TextEditor,
    interaction: viewInteraction,
    name: "turnFromBubble",
    description: t`Turn a line into a quote from the bubble's block select, then open its colors.`,
    from: textEditorEmpty,
    parameters: {},
    when: [
        { click: notes },
        ..."Ship it".split("").map((key) => ({ press: key })),
        ..."Ship it".split("").map(() => ({ press: "Shift+ArrowLeft" })),
        {
            click: { role: "button", name: "Turn into: Text" },
        },
        ..."quo".split("").map((key) => ({ press: key })),
        {
            click: { role: "menuitemradio", name: "Quote" },
        },
        {
            click: { role: "button", name: "Color" },
        },
    ],
});

/** Duplicate a todo and turn another into a heading from the handle beside them. */
export const textEditorActFromHandle = defineScenario({
    of: TextEditor,
    interaction: viewInteraction,
    name: "actFromHandle",
    description: t`Duplicate a todo and turn another into a heading from the handle beside them.`,
    from: textEditorPlan,
    parameters: {},
    when: [
        { pointerMove: { text: "Book the venue" } },
        { click: { role: "button", name: "Open block menu" } },
        {
            click: { role: "menuitem", name: "Duplicate" },
            then: [{ count: { text: "Book the venue" }, is: 2 }],
        },
        { pointerMove: { text: "Pick a date" } },
        { click: { role: "button", name: "Open block menu" } },
        { click: { role: "menuitem", name: "Turn into" } },
        {
            click: { role: "menuitem", name: "Heading 2" },
            then: [{ count: { role: "heading", name: "Pick a date" }, is: 1 }],
        },
    ],
});

/** Sweep lines into a block selection from the margin, then select a table row from its grip. */
export const textEditorSelectFromMargin = defineScenario({
    of: TextEditor,
    interaction: viewInteraction,
    name: "selectFromMargin",
    description: t`Sweep lines into a block selection from the margin, then select a table row from its grip.`,
    from: textEditorDocument,
    parameters: {},
    when: [
        { pointerMove: { role: "heading", name: "Steps" }, position: { x: -40, y: 4 } },
        { pointerDown: {} },
        { pointerMove: { text: "Write the email" }, position: { x: -40, y: 4 } },
        {
            pointerUp: {},
        },
        { wheel: { deltaY: 400 } },
        { pointerMove: { text: "4,000" } },
        {
            click: { role: "button", name: "Open row menu" },
        },
    ],
});

/** Drag a todo by its handle above the todo before it, and drop it there. */
export const textEditorDragLine = defineScenario({
    of: TextEditor,
    interaction: viewInteraction,
    name: "dragLine",
    description: t`Drag a todo by its handle above the todo before it, and drop it there.`,
    from: textEditorPlan,
    parameters: {},
    when: [
        { pointerMove: { text: "Book the venue" } },
        { pointerMove: { role: "button", name: "Open block menu" } },
        { pointerDown: {} },
        { pointerMove: { text: "Pick a date" }, position: { x: 10, y: 2 } },
        {
            pointerMove: { text: "Pick a date" },
            position: { x: 12, y: 3 },
        },
        {
            pointerUp: {},
        },
    ],
});

/** Mention a person by typing an at sign and the start of their name. */
export const textEditorMention = defineScenario({
    of: TextEditor,
    interaction: viewInteraction,
    name: "mention",
    description: t`Mention a person by typing an at sign and the start of their name.`,
    from: textEditorPlan,
    parameters: {},
    when: [
        { click: { text: "Book the venue" } },
        { press: "End" },
        ..." with @gr".split("").map((key) => ({ press: key })),
        {
            press: "a",
        },
        {
            press: "Enter",
        },
        ..."soo".split("").map((key) => ({ press: key })),
        {
            press: "n",
        },
    ],
});

/** Show each empty line's placeholder: the text's, then a heading's title. */
export const textEditorPlaceholders = defineScenario({
    of: TextEditor,
    interaction: viewInteraction,
    name: "placeholders",
    description: t`Show what each empty line asks for: the text's placeholder, then a heading's name.`,
    from: textEditorEmpty,
    parameters: {},
    when: [
        {
            click: { role: "textbox", name: "Notes" },
        },
        { press: "#" },
        {
            press: " ",
        },
        ..."Notes".split("").map((key) => ({ press: key })),
        {
            press: "Enter",
        },
    ],
});

/** Select lines as blocks with Escape and Shift, move them, then remove them. */
export const textEditorSelectBlocks = defineScenario({
    of: TextEditor,
    interaction: viewInteraction,
    name: "selectBlocks",
    description: t`Select lines as blocks with Escape and Shift, move them, then remove them.`,
    from: textEditorPlan,
    parameters: {},
    when: [
        { click: { text: "Pick a date" } },
        {
            press: "Escape",
        },
        {
            press: "Shift+ArrowDown",
        },
        {
            press: "a",
        },
        {
            press: "ControlOrMeta+Shift+ArrowUp",
        },
        {
            press: "Backspace",
        },
    ],
});

/** Read a document with every block kind, then select table cells. */
export const textEditorReadDocument = defineScenario({
    of: TextEditor,
    interaction: viewInteraction,
    name: "readDocument",
    description: t`Read a document of every kind of block from top to bottom, then select its table's cells.`,
    from: textEditorDocument,
    parameters: {},
    when: [
        {
            pointerMove: { role: "heading", name: "Launch plan" },
        },
        { wheel: { deltaY: 700 } },
        { wheel: { deltaY: 700 } },
        { click: { text: "Venue" } },
        { press: "Shift+ArrowDown" },
        {
            press: "Shift+ArrowRight",
        },
    ],
});

/** Compose words with an input method, then write a heading and a list by their shortcuts. */
export const textEditorCompose = defineScenario({
    of: TextEditor,
    interaction: viewInteraction,
    name: "compose",
    description: t`Compose words with an input method, then write a heading and a list by their shortcuts.`,
    from: textEditorEmpty,
    parameters: {},
    when: [
        { click: notes },
        { compose: ["k", "か", "かん", "漢字"] },
        { compose: ["を"] },
        {
            press: "Enter",
        },
        { press: "#" },
        { press: " " },
        { compose: ["み", "見出", "見出し"] },
        {
            press: "Enter",
        },
        { press: "-" },
        { press: " " },
        {
            compose: ["こ", "項目"],
        },
    ],
});

/** Tap the text with a finger and write lines with a phone keyboard that composes each word. */
export const textEditorTapAndWrite = defineScenario({
    of: TextEditor,
    interaction: viewInteraction,
    name: "tapAndWrite",
    description: t`Tap the text with a finger and write lines with a phone keyboard that composes each word.`,
    from: textEditorEmpty,
    globals: { pointer: "touch", width: 390 },
    parameters: {},
    when: [
        { click: notes },
        { compose: ["Pack", "Packing"] },
        { compose: [" list"] },
        { press: "Enter" },
        { press: "-" },
        { press: " " },
        { compose: ["Ten", "Tent"] },
        { press: "Backspace" },
        {
            compose: ["t"],
        },
        {
            click: { text: "Packing list" },
        },
    ],
});

/** Correct a typed word with a keyboard that composes over it, as phone keyboards do. */
export const textEditorCorrect = defineScenario({
    of: TextEditor,
    interaction: viewInteraction,
    name: "correct",
    description: t`Correct a typed word with a keyboard that composes over it, as phone keyboards do.`,
    from: textEditorEmpty,
    parameters: {},
    when: [
        { click: notes },
        ..."Ship teh".split("").map((key) => ({ press: key })),
        {
            compose: ["the"],
            replace: 3,
        },
    ],
});

/** Open a formula's TeX by pressing it, edit the TeX, then fold it by leaving. */
export const textEditorEditMath = defineScenario({
    of: TextEditor,
    interaction: viewInteraction,
    name: "editMath",
    description: t`Open a formula's TeX by pressing it, edit the TeX, then fold it by leaving.`,
    from: textEditorDocument,
    parameters: {},
    when: [
        {
            pointerMove: { role: "heading", name: "Launch plan" },
        },
        { wheel: { deltaY: 700 } },
        { wheel: { deltaY: 700 } },
        {
            click: { css: "math" },
        },
        ..."+1".split("").map((key) => ({ press: key })),
        {
            click: { text: "Venue" },
        },
    ],
});

/** Type, break and erase lines in a short document, as a baseline for long texts. */
export const textEditorWriteDocument = defineScenario({
    of: TextEditor,
    interaction: viewInteraction,
    name: "writeDocument",
    description: t`Type, break and erase lines in a short document, as a baseline for long texts.`,
    from: textEditorDocument,
    parameters: {},
    when: [
        { click: { role: "heading", name: "Launch plan" } },
        { press: "End" },
        { press: "a", operation: "text.type", times: 50 },
        { press: "Enter", operation: "text.split", times: 20 },
        { press: "Backspace", operation: "text.erase", times: 20 },
    ],
});

/** Write at the end and the start of a long text as fast as in a short one. */
export const textEditorWriteLarge = defineScenario({
    of: TextEditor,
    interaction: viewInteraction,
    name: "writeLarge",
    description: t`Write at the end of a long text and at its start, as fast as in a short one.`,
    from: textEditorLarge,
    parameters: {},
    when: [
        { click: { text: "Section 1" } },
        { press: "End" },
        ..." begins".split("").map((key) => ({ press: key })),
        {
            press: "Enter",
        },
        { press: "ControlOrMeta+End" },
        ..."The end".split("").map((key) => ({ press: key })),
        { press: "a", operation: "text.type", times: 50 },
        { press: "Enter", operation: "text.split", times: 20 },
        { press: "Backspace", operation: "text.erase", times: 20 },
        { wheel: { deltaY: -400 } },
    ],
});

/** Move the caret between a page's title and body with Enter, Backspace and arrows. */
export const textEditorPassCaret = defineScenario({
    of: TextEditor,
    interaction: viewInteraction,
    name: "passCaret",
    description: t`Pass the caret between a page's title and body by Enter, Backspace and the arrows.`,
    from: textEditorPage,
    parameters: {},
    when: [
        { click: title },
        { press: "End" },
        ...Array.from({ length: 6 }, () => ({ press: "ArrowLeft" })),
        {
            press: "Enter",
        },
        {
            press: "Backspace",
        },
        { press: "ArrowDown" },
        { press: "X" },
        { press: "ArrowUp" },
        { press: "!" },
    ],
});

/** Show others' cursors and comments, with the caret's comment stronger, and add a comment. */
export const textEditorShowOthers = defineScenario({
    of: TextEditor,
    interaction: viewInteraction,
    name: "showOthers",
    description: t`Show others' cursors and comments, the comment under the caret stronger, and add a comment.`,
    from: textEditorTogether,
    parameters: {},
    when: [
        {
            click: { text: "beta" },
        },
        {
            press: "ArrowLeft",
        },
        { click: { text: "Book the venue" } },
        { press: "End" },
        ...Array.from({ length: 5 }, () => ({ press: "Shift+ArrowLeft" })),
        {
            press: "ControlOrMeta+Shift+m",
        },
    ],
});

/** Accept, then reject suggestions from the bar and with keys. */
export const textEditorReviewSuggestions = defineScenario({
    of: TextEditor,
    interaction: viewInteraction,
    name: "reviewSuggestions",
    description: t`Accept, then reject suggestions from the bar under the caret and by the keys.`,
    from: textEditorSuggestions,
    parameters: {},
    when: [
        {
            click: { text: "twenty" },
        },
        {
            click: { role: "button", name: "Accept suggestion" },
        },
        { click: { text: "ten" } },
        {
            press: "ControlOrMeta+Alt+Enter",
        },
        { click: { text: "Start with design partners." } },
        {
            click: { role: "button", name: "Reject suggestion" },
        },
    ],
});
