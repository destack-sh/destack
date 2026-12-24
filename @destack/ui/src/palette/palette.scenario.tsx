import * as style from "@destack/style";
import type { PaletteUse } from "@destack/view/setting";
import type { IconName } from "@destack/icon";
import { defineScenario } from "@destack/scenario";
import { t } from "@destack/locale";
import { ActionInput, FilterField, RECORD_TIMES } from "@destack/object";
import type { JsonCondition } from "@destack/db";
import { color, space, weight } from "@destack/theme/tokens.stylex";
import { createSignal, useEnvironment } from "@destack/view";
import { Button } from "../button/index.ts";
import {
    ObjectFilter,
    ObjectFilterAdd,
    ObjectFilterBar,
    ObjectFilterClear,
    ObjectFilterList,
} from "../object-filter/index.ts";
import {
    CommandDetailField,
    CommandDetailMetadata,
    CommandDialog,
    CommandFooter,
} from "../command/index.ts";
import type { PaletteGroup, PaletteItem, PalettePage } from "./state.ts";
import {
    CommandPalette,
    Palette,
    PaletteActions,
    PaletteField,
    PaletteHints,
    PaletteList,
    PaletteStatus,
    PaletteTabs,
} from "./palette.tsx";
import { viewInteraction } from "@destack/view/scenario";

/** The styles of a task's detail beside the palette's entries. */
const styles = style.create({
    title: {
        margin: 0,
        fontWeight: weight.medium,
    },
    line: {
        marginBlock: space[1],
        color: color.mutedForeground,
    },
});

/** The launch's open tasks, by key. */
const TASKS = [
    {
        key: "LAU-14",
        title: "Record the demo",
        summary: "A two-minute walkthrough of the board, the calendar and the palette.",
        status: "Doing",
        assignee: "Ada Lovelace",
        due: "Thursday",
    },
    {
        key: "LAU-15",
        title: "Pricing page",
        summary: "Plans, the free tier and the questions people ask before paying.",
        status: "Doing",
        assignee: "Jonas Weber",
        due: "Friday",
    },
    {
        key: "LAU-21",
        title: "Write the changelog",
        summary: "Everything that changed since the beta, in the order people notice it.",
        status: "Backlog",
        assignee: "Mia Sørensen",
        due: "Next Monday",
    },
] as const;

/** The people a task can be assigned to. */
const PEOPLE = ["Ada Lovelace", "Jonas Weber", "Mia Sørensen"] as const;

/** The views of the workspace. */
const VIEWS: readonly {
    readonly id: string;
    readonly title: string;
    readonly icon: IconName;
}[] = [
    { id: "board", title: "Launch board", icon: "kanban" },
    { id: "my-tasks", title: "My tasks", icon: "square-check" },
    { id: "settings", title: "Settings", icon: "settings" },
];

/** Build the palette's root page, reporting what each action does. */
function rootOf(report: (summary: string) => void): PalettePage {
    // each task opens, copies its link or archives, and shows its detail
    const tasks = TASKS.map((task): PaletteItem => ({
        id: task.key,
        title: task.title,
        subtitle: task.key,
        icon: "square-check",
        accessories: [
            { text: task.status, color: task.status === "Doing" ? "yellow" : "blue" },
            { text: task.assignee },
        ],
        keywords: [task.key, task.assignee],
        actions: [
            { id: "open", title: "Open task", run: () => report(`Opened ${task.title}`) },
            {
                id: "copy",
                title: "Copy link",
                icon: "link",
                shortcut: "mod+shift+c",
                run: () => report(`Copied ${task.key}`),
            },
            {
                id: "archive",
                title: "Archive",
                icon: "archive",
                shortcut: "mod+backspace",
                isDestructive: true,
                run: () => report(`Archived ${task.title}`),
            },
        ],
        detail: () => (
            <>
                <h3 {...style.attrs(styles.title)}>{task.title}</h3>
                <p {...style.attrs(styles.line)}>{task.summary}</p>
                <CommandDetailMetadata>
                    <CommandDetailField label="Key">{task.key}</CommandDetailField>
                    <CommandDetailField label="Status">{task.status}</CommandDetailField>
                    <CommandDetailField label="Assignee">{task.assignee}</CommandDetailField>
                    <CommandDetailField label="Due">{task.due}</CommandDetailField>
                </CommandDetailMetadata>
            </>
        ),
    }));

    // assigning opens a page of people
    const assign: PaletteItem = {
        id: "assign",
        title: "Assign to…",
        icon: "user-plus",
        actions: [],
        page: () => ({
            id: "assign",
            title: "Assign to",
            icon: "user-plus",
            placeholder: "Search people",
            groups: [
                {
                    id: "people",
                    title: "People",
                    status: () => "complete",
                    items: () =>
                        PEOPLE.map((person) => ({
                            id: `assign-${person}`,
                            title: person,
                            actions: [
                                {
                                    id: "assign",
                                    title: "Assign",
                                    run: () => report(`Assigned to ${person}`),
                                },
                            ],
                        })),
                },
            ],
        }),
    };

    return {
        id: "root",
        title: "Launch",
        icon: "command",
        groups: [
            { id: "tasks", title: "Tasks", status: () => "complete", items: () => tasks },
            { id: "commands", title: "Commands", status: () => "complete", items: () => [assign] },
            {
                id: "views",
                title: "Views",
                status: () => "complete",
                items: () =>
                    VIEWS.map((view) => ({
                        id: view.id,
                        title: view.title,
                        icon: view.icon,
                        actions: [
                            {
                                id: "open",
                                title: "Open view",
                                run: () => report(`Opened ${view.title}`),
                            },
                        ],
                    })),
            },
        ],
    };
}

