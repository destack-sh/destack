import type { IconName } from "@destack/icon";
import { type Message, t } from "@destack/locale";
import * as style from "@destack/style";
import { text } from "@destack/theme/text";
import { color, radius, space, weight } from "@destack/theme/tokens.stylex";
import {
    Board,
    BoardColumn,
    BoardColumnContent,
    BoardColumnCount,
    BoardColumnHeader,
    BoardColumnList,
    BoardItem,
} from "@destack/ui/board";
import { Button } from "@destack/ui/button";
import {
    DropdownMenu,
    DropdownMenuCheckboxItem,
    DropdownMenuContent,
    DropdownMenuGroup,
    DropdownMenuLabel,
    DropdownMenuMedia,
    DropdownMenuRadioGroup,
    DropdownMenuRadioItem,
    DropdownMenuSeparator,
    DropdownMenuTrigger,
} from "@destack/ui/dropdown-menu";
import { Icon } from "@destack/ui/icon";
import { createSignal, For, type JSX, Show, useLocale } from "@destack/view";
import { useDemo } from "./demo";
import { AppFrame, type AppSection, type AppView } from "./frame";
import {
    PRIORITIES,
    PRIORITY_ORDER,
    PROJECTS,
    type Task,
    TASK_ORDER,
    TASK_STATES,
    TOPICS,
} from "./object";
import {
    ContactFace,
    ObjectRow,
    part,
    PriorityIcon,
    RowBand,
    RowList,
    StateIcon,
    TopicIcon,
} from "./part";

/** The views of your tasks. */
const VIEWS: readonly AppView[] = [
    { name: "all", icon: "layers", title: t.context("title")`All tasks` },
    { name: "active", icon: "contrast", title: t.context("title")`Active` },
    { name: "own", icon: "circle-user", title: t.context("title")`My tasks` },
    { name: "backlog", icon: "circle-dashed", title: t.context("title")`Backlog` },
];

/** The projects, each a view of its tasks. */
const SECTIONS: readonly AppSection[] = [
    {
        title: t.context("title")`Projects`,
        views: PROJECTS.map((name) => ({
            name: `project-${name}`,
            icon: TOPICS[name].icon,
            hue: TOPICS[name].hue,
            title: TOPICS[name].label,
        })),
    },
];

/** A field the list groups and filters by. */
type Grouping = "state" | "priority" | "project" | "assignee";

/** What the list sorts the tasks of a group by. */
type Ordering = "priority" | "due" | "title";

/** Each field with its name and icon. */
const GROUPINGS: readonly {
    /** The field. */
    readonly name: Grouping;
    /** Its name. */
    readonly label: Message;
    /** Its icon. */
    readonly icon: IconName;
}[] = [
    { name: "state", label: t.context("label")`Status`, icon: "circle-dashed" },
    { name: "priority", label: t.context("label")`Priority`, icon: "signal-high" },
    { name: "project", label: t.context("label")`Project`, icon: "rocket" },
    { name: "assignee", label: t.context("label")`Assignee`, icon: "circle-user" },
];

/** Each order with its name. */
const ORDERINGS: readonly (readonly [name: Ordering, label: Message])[] = [
    ["priority", t.context("label")`Priority`],
    ["due", t.context("label")`Due`],
    ["title", t.context("label")`Title`],
];

/** A group of tasks that share the value of a field. */
type Group = {
    /** The value. */
    readonly value: string;
    /** Its label. */
    readonly label: string;
    /** Its icon. */
    readonly icon: () => JSX.Element;
};

/** The values of a field a task has to have one of, no field for every task. */
type Filter = ReadonlyMap<Grouping, ReadonlySet<string>>;

