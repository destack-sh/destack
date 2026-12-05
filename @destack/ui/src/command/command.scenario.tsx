import * as style from "@destack/style";
import { Shortcut, t } from "@destack/locale";
import { defineScenario } from "@destack/scenario";
import { color, space, stroke, weight } from "@destack/theme/tokens.stylex";
import type { IconDrawing } from "@destack/icon";
import calendarBlank from "@destack/icon/phosphor/calendar-blank";
import checkSquare from "@destack/icon/phosphor/check-square";
import gear from "@destack/icon/phosphor/gear";
import kanban from "@destack/icon/phosphor/kanban";
import note from "@destack/icon/phosphor/note";
import plus from "@destack/icon/phosphor/plus";
import { Icon } from "../icon/index.ts";
import { createSignal, For, type JSX, Show } from "@destack/view";
import {
    Command,
    CommandDialog,
    CommandBody,
    CommandDetail,
    CommandEmpty,
    CommandFooter,
    CommandGroup,
    CommandInput,
    CommandHint,
    CommandItem,
    CommandItemDescription,
    CommandItemMeta,
    CommandList,
    CommandLoading,
    CommandPage,
    CommandSeparator,
    CommandShortcut,
    useCommand,
    CommandGroupLabel,
    CommandItemIcon,
} from "./command.tsx";
import { viewInteraction } from "@destack/view/scenario";

/** The people a task can be assigned to. */
const PEOPLE = ["Ada Lovelace", "Jonas Weber", "Mia Sørensen"] as const;

/** The statuses a task can move to. */
const STATUSES = ["Backlog", "Doing", "Review", "Done"] as const;

/** A command palette that opens with ⌘K and runs note actions. */
export const commandDialogNoteActions = defineScenario({
    of: CommandDialog,
    name: "noteActions",
    description: t`A command palette that opens with ⌘K and runs note actions.`,
    render: (properties) => {
        const [isOpen, setOpen] = createSignal(false);

        return (
            <div
                onKeyDown={(event) => {
                    // open the palette on ⌘K, or Ctrl+K off Command platforms
                    if (Shortcut.matches("mod+k", event, Shortcut.isCommand(navigator.userAgent))) {
                        setOpen(true);
                    }
                }}
            >
                <CommandDialog {...properties} open={isOpen()} onOpenChange={setOpen}>
                    <CommandInput placeholder="Type a command" />
                    <CommandList>
                        <CommandEmpty>No results</CommandEmpty>
                        <CommandGroup>
                            <CommandGroupLabel>Notes</CommandGroupLabel>
                            <CommandItem>
                                New note
                                <CommandShortcut keys="mod+n" />
                            </CommandItem>
                            <CommandItem keywords={["trash"]}>Delete note</CommandItem>
                        </CommandGroup>
                        <CommandSeparator />
                        <CommandGroup>
                            <CommandGroupLabel>Settings</CommandGroupLabel>
                            <CommandItem>Appearance</CommandItem>
                        </CommandGroup>
                    </CommandList>
                </CommandDialog>
            </div>
        );
    },
});

/** A list of note and settings commands with an unavailable one, reporting the command it runs. */
export const commandNoteCommands = defineScenario({
    of: Command,
    name: "noteCommands",
    description: t`A list of note and settings commands with an unavailable one, reporting the command it runs.`,
    render: (properties) => {
        const [chosen, setChosen] = createSignal("");

        return (
            <>
                <Command {...properties}>
                    <CommandInput placeholder="Type a command" />
                    <CommandList>
                        <CommandEmpty>No results</CommandEmpty>
                        <CommandGroup>
                            <CommandGroupLabel>Notes</CommandGroupLabel>
                            <CommandItem onSelect={setChosen}>New note</CommandItem>
                            <CommandItem keywords={["trash"]} onSelect={setChosen}>
                                Delete note
                            </CommandItem>
                        </CommandGroup>
                        <CommandSeparator />
                        <CommandGroup>
                            <CommandGroupLabel>Settings</CommandGroupLabel>
                            <CommandItem disabled>Billing</CommandItem>
                            <CommandItem value="theme" onSelect={setChosen}>
                                Appearance
                            </CommandItem>
                        </CommandGroup>
                    </CommandList>
                </Command>
                <output>{chosen()}</output>
            </>
        );
    },
    when: [
        {
            set: {
                "aria-label": "Commands",
            },
        },
    ],
});

