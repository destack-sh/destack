import { argument, plural, t } from "@destack/locale";
import { defineAction, field, ObjectError, ActionInput } from "@destack/object";
import { defineScenario } from "@destack/scenario";
import { viewInteraction } from "@destack/view/scenario";
import { schema, type JsonObject } from "@destack/schema";
import { createSignal, For, type JSX, onCleanup, useActions } from "@destack/view";
import * as style from "@destack/style";
import { FieldGroup, FieldSizeContext } from "../field/index.ts";
import { Button } from "../button/index.ts";
import { DropdownMenu, DropdownMenuContent, DropdownMenuTrigger } from "../dropdown-menu/index.ts";
import { MenuAction } from "./action-menu.tsx";
import { Cluster } from "../cluster/index.ts";
import { Stack } from "../stack/index.ts";
import { Toaster } from "../toast/index.ts";
import { ActionButton } from "./action-button.tsx";
import { ActionDialog } from "./action-dialog.tsx";
import { ValueInput } from "../value-field/index.ts";
import { ActionInputField } from "./action-input-field.tsx";
import { ActionSelect } from "./action-select.tsx";

/** The people a task is assigned to. */
const PEOPLE = [
    { name: "Ada Lovelace", icon: { emoji: "🧮" } },
    { name: "Grace Hopper", icon: { emoji: "⚓" } },
    { name: "Radia Perlman", icon: { emoji: "🌳" } },
];

/** The statuses of a task, each with its icon and color. */
const STATUSES = [
    { value: "Backlog", title: "Backlog", icon: { icon: "circle-dashed" }, color: "gray" },
    { value: "Todo", title: "Todo", icon: { icon: "circle" }, color: "gray" },
    { value: "Doing", title: "Doing", icon: { icon: "contrast" }, color: "yellow" },
    { value: "Done", title: "Done", icon: { icon: "circle-check" }, color: "green" },
] as const;

/** Change the task's status. */
const changeStatus = defineAction({
    name: "change-status",
    title: t.context("action")`Change status`,
    icon: "circle",
    keybinding: "s",
    input: {
        status: field
            .enum(["Backlog", "Todo", "Doing", "Done"])
            .labeled(t.context("label")`status`),
    },
});

/** Assign the task to a person. */
const assign = defineAction({
    name: "assign",
    title: t.context("action")`Assign`,
    icon: "circle",
    keybinding: "a",
    input: { person: field.string(schema.string()).labeled(t.context("label")`person`) },
});

/** Plan the task. */
const plan = defineAction({
    name: "plan",
    title: t.context("action")`Plan`,
    icon: "circle",
    keybinding: "p",
    input: {
        title: field.string(schema.string()).labeled(t.context("label")`title`),
        status: field.enum(["Backlog", "Todo", "Doing"]).labeled(t.context("label")`status`),
        points: field.integer().labeled(t.context("label")`points`),
        due: field.time().labeled(t.context("label")`due`),
        isUrgent: field.boolean().labeled(t.context("label")`urgent`),
    },
});

/** Star the task. */
const star = defineAction({
    name: "task.star",
    title: t.context("action")`Star`,
    icon: "circle",
    keybinding: "b",
});

/** Postpone the task. */
const postpone = defineAction({
    name: "task.postpone",
    title: t.context("action")`Postpone`,
    icon: "circle",
    summary: t`Postpone by ${plural(argument("days"), { one: "# day", other: "# days" })}`,
    input: { days: field.integer().labeled(t.context("label")`days`) },
});

/** Publish the task, which its space refuses. */
const publish = defineAction({
    name: "publish",
    title: t.context("action")`Publish`,
    icon: "circle",
});

/** Remove the task. */
const remove = defineAction({
    name: "remove",
    title: t.context("action")`Delete`,
    icon: "circle",
    keybinding: "delete",
    isDestructive: true,
});

/** Render a task's status and person, each picked beside its button. */
function TaskProperties(): JSX.Element {
    // keep the status and the person
    const [status, setStatus] = createSignal("Doing");
    const [person, setPerson] = createSignal<string | undefined>(undefined);
    const actions = useActions();
    onCleanup(
        actions.handle(changeStatus, {
            choices: () => STATUSES,
            current: () => [status()],
            run: ({ values }) => void setStatus(values.status),
        }),
    );
    onCleanup(
        actions.handle(assign, {
            choices: () => PEOPLE.map(({ name, icon }) => ({ value: name, title: name, icon })),
            current: () => {
                const current = person();

                return current === undefined ? [] : [current];
            },
            run: ({ values }) => void setPerson(values.person),
        }),
    );

    return (
        <Cluster>
            <ActionSelect action={changeStatus} />
            <ActionSelect action={assign} variant="outline" placeholder="Assignee" />
            <ActionDialog />
        </Cluster>
    );
}