/** Read the groups of a field, in the order the list shows them. */
function useGroups(): (field: Grouping) => readonly Group[] {
    const demo = useDemo();
    const locale = useLocale();

    return (field) => {
        switch (field) {
            case "state":
                return TASK_ORDER.map((value) => ({
                    value,
                    label: locale().render(TASK_STATES[value].label),
                    icon: () => <StateIcon state={value} />,
                }));
            case "priority":
                return PRIORITY_ORDER.map((value) => ({
                    value,
                    label: locale().render(PRIORITIES[value].label),
                    icon: () => <PriorityIcon priority={value} />,
                }));
            case "project":
                return PROJECTS.map((value) => ({
                    value,
                    label: locale().render(TOPICS[value].label),
                    icon: () => <TopicIcon topic={value} />,
                }));
            case "assignee":
                return demo()
                    .space.contacts.all()
                    .filter(({ kind }) => kind !== "company")
                    .map(({ id, title }) => ({
                        value: id,
                        label: title,
                        icon: () => <ContactFace id={id} />,
                    }));
        }
    };
}

/** Draw Tasks: your tasks as a list or a board, grouped, sorted and filtered as you like. */
export function Tasks() {
    // arrange the tasks
    const demo = useDemo();
    const [isBoard, setBoard] = createSignal(false);
    const [grouping, setGrouping] = createSignal<Grouping>("state");
    const [ordering, setOrdering] = createSignal<Ordering>("priority");
    const [filter, setFilter] = createSignal<Filter>(new Map());

    // keep the tasks of the view the filter keeps too
    const isShown = ({ state, assignee, project }: Task) => {
        const view = demo().view() ?? "all";
        if (view === "active") {
            return state !== "done" && state !== "backlog";
        } else if (view === "own") {
            return assignee === "florian";
        } else if (view === "backlog") {
            return state === "backlog";
        }

        return view === "all" || view === `project-${project}`;
    };
    const tasks = () =>
        demo()
            .space.tasks.all()
            .filter(isShown)
            .filter((task) => [...filter()].every(([field, values]) => values.has(task[field])))
            .toSorted((one, other) => compare(one, other, ordering()));

    return (
        <AppFrame
            views={VIEWS}
            sections={SECTIONS}
            create={{ label: t.context("action")`New task`, run: () => demo().create("task") }}
            types={["task"]}
            actions={
                <>
                    <FilterMenu filter={filter()} onChange={(next) => void setFilter(next)} />
                    <DisplayMenu
                        isBoard={isBoard()}
                        onBoardChange={(is) => void setBoard(is)}
                        grouping={grouping()}
                        onGroupingChange={(field) => void setGrouping(field)}
                        ordering={ordering()}
                        onOrderingChange={(order) => void setOrdering(order)}
                    />
                </>
            }
        >
            <FilterBar filter={filter()} onChange={(next) => void setFilter(next)} />
            <Show when={isBoard()} fallback={<TaskList tasks={tasks()} grouping={grouping()} />}>
                <TaskBoard tasks={tasks()} />
            </Show>
        </AppFrame>
    );
}

/** Compare two tasks by an order. */
function compare(one: Task, other: Task, ordering: Ordering): number {
    if (ordering === "priority") {
        return PRIORITY_ORDER.indexOf(one.priority) - PRIORITY_ORDER.indexOf(other.priority);
    }

    return one[ordering].localeCompare(other[ordering]);
}

/** Keep or drop a value of a field in a filter, the field gone with its last value. */
function toggled(filter: Filter, field: Grouping, value: string): Filter {
    // change the values of the field
    const values = new Set(filter.get(field));
    if (!values.delete(value)) {
        values.add(value);
    }

    // leave out a field without values
    const next = new Map(filter).set(field, values);
    if (values.size === 0) {
        next.delete(field);
    }

    return next;
}