/** A workspace's palette: tasks with their actions and detail, a page to assign from, and views. */
export const commandPaletteLaunch = defineScenario({
    of: CommandPalette,
    name: "launch",
    render: () => {
        // open the palette from a button, and show what its last action did
        const [isOpen, setOpen] = createSignal(false);
        const [uses, setUses] = createSignal<readonly PaletteUse[]>([]);
        const [summary, setSummary] = createSignal("");
        const root = rootOf(setSummary);

        return (
            <>
                <Button variant="outline" onClick={() => setOpen(true)}>
                    Open palette
                </Button>
                <p>{summary()}</p>
                <CommandPalette
                    uses={uses()}
                    onUsesChange={setUses}
                    root={root}
                    open={isOpen()}
                    onOpenChange={setOpen}
                />
            </>
        );
    },
});

/** A palette that waits for its recent tasks. */
export const commandPaletteLoading = defineScenario({
    of: CommandPalette,
    name: "loading",
    render: () => {
        // search the recent tasks without an end
        const [isOpen, setOpen] = createSignal(true);
        const root = rootOf(() => undefined);
        const recent: PaletteGroup = {
            id: "recent",
            title: "Recently edited",
            items: () => [],
            ranking: "owner",
            status: () => "pending",
        };

        return (
            <CommandPalette
                uses={[]}
                onUsesChange={() => undefined}
                root={{ ...root, groups: [recent, ...root.groups.slice(1)] }}
                open={isOpen()}
                onOpenChange={setOpen}
            />
        );
    },
});

/** The palette's dialog. */
const dialog = { role: "dialog", name: "Command palette" } as const;

/** The palette's search. */
const search = {
    css: "[data-slot=command-dialog] > [data-slot=command] [data-slot=command-input]",
} as const;

/** The chips of the pages opened over the root. */
const chips = { css: "[data-slot=command-page-chip]" } as const;

/** The actions panel. */
const panel = { css: "[data-slot=palette-actions]" } as const;

/** Search, drill into a page and back, open and close an entry's actions, then run one. */
export const commandPaletteNavigate = defineScenario({
    of: CommandPalette,
    interaction: viewInteraction,
    name: "navigate",
    from: commandPaletteLaunch,
    parameters: {},
    when: [
        { click: { role: "button", name: "Open palette" }, then: [{ visible: dialog, is: true }] },
        { fill: search, value: "assign", then: [{ count: chips, is: 0 }] },
        {
            press: "Enter",
            target: search,
            then: [
                { count: chips, is: 1 },
                { visible: { role: "option", name: "Ada Lovelace" }, is: true },
            ],
        },
        { press: "Backspace", target: search, then: [{ count: chips, is: 0 }] },
        { fill: search, value: "record" },
        { press: "ControlOrMeta+k", target: search, then: [{ count: panel, is: 1 }] },
        {
            press: "Escape",
            then: [
                { count: panel, is: 0 },
                { visible: dialog, is: true },
            ],
        },
        {
            press: "Enter",
            target: search,
            then: [
                { visible: dialog, is: false },
                { visible: { text: "Opened Record the demo" }, is: true },
            ],
        },
    ],
});

/** Run an entry's second action by the command key and Enter. */
export const commandPaletteRunSecondAction = defineScenario({
    of: CommandPalette,
    interaction: viewInteraction,
    name: "runSecondAction",
    from: commandPaletteLaunch,
    parameters: {},
    when: [
        { click: { role: "button", name: "Open palette" } },
        { fill: search, value: "record" },
        {
            press: "ControlOrMeta+Enter",
            target: search,
            then: [
                { visible: dialog, is: false },
                { visible: { text: "Copied LAU-14" }, is: true },
            ],
        },
    ],
});

