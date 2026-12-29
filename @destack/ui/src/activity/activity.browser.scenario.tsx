import { anyone, Contact, principal, Role } from "@destack/access";
import { argument, plural, t } from "@destack/locale";
import { defineObject, field, type Revision } from "@destack/object";
import { defineScenario } from "@destack/scenario";
import { Hours, schema } from "@destack/schema";
import { Scope } from "@destack/sync";
import { createSignal, For, type JSX, Show, useEnvironment, useLocale } from "@destack/view";
import { Icon } from "../icon/index.ts";
import { viewInteraction } from "@destack/view/scenario";
import { RelativeTime } from "../relative-time/index.ts";
import { Avatar, AvatarFallback } from "../avatar/index.ts";
import {
    Activity,
    ActivityActor,
    ActivityBadge,
    ActivityBody,
    ActivityChange,
    ActivityItem,
    ActivityLine,
    ActivityMore,
    ActivityTime,
} from "./activity.tsx";

/** The most lines a session shows before it folds the rest. */
const FOLD = 3;

/** One hour in milliseconds. */
const HOUR = 3_600_000;

/** The hours of a working week. */
const WORK: Hours = { days: [1, 2, 3, 4, 5], from: "09:00", to: "17:00" };

/** An hour late on Mondays. */
const LATE: Hours = { days: [1], from: "18:00", to: "19:00" };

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
            /** When people work on it each week. */
            hours: field
                .json(schema.array(Hours))
                .default([])
                .labeled(t.context("label")`hours`),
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
type Session = Pick<
    Revision,
    "kind" | "caller" | "edition" | "fields" | "texts" | "share" | "endedAt"
>;

/** The people writing the task's history, by name. */
const PEOPLE = {
    Grace: principal.user.reference("universe", "user-01996ab0-0000-7000-8000-000000000100"),
    Ada: principal.user.reference("universe", "user-01996ab0-0000-7000-8000-000000000101"),
};

/** Grace's and Ada's sessions on a task, newest first. */
function sessions(now: number): { readonly by: string; readonly revision: Session }[] {
    // write each session's net change at its time, called by its writer
    const session = (
        by: keyof typeof PEOPLE,
        hours: number,
        kind: Revision["kind"],
        fields: Revision["fields"],
        share: Revision["share"] = null,
    ) => ({
        by,
        revision: {
            kind,
            caller: PEOPLE[by],
            edition: task.edition,
            fields,
            texts: [],
            share,
            endedAt: now - hours * HOUR,
        },
    });

    // share with dana's email
    const dana = Contact.subject(Contact.email("dana@example.test"));

    return [
        session("Grace", 1, "update", { status: { before: "doing", after: "done" } }),
        session(
            "Ada",
            2,
            "grant",
            {},
            { subject: PEOPLE.Ada, before: null, after: Role.EDITOR.id },
        ),
        session("Grace", 2, "grant", {}, { subject: dana, before: null, after: Role.COMMENTER.id }),
        session(
            "Grace",
            3,
            "grant",
            {},
            { subject: anyone.reference("*", "*"), before: null, after: Role.VIEWER.id },
        ),
        session(
            "Grace",
            4,
            "grant",
            {},
            { subject: dana, before: Role.COMMENTER.id, after: Role.EDITOR.id },
        ),
        session("Ada", 5, "update", {
            title: { before: "Price the plans", after: "Price the annual plan" },
            dueOn: { before: null, after: "2026-12-18" },
            estimate: { before: null, after: 3 },
            summary: { before: "Draft prices", after: null },
        }),
        session("Grace", 26, "update", { status: { before: "todo", after: "doing" } }),
        session("Ada", 30, "update", { hours: { before: [WORK, LATE], after: [WORK] } }),
        session("Ada", 31, "update", { hours: { before: [WORK], after: [WORK, LATE] } }),
        session("Ada", 50, "create", {}),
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
                "joined as editor",
                "shared with dana@example.test as commenter",
                "shared with anyone with the link as viewer",
                "changed dana@example.test from commenter to editor",
                "changed title from Price the plans to Price the annual plan",
                "set estimate to 3",
                "changed status from Todo to Doing",
                "removed Every week on Monday from 18:00 to 19:00 from hours",
                "added Every week on Monday from 18:00 to 19:00 to hours",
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
                            <Avatar size="xs">
                                <AvatarFallback>
                                    {Avatar.initials(properties.by, "xs")}
                                </AvatarFallback>
                            </Avatar>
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
                            <ActivityMore onClick={() => setOpen(true)}>
                                {locale().render(
                                    t`${plural(lines().length - FOLD + 1, { one: "# more change", other: "# more changes" })}`,
                                )}
                            </ActivityMore>
                        </ActivityLine>
                    </ActivityBody>
                </ActivityItem>
            </Show>
        </>
    );
}