/** A command list whose owner sets the highlight, reporting the option the arrow keys ask for. */
export const commandControlledHighlight = defineScenario({
    of: Command,
    name: "controlledHighlight",
    description: t`A command list whose owner controls the highlight, reporting the option the arrow keys ask for.`,
    render: (properties) => {
        const [requested, setRequested] = createSignal("");

        return (
            <>
                <Command {...properties} onValueChange={setRequested}>
                    <CommandInput aria-label="Command" />
                    <CommandList>
                        <CommandItem>New note</CommandItem>
                        <CommandItem>Appearance</CommandItem>
                    </CommandList>
                </Command>
                <output>{requested()}</output>
            </>
        );
    },
    when: [{ set: { value: "Appearance" } }],
});

/** The note and settings commands whose search finds none, showing the empty note. */
export const commandNoteCommandsNoResults = defineScenario({
    of: Command,
    name: "noteCommandsNoResults",
    description: t`The note and settings commands whose search finds none, showing the empty note.`,
    render: (properties) => (
        <Command {...properties}>
            <CommandInput placeholder="Type a command" defaultValue="export" />
            <CommandList>
                <CommandEmpty>No results</CommandEmpty>
                <CommandGroup>
                    <CommandGroupLabel>Notes</CommandGroupLabel>
                    <CommandItem>New note</CommandItem>
                    <CommandItem>Delete note</CommandItem>
                </CommandGroup>
            </CommandList>
        </Command>
    ),
    when: [
        {
            set: {
                "aria-label": "Commands",
            },
        },
    ],
});

/** A command list whose owner loads the matching commands, showing their loading. */
export const commandPeopleLoading = defineScenario({
    of: Command,
    name: "peopleLoading",
    description: t`A command list whose owner loads the matching commands, showing their loading.`,
    render: (properties) => (
        <Command {...properties}>
            <CommandInput placeholder="Find a person" defaultValue="ada" />
            <CommandList>
                <CommandLoading>Searching…</CommandLoading>
            </CommandList>
        </Command>
    ),
    when: [
        {
            set: {
                "aria-label": "People",
                shouldFilter: false,
            },
        },
    ],
});

/** The command palette open over the page, its first command highlighted. */
export const commandDialogNoteActionsOpen = defineScenario({
    of: CommandDialog,
    name: "noteActionsOpen",
    description: t`The command palette open over the page, its first command highlighted.`,
    render: (properties) => (
        <CommandDialog {...properties}>
            <CommandInput placeholder="Type a command" />
            <CommandList>
                <CommandEmpty>No results</CommandEmpty>
                <CommandGroup>
                    <CommandGroupLabel>Notes</CommandGroupLabel>
                    <CommandItem>
                        New note
                        <CommandShortcut keys="mod+n" />
                    </CommandItem>
                    <CommandItem keywords={["trash"]}>Delete note</CommandItem>
                </CommandGroup>
                <CommandSeparator />
                <CommandGroup>
                    <CommandGroupLabel>Settings</CommandGroupLabel>
                    <CommandItem>Appearance</CommandItem>
                </CommandGroup>
            </CommandList>
        </CommandDialog>
    ),
    when: [
        {
            set: {
                defaultOpen: true,
            },
        },
    ],
});

