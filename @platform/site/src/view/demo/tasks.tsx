import { t } from "@destack/locale";
import * as style from "@destack/style";
import { space } from "@destack/theme/tokens.stylex";
import { text } from "@destack/theme/text";
import {
    Board,
    BoardColumn,
    BoardColumnContent,
    BoardColumnCount,
    BoardColumnHeader,
    BoardColumnList,
    BoardItem,
} from "@destack/ui/board";
import { For, Show, useLocale } from "@destack/view";
import { useDemo } from "./demo";
import { AppFrame, type AppView } from "./frame";
import { type Task, TASK_ORDER, TASK_STATES } from "./object";
import { ContactFace, ObjectRow, part, RowGroup, RowList, StateIcon } from "./part";

/** The views of your tasks. */
const VIEWS: readonly AppView[] = [
    { name: "list", icon: "list", title: t.context("title")`All tasks` },
    { name: "board", icon: "square-kanban", title: t.context("title")`Board` },
    { name: "own", icon: "circle-user", title: t.context("title")`My tasks` },
];

/** Draw Tasks: your tasks as a list by state, as a board, or yours alone. */
export function Tasks() {
    // read the tasks of the view
    const demo = useDemo();
    const isBoard = () => demo().view() === "board";

    // keep yours in your own view
    const tasks = () =>
        demo()
            .space.tasks.all()
            .filter(({ assignee }) => demo().view() !== "own" || assignee === "florian");

    return (
        <AppFrame
            views={VIEWS}
            create={{ label: t.context("action")`New task`, run: () => demo().create("task") }}
            types={["task"]}
        >
            <Show when={isBoard()} fallback={<TaskList tasks={tasks()} />}>
                <TaskBoard />
            </Show>
        </AppFrame>
    );
}

/** Draw tasks as rows, grouped by state. */
export function TaskList(properties: { readonly tasks: readonly Task[] }) {
    return (
        <RowList>
            <For each={TASK_ORDER}>
                {(state) => (
                    <TaskGroup
                        state={state}
                        tasks={properties.tasks.filter((task) => task.state === state)}
                    />
                )}
            </For>
        </RowList>
    );
}

/** Draw the tasks of a state under its name, nothing for none. */
function TaskGroup(properties: { readonly state: Task["state"]; readonly tasks: readonly Task[] }) {
    const locale = useLocale();

    return (
        <Show when={properties.tasks.length > 0}>
            <RowGroup icon={<StateIcon state={properties.state} />} count={properties.tasks.length}>
                {locale().render(TASK_STATES[properties.state].label)}
            </RowGroup>
            <For each={properties.tasks} keyed={(task) => task.id}>
                {(task) => <TaskRow task={task()} />}
            </For>
        </Show>
    );
}

/** Draw a task as a row: its state, key, title, due day and assignee. */
export function TaskRow(properties: { readonly task: Task }) {
    const locale = useLocale();

    return (
        <ObjectRow object={properties.task}>
            <StateIcon state={properties.task.state} />
            <span {...style.attrs(text.xs, part.quiet, part.fixed, part.wide)}>
                {properties.task.id}
            </span>
            <span {...style.attrs(part.line, part.grow)}>
                <span data-note="name">{properties.task.title}</span>
            </span>
            <span {...style.attrs(text.xs, part.quiet, part.fixed)}>
                {locale().plainDate(properties.task.due, { month: "short", day: "numeric" })}
            </span>
            <ContactFace id={properties.task.assignee} />
        </ObjectRow>
    );
}

/** Draw the tasks as cards in a column for each state, which you drag between them. */
function TaskBoard() {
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
                                    each={demo()
                                        .space.tasks.all()
                                        .filter((task) => task.state === state)}
                                    keyed={(task) => task.id}
                                >
                                    {(task) => (
                                        <BoardItem id={task().id}>
                                            <span {...style.attrs(text.sm, styles.card)}>
                                                {task().title}
                                                <span {...style.attrs(styles.meta)}>
                                                    <span {...style.attrs(text.xs, part.quiet)}>
                                                        {task().id}
                                                    </span>
                                                    <ContactFace id={task().assignee} />
                                                </span>
                                            </span>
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

/** The styles of the board. */
const styles = style.create({
    board: { flexGrow: 1, minHeight: 0, padding: space[2] },
    card: { display: "grid", gap: space[2] },
    meta: { alignItems: "center", display: "flex", justifyContent: "space-between" },
});