/** Draw the menu that filters the tasks by each field. */
function FilterMenu(properties: {
    readonly filter: Filter;
    readonly onChange: (filter: Filter) => void;
}) {
    const locale = useLocale();
    const groupsOf = useGroups();

    return (
        <DropdownMenu>
            <DropdownMenuTrigger
                render={(attributes) => (
                    <Button
                        {...attributes}
                        data-note="filter"
                        isIconOnly
                        size="sm"
                        variant="ghost"
                        aria-label={locale().render(t.context("action")`Filter`)}
                    />
                )}
            >
                <Icon icon="funnel" />
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end">
                <For each={GROUPINGS}>
                    {(field) => (
                        <DropdownMenuGroup>
                            <DropdownMenuLabel>{locale().render(field.label)}</DropdownMenuLabel>
                            <For each={groupsOf(field.name)}>
                                {(group) => (
                                    <DropdownMenuCheckboxItem
                                        checked={
                                            properties.filter.get(field.name)?.has(group.value) ===
                                            true
                                        }
                                        onCheckedChange={() =>
                                            properties.onChange(
                                                toggled(properties.filter, field.name, group.value),
                                            )
                                        }
                                    >
                                        {group.icon()}
                                        {group.label}
                                    </DropdownMenuCheckboxItem>
                                )}
                            </For>
                        </DropdownMenuGroup>
                    )}
                </For>
            </DropdownMenuContent>
        </DropdownMenu>
    );
}

/** Draw what the tasks are filtered by, each field with what drops it. */
function FilterBar(properties: {
    readonly filter: Filter;
    readonly onChange: (filter: Filter) => void;
}) {
    // name the values of a field
    const locale = useLocale();
    const groupsOf = useGroups();
    const fields = () => GROUPINGS.filter(({ name }) => properties.filter.has(name));
    const labelsOf = (field: Grouping) =>
        groupsOf(field)
            .filter(({ value }) => properties.filter.get(field)?.has(value) === true)
            .map(({ label }) => label);
    const drop = (field: Grouping) =>
        properties.onChange(new Map([...properties.filter].filter(([name]) => name !== field)));

    return (
        <Show when={fields().length > 0}>
            <div {...style.attrs(text.sm, styles.filters)}>
                <For each={fields()}>
                    {(field) => (
                        <span {...style.attrs(styles.filter)}>
                            <Icon icon={field.icon} />
                            <span {...style.attrs(part.quiet)}>{locale().render(field.label)}</span>
                            {locale().list(labelsOf(field.name), { type: "disjunction" })}
                            <Button
                                isIconOnly
                                size="sm"
                                variant="ghost"
                                aria-label={locale().render(t.context("action")`Remove filter`)}
                                onClick={() => drop(field.name)}
                            >
                                <Icon icon="x" />
                            </Button>
                        </span>
                    )}
                </For>
            </div>
        </Show>
    );
}

