import { principal, through } from "@destack/access";
import { argument, plural, t } from "@destack/locale";
import { defineObject, field, Layout } from "@destack/object";
import { defineScenario } from "@destack/scenario";
import { viewInteraction } from "@destack/view/scenario";
import { schema } from "@destack/schema";
import { createSignal, type JSX, Show, useLocale } from "@destack/view";
import { defineView } from "@destack/view/declare";
import { Button } from "../button/index.ts";
import { Popover } from "../popover/index.ts";
import { Separator } from "../separator/index.ts";
import {
    ObjectLayoutOptions,
    ObjectLayoutOptionsContent,
    ObjectLayoutOptionsEmptyGroups,
    ObjectLayoutOptionsFields,
    ObjectLayoutOptionsFooter,
    ObjectLayoutOptionsGrouping,
    ObjectLayoutOptionsDisplay,
    ObjectLayoutOptionsChildren,
    ObjectLayoutOptionsCommand,
    ObjectLayoutOptionsNote,
    ObjectLayoutOptionsOrdering,
    ObjectLayoutOptionsGroup,
    ObjectLayoutOptionsTrigger,
} from "./object-layout-options.tsx";

/** A note, with how much it matters and when it is due. */
const note = defineObject(
    {
        name: "note",
        plural: "notes",
        title: t`${plural(argument("count"), { one: "note", other: "notes" })}`,
        scope: [principal.space],
        fields: {
            /** What the note says. */
            title: field.string(schema.string()).labeled(t.context("label")`title`),
            /** How much the note matters. */
            priority: field
                .integer({
                    1: { title: t.context("option")`High`, icon: "signal-high" },
                    2: { title: t.context("option")`Low`, icon: "signal-low" },
                })
                .labeled(t.context("label")`priority`),
            /** When the note is due. */
            dueOn: field
                .date()
                .optional()
                .labeled(t.context("label")`due`),
        },
        access: {
            permissions: { read: through("scope", "read"), write: through("scope", "write") },
        },
    },
    (method) => ({
        edit: method.update({ fields: ["title", "priority", "dueOn"] }),
    }),
);

/** The notes by priority, as a list, showing when each is due. */
const VIEW = Layout.of({
    name: "priorities",
    title: t.context("title")`Notes by priority`,
    groupBy: ["priority"],
    display: { kind: "list" },
    fields: ["dueOn"],
});

/** Render the open options of a layout of notes, as the person arranges it. */
function NoteOptions(): JSX.Element {
    // keep the layout as the person arranges it
    const [layout, setView] = createSignal(VIEW);
    const [isOpen, setOpen] = createSignal(true);
    const locale = useLocale();

    return (
        <ObjectLayoutOptions object={note} layout={layout()} onLayoutChange={setView}>
            <Popover open={isOpen()} onOpenChange={setOpen}>
                <ObjectLayoutOptionsTrigger />
                <ObjectLayoutOptionsContent>
                    <ObjectLayoutOptionsGroup>
                        <ObjectLayoutOptionsDisplay />
                    </ObjectLayoutOptionsGroup>
                    <Separator />
                    <ObjectLayoutOptionsGroup>
                        <ObjectLayoutOptionsGrouping />
                        <ObjectLayoutOptionsOrdering />
                    </ObjectLayoutOptionsGroup>
                    <Separator />
                    <ObjectLayoutOptionsGroup>
                        <ObjectLayoutOptionsEmptyGroups />
                        <ObjectLayoutOptionsChildren />
                    </ObjectLayoutOptionsGroup>
                    <Separator />
                    <ObjectLayoutOptionsGroup>
                        <ObjectLayoutOptionsFields fields={["priority", "dueOn"]} properties={{}} />
                    </ObjectLayoutOptionsGroup>
                    <Show when={layout() !== VIEW}>
                        <Separator />
                        <ObjectLayoutOptionsFooter>
                            <ObjectLayoutOptionsNote>
                                {locale().render(t`Changed by you`)}
                            </ObjectLayoutOptionsNote>
                            <Button variant="ghost" size="sm" onClick={() => setView(VIEW)}>
                                {locale().render(t.context("action")`Reset`)}
                            </Button>
                            <Button variant="outline" size="sm" onClick={() => setView(VIEW)}>
                                {locale().render(t.context("action")`Use for everyone`)}
                            </Button>
                        </ObjectLayoutOptionsFooter>
                    </Show>
                    <ObjectLayoutOptionsCommand />
                </ObjectLayoutOptionsContent>
            </Popover>
        </ObjectLayoutOptions>
    );
}

/** A page that opens the notes, for the options of their layout. */
const noteOptions = defineView({
    name: "noteOptions",
    title: t.context("title")`Notes`,
    objects: [note],
    component: async () => ({ default: NoteOptions }),
    routes: [],
});