/** The actions on a task: assign it and move it from pages, or archive it by its key. */
function TaskActions(properties: { readonly onRun: (summary: string) => void }): JSX.Element {
    // run a choice on a page, then go back to the root
    const command = useCommand();
    const choose = (summary: string) => {
        properties.onRun(summary);
        command.pop();
    };

    return (
        <>
            <CommandPage>
                <CommandGroup>
                    <CommandGroupLabel>Task</CommandGroupLabel>
                    <CommandItem
                        onSelect={() => command.push({ name: "assign", title: "Assign to" })}
                    >
                        Assign to…
                        <CommandShortcut keys="a" />
                    </CommandItem>
                    <CommandItem onSelect={() => command.push({ name: "status", title: "Status" })}>
                        Change status…
                        <CommandShortcut keys="s" />
                    </CommandItem>
                    <CommandItem onSelect={() => properties.onRun("Archived")}>
                        Archive
                        <CommandShortcut keys="mod+backspace" />
                    </CommandItem>
                </CommandGroup>
            </CommandPage>
            <CommandPage name="assign">
                <CommandGroup>
                    <CommandGroupLabel>People</CommandGroupLabel>
                    <For each={PEOPLE}>
                        {(person) => (
                            <CommandItem onSelect={() => choose(`Assigned to ${person}`)}>
                                {person}
                            </CommandItem>
                        )}
                    </For>
                </CommandGroup>
            </CommandPage>
            <CommandPage name="status">
                <CommandGroup>
                    <CommandGroupLabel>Statuses</CommandGroupLabel>
                    <For each={STATUSES}>
                        {(status) => (
                            <CommandItem onSelect={() => choose(`Moved to ${status}`)}>
                                {status}
                            </CommandItem>
                        )}
                    </For>
                </CommandGroup>
            </CommandPage>
        </>
    );
}

/** The actions on a task, assigning it and moving it on pages that Backspace leaves. */
export const commandTaskActions = defineScenario({
    of: Command,
    name: "taskActions",
    description: t`The actions on a task, assigning it and moving it on pages that Backspace leaves.`,
    render: (properties) => {
        const [summary, setSummary] = createSignal("");

        return (
            <>
                <Command {...properties}>
                    <CommandInput placeholder="Type a command" />
                    <CommandList>
                        <CommandEmpty>No results</CommandEmpty>
                        <TaskActions onRun={setSummary} />
                    </CommandList>
                </Command>
                <p>{summary()}</p>
            </>
        );
    },
    when: [
        {
            set: {
                "aria-label": "Task actions",
            },
        },
    ],
});

/** An entry of the space's search: what it opens or runs, where it lives and what it says. */
interface SearchRow {
    /** The value the palette highlights it by. */
    readonly value: string;
    /** The icon. */
    readonly icon: IconDrawing;
    /** The title. */
    readonly title: string;
    /** The line after the title. */
    readonly description: string;
    /** The space it lives in. */
    readonly space: string;
    /** The keys that run it, none for most entries. */
    readonly keys?: string;
}

/** The space's search by group: what the person opened lately, what they can do, and where. */
const SEARCH: readonly { readonly heading: string; readonly rows: readonly SearchRow[] }[] = [
    {
        heading: "Recent",
        rows: [
            {
                value: "lisbon",
                icon: note,
                title: "Trip to Lisbon",
                description: "Note",
                space: "Home",
            },
            {
                value: "launch",
                icon: kanban,
                title: "Launch",
                description: "Project",
                space: "Harbour Studio",
            },
        ],
    },
    {
        heading: "Actions",
        rows: [
            {
                value: "new-task",
                icon: plus,
                title: "New task",
                description: "Tasks",
                space: "Harbour Studio",
                keys: "c",
            },
            {
                value: "new-event",
                icon: calendarBlank,
                title: "New event",
                description: "Calendar",
                space: "Home",
                keys: "mod+e",
            },
        ],
    },
    {
        heading: "Views",
        rows: [
            {
                value: "my-tasks",
                icon: checkSquare,
                title: "My tasks",
                description: "Tasks",
                space: "Harbour Studio",
            },
            {
                value: "settings",
                icon: gear,
                title: "Settings",
                description: "Space",
                space: "Home",
                keys: "mod+,",
            },
        ],
    },
];

/** The width of the search's frame, room for the list beside its detail. */
const SEARCH_WIDTH = "44rem";

/** The height of the search's frame, about eight options tall. */
const SEARCH_HEIGHT = "24rem";