/** Draw the menu of how the tasks show: a list or a board, their groups and their order. */
function DisplayMenu(properties: {
    readonly isBoard: boolean;
    readonly onBoardChange: (isBoard: boolean) => void;
    readonly grouping: Grouping;
    readonly onGroupingChange: (grouping: Grouping) => void;
    readonly ordering: Ordering;
    readonly onOrderingChange: (ordering: Ordering) => void;
}) {
    const locale = useLocale();

    return (
        <DropdownMenu>
            <DropdownMenuTrigger
                render={(attributes) => (
                    <Button
                        {...attributes}
                        data-note="display"
                        isIconOnly
                        size="sm"
                        variant="ghost"
                        aria-label={locale().render(t.context("title")`Display`)}
                    />
                )}
            >
                <Icon icon="sliders-horizontal" />
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end">
                {/* List or board */}
                <DropdownMenuRadioGroup
                    value={properties.isBoard ? "board" : "list"}
                    onValueChange={(value) => properties.onBoardChange(value === "board")}
                >
                    <DropdownMenuRadioItem value="list">
                        <DropdownMenuMedia>
                            <Icon icon="list" />
                        </DropdownMenuMedia>
                        {locale().render(t.context("option")`List`)}
                    </DropdownMenuRadioItem>
                    <DropdownMenuRadioItem value="board">
                        <DropdownMenuMedia>
                            <Icon icon="square-kanban" />
                        </DropdownMenuMedia>
                        {locale().render(t.context("option")`Board`)}
                    </DropdownMenuRadioItem>
                </DropdownMenuRadioGroup>
                <DropdownMenuSeparator />

                {/* Groups of the list, the board has a column for each state */}
                <Show when={!properties.isBoard}>
                    <DropdownMenuLabel>
                        {locale().render(t.context("label")`Group by`)}
                    </DropdownMenuLabel>
                    <DropdownMenuRadioGroup
                        value={properties.grouping}
                        onValueChange={(value) => {
                            const field = GROUPINGS.find(({ name }) => name === value);
                            if (field !== undefined) {
                                properties.onGroupingChange(field.name);
                            }
                        }}
                    >
                        <For each={GROUPINGS}>
                            {({ name, label }) => (
                                <DropdownMenuRadioItem value={name}>
                                    {locale().render(label)}
                                </DropdownMenuRadioItem>
                            )}
                        </For>
                    </DropdownMenuRadioGroup>
                    <DropdownMenuSeparator />
                </Show>

                {/* Order */}
                <DropdownMenuLabel>
                    {locale().render(t.context("label")`Sort by`)}
                </DropdownMenuLabel>
                <DropdownMenuRadioGroup
                    value={properties.ordering}
                    onValueChange={(value) => {
                        const order = ORDERINGS.find(([name]) => name === value);
                        if (order !== undefined) {
                            properties.onOrderingChange(order[0]);
                        }
                    }}
                >
                    <For each={ORDERINGS}>
                        {([name, label]) => (
                            <DropdownMenuRadioItem value={name}>
                                {locale().render(label)}
                            </DropdownMenuRadioItem>
                        )}
                    </For>
                </DropdownMenuRadioGroup>
            </DropdownMenuContent>
        </DropdownMenu>
    );
}

/** Draw tasks as rows, in a group for each value of a field. */
function TaskList(properties: { readonly tasks: readonly Task[]; readonly grouping: Grouping }) {
    // remember the groups folded
    const groupsOf = useGroups();
    const [folded, setFolded] = createSignal<ReadonlySet<string>>(new Set());
    const fold = (value: string, isOpen: boolean) =>
        void setFolded((all) =>
            isOpen ? new Set([...all].filter((each) => each !== value)) : new Set([...all, value]),
        );
    const tasksOf = (value: string) =>
        properties.tasks.filter((task) => task[properties.grouping] === value);

    return (
        <RowList>
            <For each={groupsOf(properties.grouping)} keyed={({ value }) => value}>
                {(group) => (
                    <Show when={tasksOf(group().value).length > 0}>
                        <RowBand
                            name={group().value}
                            icon={group().icon()}
                            count={tasksOf(group().value).length}
                            isOpen={!folded().has(group().value)}
                            onOpenChange={(isOpen) => fold(group().value, isOpen)}
                        >
                            {group().label}
                        </RowBand>
                        <Show when={!folded().has(group().value)}>
                            <For each={tasksOf(group().value)} keyed={(task) => task.id}>
                                {(task) => <TaskRow task={task()} />}
                            </For>
                        </Show>
                    </Show>
                )}
            </For>
        </RowList>
    );
}

/** Draw a task as a row: its priority, key, state, title, project, due day and assignee. */
export function TaskRow(properties: { readonly task: Task }) {
    const locale = useLocale();

    return (
        <ObjectRow object={properties.task}>
            <PriorityIcon priority={properties.task.priority} />
            <span {...style.attrs(part.quiet, part.fixed, part.wide, styles.key)}>
                {properties.task.id}
            </span>
            <StateIcon state={properties.task.state} />
            <span {...style.attrs(part.line, part.grow)}>
                <span data-note="name">{properties.task.title}</span>
            </span>
            <span {...style.attrs(part.fixed, part.wide)}>
                <span {...style.attrs(part.quiet, styles.project)}>
                    <TopicIcon topic={properties.task.project} />
                    {locale().render(TOPICS[properties.task.project].label)}
                </span>
            </span>
            <span {...style.attrs(part.quiet, part.fixed, styles.due)}>
                {locale().plainDate(properties.task.due, { month: "short", day: "numeric" })}
            </span>
            <ContactFace id={properties.task.assignee} />
        </ObjectRow>
    );
}