/** The pages and tasks a search for "pergola" finds. */
const FOUND = [
    {
        id: "trip",
        title: "Trip notes",
        icon: "file-text",
        excerpt: "We booked the pergola at the vineyard for Saturday.",
        parent: "Travel",
        type: "Page",
        ago: 2 * 60 * 60 * 1000,
    },
    {
        id: "garden",
        title: "Garden plan",
        icon: "file-text",
        excerpt: "Plant tomatoes along the pergola in May.",
        parent: "Home",
        type: "Page",
        ago: 3 * 24 * 60 * 60 * 1000,
    },
    {
        id: "lights",
        title: "Order the pergola lights",
        icon: "circle-dot",
        excerpt: undefined,
        parent: "Garden",
        type: "Task",
        ago: 20 * 60 * 1000,
    },
] as const satisfies readonly {
    readonly id: string;
    readonly title: string;
    readonly icon: IconName;
    readonly excerpt: string | undefined;
    readonly parent: string;
    readonly type: string;
    readonly ago: number;
}[];

/** A search across apps. */
export const commandPaletteSearch = defineScenario({
    of: CommandPalette,
    name: "search",
    render: () => {
        // open on a typed search
        const [isOpen, setOpen] = createSignal(true);
        const [uses, setUses] = createSignal<readonly PaletteUse[]>([]);
        const [typed, setTyped] = createSignal("pergola");
        const [summary, setSummary] = createSignal("");
        const now = useEnvironment().clock.now();
        const root: PalettePage = {
            id: "root",
            title: "Command palette",
            icon: "command",
            groups: [
                {
                    id: "results",
                    title: "Results",
                    ranking: "owner",
                    text: typed,
                    status: () => "complete",
                    items: () =>
                        FOUND.map((found): PaletteItem => ({
                            id: found.id,
                            title: found.title,
                            icon: found.icon,
                            ...(found.excerpt === undefined
                                ? {}
                                : { excerpt: [{ text: found.excerpt }] }),
                            accessories: [
                                { text: found.parent },
                                { text: found.type },
                                { time: now - found.ago },
                            ],
                            actions: [
                                {
                                    id: "open",
                                    title: "Open",
                                    run: () => void setSummary(`Opened ${found.title}`),
                                },
                            ],
                        })),
                },
                {
                    id: "search",
                    title: "Commands",
                    status: () => "complete",
                    items: () => [
                        {
                            id: "all",
                            title: `See all results for “${typed()}”`,
                            icon: "search",
                            shortcut: "mod+shift+f",
                            actions: [
                                {
                                    id: "search",
                                    title: "Search",
                                    run: () => void setSummary(`Searched ${typed()}`),
                                },
                            ],
                        },
                    ],
                },
            ],
        };

        return (
            <>
                <p>{summary()}</p>
                <CommandPalette
                    uses={uses()}
                    onUsesChange={setUses}
                    root={root}
                    open={isOpen()}
                    onOpenChange={setOpen}
                    search={typed()}
                    onSearchChange={setTyped}
                />
            </>
        );
    },
});

/** A search with a tab of every app and one for each. */
export const commandPaletteTabs = defineScenario({
    of: CommandPalette,
    name: "tabs",
    render: () => {
        // open on every app, before the person types
        const [isOpen, setOpen] = createSignal(true);
        const [uses, setUses] = createSignal<readonly PaletteUse[]>([]);
        const [typed, setTyped] = createSignal("");
        const now = useEnvironment().clock.now();
        const itemOf = (found: (typeof FOUND)[number]): PaletteItem => ({
            id: found.id,
            title: found.title,
            icon: found.icon,
            ...(found.excerpt === undefined ? {} : { excerpt: [{ text: found.excerpt }] }),
            accessories: [{ text: found.parent }, { text: found.type }, { time: now - found.ago }],
            actions: [{ id: "open", title: "Open", run: () => undefined }],
        });
        const pageOf = (
            id: string,
            title: string,
            icon: IconName,
            found: readonly (typeof FOUND)[number][],
        ) => ({
            id,
            title,
            icon,
            ...(id === "all" ? {} : { placeholder: `Search ${title}` }),
            groups: [
                {
                    id: "results",
                    get title() {
                        return typed() === "" ? "Recent" : "Results";
                    },
                    ranking: "owner" as const,
                    text: typed,
                    status: () => "complete" as const,
                    items: () => found.map(itemOf),
                },
            ],
        });
        const every = pageOf("all", "All", "command", FOUND);
        const garden = pageOf(
            "garden",
            "Garden",
            "flower",
            FOUND.filter((found) => found.type === "Task"),
        );
        const travel = pageOf(
            "travel",
            "Travel",
            "plane",
            FOUND.filter((found) => found.type === "Page"),
        );
        const tabs = [every, garden, travel];
        const [tab, setTab] = createSignal(every.id);

        return (
            <CommandDialog open={isOpen()} onOpenChange={setOpen} shouldFilter={false} loop>
                <Palette
                    uses={uses()}
                    onUsesChange={setUses}
                    root={tabs.find((page) => page.id === tab()) ?? every}
                    tabs={tabs}
                    onTabChange={setTab}
                    close={() => setOpen(false)}
                    search={typed()}
                    onSearchChange={setTyped}
                >
                    <PaletteField />
                    <PaletteTabs />
                    <PaletteList />
                    <CommandFooter>
                        <PaletteStatus />
                        <PaletteHints />
                    </CommandFooter>
                    <PaletteActions />
                </Palette>
            </CommandDialog>
        );
    },
});