/** The styles of the search's frame and its detail. */
const searchStyles = style.create({
    frame: {
        width: "100%",
        maxWidth: SEARCH_WIDTH,
        height: SEARCH_HEIGHT,
        borderWidth: stroke.border,
        borderStyle: "solid",
        borderColor: color.border,
    },
    title: {
        margin: 0,
        fontWeight: weight.medium,
    },
    line: {
        marginBlock: space[1],
        color: color.mutedForeground,
    },
});

/** A space's search: groups, the highlighted entry's detail and keys. */
export const commandSearchDetail = defineScenario({
    of: Command,
    name: "searchDetail",
    description: t`A space's search: recent, actions and views, the highlighted entry's detail and keys.`,
    render: (properties) => {
        const rows = SEARCH.flatMap((group) => group.rows);

        return (
            <Command {...properties} xstyle={searchStyles.frame}>
                <CommandInput placeholder="Search or run a command" />
                <CommandBody>
                    <CommandList>
                        <CommandEmpty>No results</CommandEmpty>
                        <For each={SEARCH}>
                            {(group) => (
                                <CommandGroup>
                                    <CommandGroupLabel>{group.heading}</CommandGroupLabel>
                                    <For each={group.rows}>
                                        {(row) => (
                                            <CommandItem
                                                value={row.value}
                                                keywords={[row.title, row.space]}
                                            >
                                                <CommandItemIcon>
                                                    <Icon icon={row.icon} />
                                                </CommandItemIcon>
                                                {row.title}
                                                <CommandItemDescription>
                                                    {row.description}
                                                </CommandItemDescription>
                                                <CommandItemMeta>
                                                    {row.space}
                                                    <Show when={row.keys}>
                                                        {(keys) => (
                                                            <CommandShortcut keys={keys()} />
                                                        )}
                                                    </Show>
                                                </CommandItemMeta>
                                            </CommandItem>
                                        )}
                                    </For>
                                </CommandGroup>
                            )}
                        </For>
                    </CommandList>
                    <CommandDetail>
                        {(value) => {
                            const row = rows.find((entry) => entry.value === value);

                            return (
                                <Show when={row}>
                                    {(shown) => (
                                        <>
                                            <h3 {...style.attrs(searchStyles.title)}>
                                                {shown().title}
                                            </h3>
                                            <p {...style.attrs(searchStyles.line)}>
                                                {shown().description} in {shown().space}
                                            </p>
                                        </>
                                    )}
                                </Show>
                            );
                        }}
                    </CommandDetail>
                </CommandBody>
                <CommandFooter>
                    <CommandHint keys="enter">Open</CommandHint>
                    <CommandHint keys="mod+enter">Open in new window</CommandHint>
                </CommandFooter>
            </Command>
        );
    },
    when: [
        {
            set: {
                "aria-label": "Search",
            },
        },
    ],
});

/** A note's commands, deleting it set on its own. */
export const commandItemDefault = defineScenario({
    of: CommandItem,
    name: "default",
    description: t`A note's commands, deleting it set on its own.`,
    render: (properties) => (
        <Command aria-label="Commands">
            <CommandList>
                <CommandItem>New note</CommandItem>
                <CommandItem {...properties}>Delete note</CommandItem>
            </CommandList>
        </Command>
    ),
    when: [{ set: { disabled: true } }],
});

