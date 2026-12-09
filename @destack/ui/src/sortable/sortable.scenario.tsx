import * as style from "@destack/style";
import { t } from "@destack/locale";
import { defineScenario } from "@destack/scenario";
import { space } from "@destack/theme/tokens.stylex";
import { createSignal, For } from "@destack/view";
import { VirtualList, VirtualListItems } from "../virtual-list/index.ts";
import {
    Sortable,
    SortableContainer,
    SortableHandle,
    SortableItem,
    SortableMove,
} from "./sortable.tsx";
import { viewInteraction } from "@destack/view/scenario";

/** The height of a long list's row, in pixels. */
const ROW_HEIGHT = 36;

/** The styles of a long list. */
const styles = style.create({
    frame: {
        width: "20rem",
        maxWidth: "100%",
    },
    list: {
        height: "18rem",
    },
    row: {
        display: "flex",
        alignItems: "center",
        gap: space[2],
        height: `${String(ROW_HEIGHT)}px`,
    },
});

/** A thousand tasks to order. */
const TASKS = Array.from({ length: 1000 }, (_, index) => `Task ${String(index + 1)}`);

/** A checklist whose steps a drag or the keyboard reorders. */
export const sortableChecklist = defineScenario({
    of: Sortable,
    name: "checklist",
    description: t`A checklist whose steps a drag or the keyboard reorders, the owner placing each moved step between its new neighbours.`,
    render: (properties) => {
        const [steps, setSteps] = createSignal(["Pack", "Check in", "Board"]);

        return (
            <Sortable
                {...properties}
                onMove={(move) => {
                    // place the step after the one it lands after
                    const rest = steps().filter((step) => step !== move.id);
                    const index = move.previous === undefined ? 0 : rest.indexOf(move.previous) + 1;
                    setSteps([...rest.slice(0, index), move.id, ...rest.slice(index)]);
                }}
            >
                <SortableContainer id="steps" label="Steps">
                    <For each={steps()}>
                        {(step) => (
                            <SortableItem id={step}>
                                <SortableHandle /> {step}
                            </SortableItem>
                        )}
                    </For>
                </SortableContainer>
            </Sortable>
        );
    },
    when: [
        {
            set: {
                nesting: false,
            },
        },
    ],
});

/** A checklist whose steps stay in their order. */
export const sortableChecklistFixed = defineScenario({
    of: Sortable,
    name: "checklistFixed",
    description: t`A checklist whose steps stay in their order.`,
    render: () => {
        const [steps, setSteps] = createSignal(["Pack", "Check in", "Board"]);

        return (
            <Sortable
                onMove={(move) => {
                    // place the step after the one it lands after
                    const rest = steps().filter((step) => step !== move.id);
                    const index = move.previous === undefined ? 0 : rest.indexOf(move.previous) + 1;
                    setSteps([...rest.slice(0, index), move.id, ...rest.slice(index)]);
                }}
            >
                <SortableContainer id="steps" label="Steps">
                    <For each={steps()}>
                        {(step) => (
                            <SortableItem id={step} disabled>
                                <SortableHandle /> {step}
                            </SortableItem>
                        )}
                    </For>
                </SortableContainer>
            </Sortable>
        );
    },
});

/** A board of two columns whose cards move within and between the columns. */
export const sortableBoard = defineScenario({
    of: Sortable,
    name: "board",
    description: t`A board of two columns whose cards move within and between the columns.`,
    render: () => (
        <Sortable onMove={() => undefined}>
            <SortableContainer id="todo" label="To do">
                <SortableItem id="draft">
                    <SortableHandle /> Draft the post
                </SortableItem>
                <SortableItem id="review">
                    <SortableHandle /> Review the post
                </SortableItem>
            </SortableContainer>
            <SortableContainer id="done" label="Done">
                <SortableItem id="outline">
                    <SortableHandle /> Outline the post
                </SortableItem>
            </SortableContainer>
        </Sortable>
    ),
});