/** Draw the tasks as cards in a column for each state, which you drag between them. */
function TaskBoard(properties: { readonly tasks: readonly Task[] }) {
    // move a task to the state of its column
    const demo = useDemo();
    const locale = useLocale();
    const move = (ids: readonly string[], state: Task["state"]) => {
        for (const id of ids) {
            demo().space.tasks.update(id, { state });
            const name = locale().render(TASK_STATES[state].label);
            demo().space.log(id, "florian", locale().render(t`moved this to ${name}`));
        }
    };

    return (
        <Board
            label={locale().render(t.context("title")`Tasks`)}
            onItemMove={(change) => {
                const state = TASK_ORDER.find((each) => each === change.column);
                if (state !== undefined) {
                    move(change.ids, state);
                }
            }}
            onAction={(id) => {
                const task = demo().space.tasks.find(id);
                if (task !== undefined) {
                    demo().open(task);
                }
            }}
            order="sorted"
            xstyle={styles.board}
        >
            <BoardColumnList>
                <For each={TASK_ORDER}>
                    {(state) => (
                        <BoardColumn id={state} label={locale().render(TASK_STATES[state].label)}>
                            <BoardColumnHeader>
                                <StateIcon state={state} />
                                {locale().render(TASK_STATES[state].label)}
                                <BoardColumnCount />
                            </BoardColumnHeader>
                            <BoardColumnContent>
                                <For
                                    each={properties.tasks.filter((task) => task.state === state)}
                                    keyed={(task) => task.id}
                                >
                                    {(task) => (
                                        <BoardItem id={task().id}>
                                            <TaskCard task={task()} />
                                        </BoardItem>
                                    )}
                                </For>
                            </BoardColumnContent>
                        </BoardColumn>
                    )}
                </For>
            </BoardColumnList>
        </Board>
    );
}

/** Draw a task on its card: its key and assignee, its title, then its priority and project. */
function TaskCard(properties: { readonly task: Task }) {
    const locale = useLocale();

    return (
        <span {...style.attrs(text.sm, styles.card)}>
            <span {...style.attrs(part.quiet, styles.meta)}>
                {properties.task.id}
                <ContactFace id={properties.task.assignee} />
            </span>
            <span {...style.attrs(styles.title)}>{properties.task.title}</span>
            <span {...style.attrs(part.quiet, styles.project)}>
                <PriorityIcon priority={properties.task.priority} />
                <TopicIcon topic={properties.task.project} />
                {locale().render(TOPICS[properties.task.project].label)}
            </span>
        </span>
    );
}

/** The styles of the rows, the cards and the filters. */
const styles = style.create({
    board: { flexGrow: 1, minHeight: 0, padding: space[2] },
    card: { display: "grid", gap: space[2] },
    title: { fontWeight: weight.medium },
    meta: { alignItems: "center", display: "flex", justifyContent: "space-between" },
    // line the titles up, whatever the key
    key: { fontVariantNumeric: "tabular-nums", minInlineSize: "3.75rem" },
    due: { fontVariantNumeric: "tabular-nums" },
    project: { alignItems: "center", display: "inline-flex", gap: space[2] },
    filters: {
        display: "flex",
        flexWrap: "wrap",
        gap: space[2],
        paddingBlockEnd: space[1],
        paddingInline: space[4],
    },
    filter: {
        alignItems: "center",
        backgroundColor: color.muted,
        borderRadius: radius[3],
        display: "inline-flex",
        gap: space[2],
        paddingInlineStart: space[2],
    },
});