/** Move a command list's highlight with the arrow keys and choose with Enter. */
export const commandMoveHighlightWithArrowKeys = defineScenario({
    of: Command,
    interaction: viewInteraction,
    name: "moveHighlightWithArrowKeys",
    description: t`Move the highlight with the arrow keys past disabled options, stopping at the ends, and choose with Enter.`,
    from: commandNoteCommands,
    parameters: {},
    when: [
        {
            focus: { role: "combobox" },
            then: [
                { name: { role: "option", selected: true }, is: "New note" },
                { text: { role: "status" }, is: "" },
            ],
        },
        {
            press: "ArrowDown",
            then: [
                { name: { role: "option", selected: true }, is: "Delete note" },
                { text: { role: "status" }, is: "" },
            ],
        },
        {
            press: "ArrowDown",
            then: [
                { name: { role: "option", selected: true }, is: "Appearance" },
                { text: { role: "status" }, is: "" },
            ],
        },
        {
            press: "ArrowDown",
            then: [
                { name: { role: "option", selected: true }, is: "Appearance" },
                { text: { role: "status" }, is: "" },
            ],
        },
        {
            press: "ArrowUp",
            then: [
                { name: { role: "option", selected: true }, is: "Delete note" },
                { text: { role: "status" }, is: "" },
            ],
        },
        {
            press: "Enter",
            then: [
                { name: { role: "option", selected: true }, is: "Delete note" },
                { text: { role: "status" }, is: "Delete note" },
            ],
        },
    ],
});

/** Follow a highlight its owner controls. */
export const commandFollowControlledHighlight = defineScenario({
    of: Command,
    interaction: viewInteraction,
    name: "followControlledHighlight",
    description: t`Follow a controlled highlight and report the value the arrow keys move to.`,
    from: commandControlledHighlight,
    parameters: {},
    when: [
        {
            press: "ArrowUp",
            target: { role: "combobox" },
            then: [
                { name: { role: "option", selected: true }, is: "Appearance" },
                { text: { role: "status" }, is: "New note" },
            ],
        },
        {
            set: { value: "New note" },
            then: [
                { name: { role: "option", selected: true }, is: "New note" },
                { text: { role: "status" }, is: "New note" },
            ],
        },
    ],
});

/** Jump to the first and last options with Home and End. */
export const commandJumpToEnds = defineScenario({
    of: Command,
    interaction: viewInteraction,
    name: "jumpToEnds",
    description: t`Move the highlight to the last enabled option with End and back to the first with Home.`,
    from: commandNoteCommands,
    parameters: {},
    when: [
        {
            focus: { role: "combobox" },
            then: [{ name: { role: "option", selected: true }, is: "New note" }],
        },
        { press: "End", then: [{ name: { role: "option", selected: true }, is: "Appearance" }] },
        { press: "Home", then: [{ name: { role: "option", selected: true }, is: "New note" }] },
    ],
});

/** The chip of an open page. */
const pageChip = { css: "[data-slot=command-page-chip]" };

/** Open a page from an option, leave it with Backspace, and run a choice on another. */
export const commandOpenAndLeavePage = defineScenario({
    of: Command,
    interaction: viewInteraction,
    name: "openAndLeavePage",
    description: t`Open a page from an option, leave it with Backspace, and run a choice on it.`,
    from: commandTaskActions,
    parameters: {},
    when: [
        { focus: { role: "combobox" }, then: [{ count: pageChip, is: 0 }] },
        {
            press: "Enter",
            then: [
                { count: pageChip, is: 1 },
                { visible: { role: "option", name: "Ada Lovelace" }, is: true },
            ],
        },
        {
            press: "Backspace",
            then: [
                { count: pageChip, is: 0 },
                { visible: { role: "option", name: "Ada Lovelace" }, is: false },
            ],
        },
        { press: "Enter" },
        { press: "ArrowDown" },
        {
            press: "Enter",
            then: [
                { count: pageChip, is: 0 },
                { visible: { text: "Assigned to Jonas Weber" }, is: true },
            ],
        },
    ],
});

/** The detail beside a search's entries. */
const detail = { css: "[data-slot=command-detail] h3" };

/** Show the highlighted entry's detail beside the search's entries as the highlight moves. */
export const commandDetailFollowsHighlight = defineScenario({
    of: Command,
    interaction: viewInteraction,
    name: "detailFollowsHighlight",
    description: t`Show the highlighted entry's detail beside the search's entries as the highlight moves.`,
    from: commandSearchDetail,
    parameters: {},
    when: [
        { focus: { role: "combobox" }, then: [{ name: detail, is: "Trip to Lisbon" }] },
        { press: "ArrowDown", then: [{ name: detail, is: "Launch" }] },
    ],
});