/** A thousand tasks in a virtual list that mounts only those in view, ordered by drags and keys. */
export const sortableLongList = defineScenario({
    of: Sortable,
    name: "longList",
    description: t`A thousand tasks in a virtual list whose rows mount only in view, reordered by drags and keys.`,
    render: () => {
        // follow the tasks' order
        const [tasks, setTasks] = createSignal(TASKS);

        return (
            <Sortable
                xstyle={styles.frame}
                onMove={(move) =>
                    setTasks((current) =>
                        SortableMove.place(current, move.id, move, (task) => task),
                    )
                }
            >
                <SortableContainer id="tasks" label="Tasks">
                    <VirtualList role="list" aria-label="Tasks" xstyle={styles.list}>
                        <VirtualListItems
                            each={tasks()}
                            estimateSize={() => ROW_HEIGHT}
                            itemKey={(task) => task}
                            itemProperties={(_, index) => ({
                                role: "listitem",
                                "aria-posinset": index + 1,
                                "aria-setsize": tasks().length,
                            })}
                        >
                            {(task) => (
                                <SortableItem id={task} xstyle={styles.row}>
                                    <SortableHandle /> {task}
                                </SortableItem>
                            )}
                        </VirtualListItems>
                    </VirtualList>
                </SortableContainer>
            </Sortable>
        );
    },
});

/** A trip's steps, their list laid out on its own. */
export const sortableContainerDefault = defineScenario({
    of: SortableContainer,
    name: "default",
    description: t`A trip's steps, their list laid out on its own.`,
    render: (properties) => (
        <Sortable>
            <SortableContainer id="steps" label="Steps" {...properties}>
                <For each={["Pack", "Check in", "Board"]}>
                    {(step) => (
                        <SortableItem id={step}>
                            <SortableHandle /> {step}
                        </SortableItem>
                    )}
                </For>
            </SortableContainer>
        </Sortable>
    ),
});

/** Reorder an item with the keyboard. */
export const sortableReorderWithKeys = defineScenario({
    of: Sortable,
    interaction: viewInteraction,
    name: "reorderWithKeys",
    description: t`Lift an item from its handle with Space, move it down with the arrow keys and drop it with Space, announcing each step.`,
    from: sortableChecklist,
    parameters: {},
    when: [
        {
            focus: { role: "button", name: "Move", nth: 0 },
            then: [
                { texts: { css: "[data-slot=sortable-item]" }, is: ["Pack", "Check in", "Board"] },
                { text: { role: "status" }, is: "" },
            ],
        },
        {
            press: " ",
            then: [
                { texts: { css: "[data-slot=sortable-item]" }, is: ["Pack", "Check in", "Board"] },
                {
                    text: { role: "status" },
                    is: "Picked up Pack, position 1 of 3 in Steps.",
                },
            ],
        },
        {
            press: "ArrowDown",
            then: [
                { texts: { css: "[data-slot=sortable-item]" }, is: ["Pack", "Check in", "Board"] },
                {
                    text: { role: "status" },
                    is: "Pack moved to position 2 of 3 in Steps.",
                },
            ],
        },
        {
            press: "ArrowDown",
            then: [
                { texts: { css: "[data-slot=sortable-item]" }, is: ["Pack", "Check in", "Board"] },
                {
                    text: { role: "status" },
                    is: "Pack moved to position 3 of 3 in Steps.",
                },
            ],
        },
        {
            press: " ",
            then: [
                { texts: { css: "[data-slot=sortable-item]" }, is: ["Check in", "Board", "Pack"] },
                {
                    text: { role: "status" },
                    is: "Pack dropped at position 3 of 3 in Steps.",
                },
            ],
        },
    ],
});

/** Put a lifted item back with Escape. */
export const sortableCancelWithEscape = defineScenario({
    of: Sortable,
    interaction: viewInteraction,
    name: "cancelWithEscape",
    description: t`Lift an item with Enter, move it up and put it back where it was with Escape.`,
    from: sortableChecklist,
    parameters: {},
    when: [
        {
            focus: { role: "button", name: "Move", nth: 1 },
            then: [
                { texts: { css: "[data-slot=sortable-item]" }, is: ["Pack", "Check in", "Board"] },
                { count: { css: "[data-slot=sortable-item][data-dragging]" }, is: 0 },
                { text: { role: "status" }, is: "" },
            ],
        },
        {
            press: "Enter",
            then: [
                { texts: { css: "[data-slot=sortable-item]" }, is: ["Pack", "Check in", "Board"] },
                { count: { css: "[data-slot=sortable-item][data-dragging]" }, is: 1 },
                {
                    text: { role: "status" },
                    is: "Picked up Check in, position 2 of 3 in Steps.",
                },
            ],
        },
        {
            press: "ArrowUp",
            then: [
                { texts: { css: "[data-slot=sortable-item]" }, is: ["Pack", "Check in", "Board"] },
                { count: { css: "[data-slot=sortable-item][data-dragging]" }, is: 1 },
                {
                    text: { role: "status" },
                    is: "Check in moved to position 1 of 3 in Steps.",
                },
            ],
        },
        {
            press: "Escape",
            then: [
                { texts: { css: "[data-slot=sortable-item]" }, is: ["Pack", "Check in", "Board"] },
                { count: { css: "[data-slot=sortable-item][data-dragging]" }, is: 0 },
                {
                    text: { role: "status" },
                    is: "Moving Check in was cancelled. It returned to position 2 of 3 in Steps.",
                },
            ],
        },
    ],
});