/** A layout of notes the person arranged, its options open. */
export const objectLayoutOptionsNotes = defineScenario({
    of: noteOptions,
    interaction: viewInteraction,
    name: "notes",
    parameters: {},
    when: [],
});

/** Show the command listing the notes as shown while Option is held. */
export const objectLayoutOptionsCommand = defineScenario({
    of: noteOptions,
    interaction: viewInteraction,
    name: "command",
    from: objectLayoutOptionsNotes,
    parameters: {},
    when: [
        {
            click: { role: "radio", name: "List" },
            then: [{ count: { css: "[data-slot=command-line]" }, is: 0 }],
        },
        {
            keyDown: "Alt",
            then: [
                {
                    text: { css: "[data-slot=command-line] code" },
                    is: "destack notes --layout priorities",
                },
            ],
        },
        { keyUp: "Alt" },
    ],
    then: [{ count: { css: "[data-slot=command-line]" }, is: 0 }],
});

/** Clear the grouping, then show a board, which groups again. */
export const objectLayoutOptionsBoard = defineScenario({
    of: noteOptions,
    interaction: viewInteraction,
    name: "board",
    from: objectLayoutOptionsNotes,
    parameters: {},
    when: [
        { click: { role: "combobox", name: "Grouping" } },
        {
            click: {
                role: "option",
                name: "None",
                within: { role: "combobox", name: "Grouping" },
            },
            then: [
                { texts: { css: "[data-slot=select-value]" }, is: ["Full page", "None", "None"] },
            ],
        },
        {
            click: { role: "radio", name: "Board" },
            then: [
                { count: { css: "[role=radio][aria-checked=true]" }, is: 1 },
                { text: { css: "[role=radio][aria-checked=true]" }, is: "Board" },
                {
                    texts: { css: "[data-slot=select-value]" },
                    is: ["Full page", "Priority", "None"],
                },
            ],
        },
    ],
});

/** Show a line of two groupings, then each display that draws fewer. */
export const objectLayoutOptionsLine = defineScenario({
    of: noteOptions,
    interaction: viewInteraction,
    name: "line",
    from: objectLayoutOptionsNotes,
    parameters: {},
    when: ["List", "Board", "Table", "Calendar"].flatMap((name) => [
        { click: { role: "radio" as const, name: "Board" } },
        { click: { role: "radio" as const, name: "Chart" } },
        {
            click: {
                role: "radio" as const,
                name: "Line",
                within: { role: "radiogroup" as const, name: "Style" },
            },
        },
        {
            click: { role: "radio" as const, name },
            then: [
                { count: { css: "[role=radio][aria-checked=true]" }, is: 1 },
                { text: { css: "[role=radio][aria-checked=true]" }, is: name },
            ],
        },
    ]),
});

/** Order the notes by when they are due, then clear the order again. */
export const objectLayoutOptionsOrdering = defineScenario({
    of: noteOptions,
    interaction: viewInteraction,
    name: "ordering",
    from: objectLayoutOptionsNotes,
    parameters: {},
    when: [
        { click: { role: "combobox", name: "Ordering" } },
        {
            click: {
                role: "option",
                name: "Due",
                within: { role: "combobox", name: "Ordering" },
            },
            then: [
                {
                    texts: { css: "[data-slot=select-value]" },
                    is: ["Full page", "Priority", "Due"],
                },
            ],
        },
        { click: { role: "combobox", name: "Ordering" } },
        {
            click: {
                role: "option",
                name: "None",
                within: { role: "combobox", name: "Ordering" },
            },
            then: [
                {
                    texts: { css: "[data-slot=select-value]" },
                    is: ["Full page", "Priority", "None"],
                },
            ],
        },
    ],
});

/** Group notes by their due week. */
export const objectLayoutOptionsPeriod = defineScenario({
    of: noteOptions,
    interaction: viewInteraction,
    name: "period",
    from: objectLayoutOptionsNotes,
    parameters: {},
    when: [
        { click: { role: "combobox", name: "Grouping" } },
        {
            click: {
                role: "option",
                name: "Due",
                within: { role: "combobox", name: "Grouping" },
            },
            then: [
                {
                    texts: { css: "[data-slot=select-value]" },
                    is: ["Full page", "Due", "Relative", "Due"],
                },
            ],
        },
        { click: { role: "combobox", name: "Period" } },
        {
            click: {
                role: "option",
                name: "Week",
                within: { role: "combobox", name: "Period" },
            },
            then: [
                {
                    texts: { css: "[data-slot=select-value]" },
                    is: ["Full page", "Due", "Week", "Due"],
                },
            ],
        },
        { click: { role: "combobox", name: "Ordering" } },
        {
            click: {
                role: "option",
                name: "Priority",
                within: { role: "combobox", name: "Ordering" },
            },
            then: [
                {
                    texts: { css: "[data-slot=select-value]" },
                    is: ["Full page", "None", "Priority"],
                },
            ],
        },
    ],
});