/** Switch tabs with Tab, a digit and Backspace. */
export const commandPaletteSwitch = defineScenario({
    of: CommandPalette,
    interaction: viewInteraction,
    name: "switch",
    from: commandPaletteTabs,
    parameters: {},
    when: [
        { press: "Tab", target: search, then: [{ count: { role: "option" }, is: 1 }] },
        { press: "ControlOrMeta+3", target: search, then: [{ count: { role: "option" }, is: 2 }] },
        { press: "Shift+Tab", target: search, then: [{ count: { role: "option" }, is: 1 }] },
        { press: "Backspace", target: search, then: [{ count: { role: "option" }, is: 3 }] },
    ],
});

/** The filters of a search across apps. */
const SEARCH_FILTERS = [
    new ActionInput({
        name: "packageId",
        label: t.context("label")`app`,
        presence: "optional",
        type: {
            kind: "choice",
            choices: [
                { value: "garden", title: "Garden", icon: "flower" },
                { value: "travel", title: "Travel", icon: "plane" },
            ],
            machine: undefined,
        },
    }),
    new ActionInput({
        name: "type",
        label: t.context("label")`type`,
        presence: "optional",
        type: {
            kind: "choice",
            choices: [
                { value: "page", title: "Page", icon: "file-text" },
                { value: "task", title: "Task", icon: "circle-dot" },
            ],
            machine: undefined,
        },
    }),
    ...RECORD_TIMES,
].map((input) => new FilterField(input));

/** How many results each filter value has. */
const COUNTS: Readonly<Record<string, Readonly<Record<string, number>>>> = {
    packageId: { garden: 2, travel: 1 },
    type: { page: 2, task: 1 },
};

/** A search narrowed by filter chips. */
export const commandPaletteFiltered = defineScenario({
    of: CommandPalette,
    name: "filtered",
    render: () => {
        // open on a typed search narrowed to pages
        const [isOpen, setOpen] = createSignal(true);
        const [uses, setUses] = createSignal<readonly PaletteUse[]>([]);
        const [typed, setTyped] = createSignal("pergola");
        const [where, setWhere] = createSignal<JsonCondition>({ type: "page" });
        const now = useEnvironment().clock.now();
        const root: PalettePage = {
            id: "root",
            title: "Command palette",
            icon: "command",
            groups: [
                {
                    id: "results",
                    title: "Results",
                    ranking: "owner",
                    text: typed,
                    status: () => "complete",
                    items: () =>
                        FOUND.filter(
                            (found) => where()["type"] !== "page" || found.type === "Page",
                        ).map((found): PaletteItem => ({
                            id: found.id,
                            title: found.title,
                            icon: found.icon,
                            ...(found.excerpt === undefined
                                ? {}
                                : { excerpt: [{ text: found.excerpt }] }),
                            accessories: [
                                { text: found.parent },
                                { text: found.type },
                                { time: now - found.ago },
                            ],
                            actions: [{ id: "open", title: "Open", run: () => undefined }],
                        })),
                },
            ],
        };

        return (
            <CommandDialog open={isOpen()} onOpenChange={setOpen} shouldFilter={false} loop>
                <Palette
                    uses={uses()}
                    onUsesChange={setUses}
                    root={root}
                    close={() => setOpen(false)}
                    search={typed()}
                    onSearchChange={setTyped}
                >
                    <PaletteField />
                    <ObjectFilter
                        filters={SEARCH_FILTERS}
                        count={(name, value) =>
                            typeof value === "string" ? COUNTS[name]?.[value] : undefined
                        }
                        value={where()}
                        onValueChange={setWhere}
                    >
                        <ObjectFilterBar>
                            <ObjectFilterList />
                            <ObjectFilterAdd />
                            <ObjectFilterClear />
                        </ObjectFilterBar>
                    </ObjectFilter>
                    <PaletteList />
                    <CommandFooter>
                        <PaletteStatus />
                        <PaletteHints />
                    </CommandFooter>
                    <PaletteActions />
                </Palette>
            </CommandDialog>
        );
    },
});
