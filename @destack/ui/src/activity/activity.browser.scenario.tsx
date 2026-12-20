import { argument, plural, t } from "@destack/locale";
import { defineObject, field, type Revision } from "@destack/object";
import { defineScenario } from "@destack/scenario";
import { Scope } from "@destack/sync";
import { createSignal, For, type JSX, Show, useEnvironment, useLocale } from "@destack/view";
import { Button } from "../button/index.ts";
import { Icon } from "../icon/index.ts";
import { viewInteraction } from "@destack/view/scenario";
import { RelativeTime } from "../relative-time/index.ts";
import {
    Activity,
    ActivityActor,
    ActivityBadge,
    ActivityBody,
    ActivityChange,
    ActivityChangeIcon,
    ActivityItem,
    ActivityLine,
    ActivityTime,
} from "./activity.tsx";

/** The most lines a session shows before it folds the rest. */
const FOLD = 3;

/** One hour in milliseconds. */
const HOUR = 3_600_000;

/** A task whose changes the history draws. */
const task = defineObject(
    {
        name: "task",
        plural: "tasks",
        title: t`${plural(argument("count"), { one: "task", other: "tasks" })}`,
        scope: Scope.universe.id,
        fields: {
            /** What the task is. */
            title: field.string().labeled(t.context("label")`title`),
            /** How far the task is. */
            status: field
                .state({
                    initial: "todo",
                    final: ["done"],
                    states: {
                        todo: {
                            title: t.context("option")`Todo`,
                            icon: "circle-dashed",
                            color: "gray",
                        },
                        doing: {
                            title: t.context("option")`Doing`,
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
                        start: { from: ["todo"], to: "doing", permission: "write" },
                        finish: { from: ["todo", "doing"], to: "done", permission: "write" },
                    },
                })
                .labeled(t.context("label")`status`),
            /** How many points the task takes. */
            estimate: field
                .number()
                .optional()
                .labeled(t.context("label")`estimate`),
            /** What the task asks for, in short. */
            summary: field
                .string()
                .optional()
                .labeled(t.context("label")`summary`),
            /** When the task is due. */
            dueOn: field
                .date()
                .optional()
                .labeled(t.context("label")`due`),
        },
    },
    (method) => ({ create: method.create(), update: method.update() }),
);

/** One session on the task: what it changed, and its time. */
type Session = Pick<Revision, "kind" | "edition" | "fields" | "texts" | "share" | "endedAt">;

/** Grace's and Ada's sessions on a task, newest first. */
function sessions(now: number): { readonly by: string; readonly revision: Session }[] {
    // write each session's net change at its time
    const revision = (
        hours: number,
        kind: Revision["kind"],
        fields: Revision["fields"],
    ): Session => ({
        kind,
        edition: task.edition,
        fields,
        texts: [],
        share: null,
        endedAt: now - hours * HOUR,
    });

    return [
        {
            by: "Grace",
            revision: revision(1, "update", { status: { before: "doing", after: "done" } }),
        },
        {
            by: "Ada",
            revision: revision(5, "update", {
                title: { before: "Price the plans", after: "Price the annual plan" },
                dueOn: { before: null, after: "2026-12-18" },
                estimate: { before: null, after: 3 },
                summary: { before: "Draft prices", after: null },
            }),
        },
        {
            by: "Grace",
            revision: revision(26, "update", { status: { before: "todo", after: "doing" } }),
        },
        { by: "Ada", revision: revision(50, "create", {}) },
    ];
}

/** A task's history: each person's session with the values it changed. */
export const activityRevisions = defineScenario({
    of: Activity,
    interaction: viewInteraction,
    name: "revisions",
    layout: "padded",
    render: () => {
        const { clock } = useEnvironment();

        return (
            <Activity aria-label="History">
                <For each={sessions(clock.now())}>
                    {(session) => <SessionLines by={session.by} revision={session.revision} />}
                </For>
            </Activity>
        );
    },
    then: [
        {
            texts: { css: "[data-slot=activity-change]" },
            is: [
                "changed status from Doing to Done",
                "changed title from Price the plans to Price the annual plan",
                "set estimate to 3",
                "changed status from Todo to Doing",
                "created task",
            ],
        },
    ],
});

/** Render one session's changes, each a sentence, folding past the first few. */
function SessionLines(properties: {
    readonly by: string;
    readonly revision: Session;
}): JSX.Element {
    // show every line once opened, else the first few
    const locale = useLocale();
    const [isOpen, setOpen] = createSignal(false);
    const lines = () => task.lines(properties.revision, {});
    const isFolded = () => !isOpen() && lines().length > FOLD;
    const shown = () => (isFolded() ? lines().slice(0, FOLD - 1) : lines());

    return (
        <>
            <For each={shown()}>
                {(line) => (
                    <ActivityItem condensed>
                        <ActivityBadge>
                            <ActivityChangeIcon object={task} line={line} properties={{}} />
                        </ActivityBadge>
                        <ActivityBody>
                            <ActivityLine>
                                <ActivityActor>{properties.by}</ActivityActor>
                                <ActivityChange object={task} line={line} properties={{}} />
                                <ActivityTime>
                                    <RelativeTime value={properties.revision.endedAt} />
                                </ActivityTime>
                            </ActivityLine>
                        </ActivityBody>
                    </ActivityItem>
                )}
            </For>
            <Show when={isFolded()}>
                <ActivityItem condensed>
                    <ActivityBadge>
                        <Icon icon="ellipsis" />
                    </ActivityBadge>
                    <ActivityBody>
                        <ActivityLine>
                            <Button variant="link" onClick={() => setOpen(true)}>
                                {locale().render(
                                    t`${plural(lines().length - FOLD + 1, { one: "# more change", other: "# more changes" })}`,
                                )}
                            </Button>
                        </ActivityLine>
                    </ActivityBody>
                </ActivityItem>
            </Show>
        </>
    );
}