/** A task's status and person, each shown on the button that picks another. */
export const actionSelectStatusAndPerson = defineScenario({
    of: ActionSelect,
    name: "statusAndPerson",
    render: () => <TaskProperties />,
});

/** Render a task's actions as buttons, reporting what each did. */
function TaskActions(): JSX.Element {
    // report what each action did
    const [done, setDone] = createSignal("Press a button, or its keys");
    const actions = useActions();
    onCleanup(
        actions.handle(assign, {
            choices: () => PEOPLE.map(({ name, icon }) => ({ value: name, title: name, icon })),
            run: ({ values }) => void setDone(`Assigned to ${values.person}`),
        }),
    );
    onCleanup(
        actions.handle(changeStatus, {
            choices: () => STATUSES,
            run: ({ values }) => void setDone(`Moved to ${values.status}`),
        }),
    );
    onCleanup(
        actions.handle(plan, {
            run: ({ values }) => void setDone(`Planned ${values.title}, ${values.points} points`),
        }),
    );
    const [isStarred, setStarred] = createSignal(false);
    onCleanup(actions.handle(star, { isOn: isStarred, run: () => void setStarred((is) => !is) }));
    onCleanup(
        actions.handle(postpone, {
            run: ({ values }) => void setDone(`Postponed by ${values.days} days`),
        }),
    );
    onCleanup(
        actions.handle(publish, {
            run: () => {
                throw ObjectError.of(
                    "OBJECT_BLOCKED",
                    "cannot publish the task: its launch is over",
                );
            },
        }),
    );
    onCleanup(actions.handle(remove, { run: () => void setDone("Deleted") }));

    return (
        <Stack>
            <Cluster>
                <ActionButton action={assign} variant="outline" />
                <ActionButton action={changeStatus} variant="outline" />
                <ActionButton action={plan} variant="outline" icon="calendar" />
                <ActionButton action={assign} given={{ person: "Ada Lovelace" }} variant="outline">
                    Assign to Ada
                </ActionButton>
                <ActionButton action={publish} variant="outline" />
                <ActionButton action={star} icon="star" isIconOnly variant="ghost" />
                <DropdownMenu>
                    <DropdownMenuTrigger
                        render={(attributes) => <Button {...attributes} variant="outline" />}
                    >
                        More
                    </DropdownMenuTrigger>
                    <DropdownMenuContent>
                        <MenuAction action={star} />
                        <MenuAction action={changeStatus} />
                        <MenuAction action={assign} />
                        <MenuAction action={postpone} given={{ days: 3 }} />
                        <MenuAction action={remove} />
                    </DropdownMenuContent>
                </DropdownMenu>
                <ActionButton action={remove} icon="trash" isIconOnly variant="ghost" />
            </Cluster>
            <output>{done()}</output>
            <ActionDialog />
        </Stack>
    );
}

/** A task's actions as buttons with their keys, asking for a person or a plan. */
export const actionButtonTask = defineScenario({
    of: ActionButton,
    name: "task",
    render: () => (
        <Toaster>
            <TaskActions />
        </Toaster>
    ),
});

/** A refused publish. */
export const actionButtonRefused = defineScenario({
    of: ActionButton,
    interaction: viewInteraction,
    name: "refused",
    from: actionButtonTask,
    parameters: {},
    when: [{ click: { role: "button", name: "Publish" } }],
    then: [
        { texts: { css: "[data-slot=toast-title]" }, is: ["“Publish” did not work"] },
        {
            texts: { css: "[data-slot=toast-description]" },
            is: ["Not possible in the current state."],
        },
    ],
});

/** The styles of the property panel. */
const styles = style.create({
    panel: {
        width: "100%",
        maxWidth: "20rem",
    },
});

/** A button's properties, each in a row of its name and its field. */
export const actionInputFieldButton = defineScenario({
    of: ActionInputField,
    name: "button",
    layout: "padded",
    render: () => <ButtonProperties />,
});

/** Render a panel of a button's properties, each as its action input's field. */
function ButtonProperties(): JSX.Element {
    // read the button's declared properties as inputs, and store what a person gives
    const inputs = Object.entries(Button.properties).flatMap(([name, definition]) =>
        definition === undefined ? [] : [ActionInput.of(name, definition)],
    );
    const [values, setValues] = createSignal<JsonObject>({
        variant: "default",
        size: "default",
        loading: false,
    });

    return (
        <FieldSizeContext value="sm">
            <FieldGroup role="group" aria-label="Button" xstyle={styles.panel}>
                <For each={inputs}>
                    {(input) => (
                        <ActionInputField
                            input={input}
                            orientation="horizontal"
                            value={values()[input.name]}
                            onValueChange={(value) =>
                                setValues((current) => ({
                                    ...current,
                                    [input.name]: value ?? null,
                                }))
                            }
                        >
                            {(given) => <ValueInput {...given} type={input.type} />}
                        </ActionInputField>
                    )}
                </For>
            </FieldGroup>
        </FieldSizeContext>
    );
}