/** Move a card to the next column with the keyboard. */
export const sortableMoveAcrossColumns = defineScenario({
    of: Sortable,
    interaction: viewInteraction,
    name: "moveAcrossColumns",
    description: t`Move a lifted card into the column beside its own with the cross arrow key.`,
    from: sortableBoard,
    parameters: {},
    when: [
        {
            focus: { role: "button", name: "Move", nth: 1 },
            then: [{ text: { role: "status" }, is: "" }],
        },
        {
            press: " ",
            then: [
                {
                    text: { role: "status" },
                    is: "Picked up Review the post, position 2 of 2 in To do.",
                },
            ],
        },
        {
            press: "ArrowRight",
            then: [
                {
                    text: { role: "status" },
                    is: "Review the post moved to position 2 of 2 in Done.",
                },
            ],
        },
    ],
});

/** Step a lifted item past the rows a virtual list mounts, which scrolls along with it. */
export const sortableStepPastWindow = defineScenario({
    of: Sortable,
    interaction: viewInteraction,
    name: "stepPastWindow",
    description: t`Lift the first of a thousand tasks and step it past the sixteen rows the list mounts, the list scrolling along.`,
    from: sortableLongList,
    parameters: {},
    when: [
        { focus: { role: "button", name: "Move", nth: 0 } },
        { press: " " },
        { press: "ArrowDown" },
        { press: "ArrowDown" },
        { press: "ArrowDown" },
        { press: "ArrowDown" },
        { press: "ArrowDown" },
        { press: "ArrowDown" },
        { press: "ArrowDown" },
        { press: "ArrowDown" },
        { press: "ArrowDown" },
        { press: "ArrowDown" },
        { press: "ArrowDown" },
        { press: "ArrowDown" },
        { press: "ArrowDown" },
        { press: "ArrowDown" },
        { press: "ArrowDown" },
        { press: "ArrowDown" },
        {
            wait: 50,
        },
        {
            press: " ",
        },
    ],
});

/** Cancel a lifted item stepped past the rows in view, the list scrolling back to it. */
export const sortableCancelPastWindow = defineScenario({
    of: Sortable,
    interaction: viewInteraction,
    name: "cancelPastWindow",
    description: t`Lift the first of a thousand tasks, step it past the rows the list mounts, and cancel with Escape.`,
    from: sortableLongList,
    parameters: {},
    when: [
        { focus: { role: "button", name: "Move", nth: 0 } },
        { press: " " },
        { press: "ArrowDown" },
        { press: "ArrowDown" },
        { press: "ArrowDown" },
        { press: "ArrowDown" },
        { press: "ArrowDown" },
        { press: "ArrowDown" },
        { press: "ArrowDown" },
        { press: "ArrowDown" },
        { press: "ArrowDown" },
        { press: "ArrowDown" },
        { press: "ArrowDown" },
        { press: "ArrowDown" },
        { press: "ArrowDown" },
        { press: "ArrowDown" },
        { press: "ArrowDown" },
        { press: "ArrowDown" },
        { press: "Escape" },
        {
            wait: 50,
        },
    ],
});

/** Drag an item by pointer while the list scrolls under it, the item staying mounted. */
export const sortableDragPastWindow = defineScenario({
    of: Sortable,
    interaction: viewInteraction,
    name: "dragPastWindow",
    description: t`Press the first of a thousand tasks, wheel the list a hundred rows on, and drop it there.`,
    from: sortableLongList,
    parameters: {},
    when: [
        { pointerMove: { role: "button", name: "Move", nth: 0 } },
        { pointerDown: {} },
        { pointerMove: { css: "[data-slot=sortable-item]", nth: 3 }, position: { x: 8, y: 27 } },
        { wheel: { deltaY: 3600 } },
        {
            wait: 100,
        },
        {
            pointerUp: {},
        },
    ],
});
