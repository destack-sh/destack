import { space } from "@destack/account/object";
import { EventFilter, FilterText, Fold, SERIES_FOLDS } from "@destack/event";
import {
    and,
    Condition,
    eq,
    Filter,
    gte,
    type JsonCondition,
    notExists,
    isNull,
    type SelectRecord,
} from "@destack/db";
import type { Cursor, DatabaseConnection } from "@destack/db/database";
import { activity, announcement, subscription } from "@destack/notification/object";
import {
    defineObject,
    field,
    Method,
    type MethodContext,
    type ObjectReconciliation,
    type ObjectType,
    Report,
    controlled,
    SYNCED,
} from "@destack/object";
import type { ObjectStore } from "@destack/object/server";
import {
    Digest,
    type DigestCrypto,
    Duration,
    type Identifier,
    present,
    schema,
} from "@destack/schema";
import { installation } from "@destack/installation/object";
import { ObjectTypeReference, RequestId } from "@destack/sync";
import type { WaitOf } from "@destack/workflow";
import type { Step } from "@destack/workflow/server";
import { ObservabilityError } from "../error/error.ts";
import {
    alert,
    type Alert,
    ALERT_TITLE_LENGTH,
    type AlertLabels,
    AlertLabel,
    firingAlert,
    RESOLVED_RETENTION,
    resolvedAlert,
    respond,
    RULE_TITLE_LENGTH,
} from "./alert.ts";
import { issue, ISSUE_FILTER_FIELDS } from "./issue.ts";
import { Silence, silence } from "./silence.ts";
import { argument, plural, t } from "@destack/locale";

/** The most keys a rule groups by: four, as each key multiplies the alerts one rule can raise. */
const MAX_GROUP_KEYS = 4;

/** The most actions a rule takes on firing: ten, a notice plus a few calls. */
const MAX_ACTIONS = 10;

/** The least time between two alerts of a rule for one subject: half an hour, at most 48 a day. */
const REPEAT_INTERVAL = { minutes: 30 };

/** The narrowest window an events condition reads: a minute. */
const MINUTE_MILLISECONDS = 60_000;

/** How long a space's first unconsumed event waits before its events rules are due: a minute. */
const EVALUATION_MILLISECONDS = MINUTE_MILLISECONDS;

/** How often a rule evaluates at the latest: a minute, as Prometheus and Grafana default to. */
const INTERVAL_MILLISECONDS = MINUTE_MILLISECONDS;

/** The cursor marking a space's events rules due as its events append. */
const EVENTS_CURSOR = "alert-events";

/** The microseconds in a millisecond, between event times and clocks. */
const MICROSECONDS = 1000;

/** The capability of running alert rules' call actions, such as rolling back an installation. */
export const RESPOND_CAPABILITY = "respond";

/** The pending period a rule declares by default: none, firing at the first crossing. */
export const NO_PENDING: Duration = { seconds: 0 };

/** What an events condition with no events in its window does: count as clear, or fire. */
export const NO_DATA = ["ok", "alerting"] as const;

/** The issue changes an issue condition fires on. */
export const ISSUE_CHANGES = ["open", "regress", "escalate"] as const;

/** What fires an alert. */
export const AlertCondition = schema.discriminatedUnion("kind", [
    schema.object({
        /** An issue the filter selects opens, regresses or escalates. */
        kind: schema.literal("issue"),
        /** The issue change. */
        on: schema.enum(ISSUE_CHANGES),
        /** The issues considered, as a filter over their fields, every issue when absent. */
        filter: FilterText.exactOptional(),
    }),
    schema.object({
        /** A fold of the events a filter selects crosses a threshold over a window. */
        kind: schema.literal("events"),
        /** The events type, such as observability's log, span or metric, or object's call. */
        event: ObjectTypeReference,
        /** The events folded, as a filter over their keys, every event when absent. */
        where: FilterText.exactOptional(),
        /** The numeric key folded, needed by every fold but count. */
        measure: schema.string().min(1).exactOptional(),
        /** The fold. */
        fold: schema.enum(SERIES_FOLDS),
        /** The keys whose values each get an alert of their own. */
        group: schema.array(schema.string().min(1)).max(MAX_GROUP_KEYS),
        /** The events the fold is a ratio of. */
        per: schema
            .object({
                /** The events of the denominator, every event of the kind when absent. */
                where: FilterText.exactOptional(),
            })
            .exactOptional(),
        /** The window the fold covers, at least a minute. */
        window: Duration,
        /** Whether the alert fires above or below the threshold; an empty group has no series. */
        comparison: schema.enum(["above", "below"]),
        /** The threshold. */
        threshold: schema.number(),
    }),
]);
/** What fires an alert. */
export type AlertCondition = schema.Infer<typeof AlertCondition>;

/** The methods an alert calls on its installation, which the respond capability grants. */
const InstallationMethod = schema.enum(
    Object.entries(installation.methods)
        .filter(
            ([, method]) =>
                method.mutates &&
                Method.loads(method) &&
                Method.isRouted(method) &&
                method.permission === "apply",
        )
        .map(([name]) => name)
        .filter((name): name is keyof typeof installation.methods =>
            Object.hasOwn(installation.methods, name),
        ),
);

/** What a firing alert does. */
export const AlertAction = schema.discriminatedUnion("kind", [
    schema.object({
        /** Notify the people and endpoints subscribed to the rule. */
        kind: schema.literal("notify"),
    }),
    schema.object({
        /** Call a method of the alert's installation. */
        kind: schema.literal("call"),
        /** The installation method, such as `reconcile`. */
        method: InstallationMethod,
    }),
]);
/** What a firing alert does. */
export type AlertAction = schema.Infer<typeof AlertAction>;

/** The condition its controller decides on each evaluation. */
export const EVALUATE_CONDITION = "evaluate";

/** A rule its controller evaluates against a space's issues and events. */
export const alertRule = defineObject(
    {
        name: "alert-rule",
        plural: "alertRules",
        title: t`${plural(argument("count"), { one: "Alert rule", other: "Alert rules" })}`,
        scope: space,
        fields: {
            /** The principal who last set the condition or actions, whom its calls act as. */
            author: field.subject().caller(),
            /** The rule's title, shown to people. */
            title: field.string(schema.string().min(1).max(RULE_TITLE_LENGTH)),
            /** What fires the rule. */
            condition: field.json(AlertCondition),
            /** What a firing alert does. */
            actions: field.json(schema.array(AlertAction).min(1).max(MAX_ACTIONS)),
            /** The least time between two alerts of the rule for the same subject. */
            interval: field.json(Duration).default(REPEAT_INTERVAL),
            /** How long an events condition stays crossed before its alert fires. */
            pending: field.json(Duration).default(NO_PENDING),
            /** Whether an events condition with an empty window fires, or counts as clear. */
            noData: field.enum(NO_DATA).default("ok"),

            // observed
            /** When the evaluation next changes without new input, absent while none is due. */
            evaluateAt: field.time().optional(),
        },
        attachments: [
            activity.attach({ by: "read" }),
            announcement.attach({ by: "read" }),
            subscription.attach({ by: "read" }),
        ],
        access: {
            permissions: ["read", "write", "manage"],
        },
        traits: [
            controlled({ conditions: [EVALUATE_CONDITION], finalizers: [EVALUATE_CONDITION] }),
        ],
    },
    (method) => ({
        create: method.create("write", {
            fields: ["title", "condition", "actions", "interval", "pending", "noData"],
        }),
        update: method.update("write", {
            fields: ["title", "condition", "actions", "interval", "pending", "noData"],
        }),
        delete: method.delete("manage"),
    }),
);
/** One subject crossing a rule's condition, with the value that crossed. */
interface Crossing {
    /** The subject's key values. */
    readonly labels: AlertLabels;
    /** The digest of the labels. */
    readonly fingerprint: Digest;
    /** The issue an issue condition, or an events condition grouped by issue, crossed for. */
    readonly issue: Identifier<"issue"> | undefined;
    /** The value that crossed. */
    readonly value: number;
    /** What crossed, as people read it. */
    readonly title: string;
}

/** An issue condition. */
type IssueCondition = Extract<AlertCondition, { kind: "issue" }>;

/** An events condition. */
type EventsCondition = Extract<AlertCondition, { kind: "events" }>;

/** The fields a rule's check reads: its scope, condition, pending period and actions. */
type RuleDefinition = Pick<
    SelectRecord<typeof alertRule.table>,
    "condition" | "pending" | "actions"
> & {
    /** The space the rule watches. */
    readonly scope: string;
};

/** A rule a space's alerts fire by, as its row stores it. */
export class AlertRule {
    /** The rule's row. */
    readonly row: SelectRecord<typeof alertRule.table>;

    /** Read a rule from its row. */
    constructor(row: SelectRecord<typeof alertRule.table>) {
        this.row = row;
    }

    /** Read the rule that raised an alert. */
    static async read(
        context: Pick<MethodContext, "read">,
        raised: Pick<Alert, "rule">,
    ): Promise<AlertRule> {
        const row = await context.read(alertRule).findFirst({ where: { id: raised.rule.id } });

        return new AlertRule(present(row, `alert rule ${raised.rule.id}`));
    }

    /** Refuse a rule whose condition has fields, types or folds the space cannot evaluate. */
    static require(rule: RuleDefinition, objects: readonly ObjectType[]): void {
        // require a filter over the issues' fields, firing at once on an issue's change
        const { condition } = rule;
        if (condition.kind === "issue") {
            if (condition.filter !== undefined) {
                Filter.parse(condition.filter, { fields: ISSUE_FILTER_FIELDS });
            }
            if (Duration.milliseconds(rule.pending) > 0) {
                throw ObservabilityError.of(
                    "ISSUE_INVALID",
                    "issue condition is invalid: pending time must be 0",
                );
            }
        }
        // require an events type the space serves, filters over its keys, and a fold it takes
        else {
            AlertRule.#requireEvents(rule, condition, eventsTypeOf(objects, condition.event));
        }
    }

    /** Refuse call actions without the respond capability, or by a writer not managing the rule. */
    static async requireCalls(
        rule: Pick<SelectRecord<typeof alertRule.table>, "scope" | "id" | "actions">,
        writing: Pick<MethodContext, "require" | "enabled">,
    ): Promise<void> {
        // let only a rule's managers have it call installations, where the space enables responses
        if (rule.actions.some((action) => action.kind === "call")) {
            if (!writing.enabled(RESPOND_CAPABILITY)) {
                throw ObservabilityError.of(
                    "RESPOND_CAPABILITY_BLOCKED",
                    `cannot add a call action: needs observability's '${RESPOND_CAPABILITY}' capability`,
                );
            }
            const reference = alertRule.reference(rule.scope, rule.id);
            await writing.require(alertRule.permission("manage"), reference);
        }
    }

    /** Evaluate the rule: retire it once deleted, else advance its alerts and report. */
    async evaluate(reconciliation: ObjectReconciliation<typeof alertRule>): Promise<void> {
        // retire a deleted rule
        const { now, store } = reconciliation;
        const { condition } = this.row;
        if (this.row.deletedAt !== null) {
            await reconciliation.mutate([
                alertRule.call("finalize", {
                    ...alertRule.target(this.row),
                    finalizer: EVALUATE_CONDITION,
                }),
            ]);
        }
        // raise, fire and resolve the alerts of the subjects crossing the condition, and report
        else {
            const crossings =
                condition.kind === "issue"
                    ? await this.#issueCrossings(store.database, condition, now)
                    : await this.#eventCrossings(store, condition, now);
            await this.#advance(reconciliation, crossings);
            await this.#announce(reconciliation);
            await this.#observe(reconciliation, await this.#due(reconciliation, crossings));
        }
    }

    /** Build the cursor over a store's events, marking the touched spaces' events rules due. */
    static cursor(store: ObjectStore): Cursor {
        // read the tables of every events type the store serves
        const tables = store.objects
            .filter((object) => object.storage === "events")
            .map((object) => object.table);

        return {
            name: EVENTS_CURSOR,
            tables,
            batch: EVALUATION_MILLISECONDS,
            take: async () => {
                // read the scopes appended in past the cursor through the log's head
                const { database } = store;
                const now = store.clock.now();
                const after = (await database.log.checkpoint(EVENTS_CURSOR)) ?? 0;
                const { sequence } = await database.log.position();
                const changes = await database.log.range({ tables, after }, sequence);
                const scopes = new Set(
                    changes
                        .filter((change) => change.operation === "insert")
                        .map((change) => change.scope),
                );

                // mark each scope's events rules not due by now due now
                for (const scope of scopes) {
                    await AlertRule.#markDue(store, scope, now);
                }

                // move past the appends, holding no changes back
                await database.log.advance({ name: EVENTS_CURSOR, tables }, sequence, now);
            },
        };
    }

    /** Mark a space's events rules due now, leaving those due already. */
    static async #markDue(store: ObjectStore, scope: string, now: number): Promise<void> {
        // read the space's live events rules not due by now
        const rows = await store.database
            .select()
            .from(alertRule.table)
            .where(and(alertRule.inScope(scope), isNull(alertRule.table.deletedAt)));
        const waiting = rows.filter(
            (row) =>
                row.condition.kind === "events" &&
                (row.evaluateAt === null || row.evaluateAt > now),
        );

        // mark them due now
        if (waiting.length > 0) {
            const calls = waiting.map((row) =>
                Report.call(alertRule, row, { fields: { evaluateAt: now } }, EVALUATE_CONDITION),
            );
            await store.mutate(
                store.as(alertRule, now),
                { id: RequestId.create(store.environment), calls },
                { scope },
            );
        }
    }

    /** Read when the rule next evaluates, within the interval at the latest. */
    async #due(
        reconciliation: ObjectReconciliation<typeof alertRule>,
        crossings: readonly Crossing[],
    ): Promise<number> {
        // read the rule's alerts as the evaluation left them, and the subjects crossing
        const { now, store } = reconciliation;
        const interval = Duration.milliseconds(this.row.interval);
        const alerts = await this.#alerts(store.database, now - interval);
        const crossed = new Set(crossings.map((crossing) => crossing.fingerprint));

        // fire a pending alert once its period ends, and alert a crossing subject again after its interval
        const pending = Duration.milliseconds(this.row.pending);
        const fired = alerts
            .filter((row) => row.status === "pending")
            .map((row) => row.createdAt + pending);
        const repeated = alerts
            .filter((row) => row.status === "resolved" && crossed.has(row.fingerprint))
            .map((row) => row.createdAt + interval);

        // announce a held alert once a silence covering it ends
        const silences = await this.#activeSilences(store.database, now);
        const released = alerts
            .filter((row) => row.status === "firing" && row.announcedAt === null)
            .flatMap((row) =>
                silences.filter((each) => each.covers(row, now)).map((each) => each.row.endsAt),
            );

        // fold the events again once one leaves or enters the window
        const { condition } = this.row;
        const moved = condition.kind === "events" ? await this.#moves(store, condition, now) : [];

        // take the earliest time after now, evaluating again within the interval
        const times = [...fired, ...repeated, ...released, ...moved].filter((time) => time > now);

        return Math.min(...times, now + INTERVAL_MILLISECONDS);
    }

    /** Read when the oldest event in the window leaves it and the next later event enters it. */
    async #moves(store: ObjectStore, condition: EventsCondition, now: number): Promise<number[]> {
        // read the first event of a selection in a range of times
        const kind = eventsTypeOf(store.objects, condition.event).eventKind();
        const first = async (where: string | undefined, range: JsonCondition) => {
            const selected = FilterText.condition(where);
            const page = await store.events.query(
                kind,
                {
                    scopes: [this.row.scope],
                    where: selected === undefined ? range : { AND: [range, selected] },
                },
                { limit: 1 },
            );

            return page.events[0]?.time;
        };

        // read each selection's oldest event in the window and its first later one
        const width = AlertRule.#width(condition);
        const selections = [
            condition.where,
            ...(condition.per === undefined ? [] : [condition.per.where]),
        ];
        const times = await Promise.all(
            selections.map(async (where) => {
                const oldest = await first(where, {
                    time: { gte: (now - width) * MICROSECONDS, lt: now * MICROSECONDS },
                });
                const later = await first(where, { time: { gte: now * MICROSECONDS } });

                // leave the window once past its width, and enter it once past now
                return [
                    ...(oldest === undefined
                        ? []
                        : [Math.floor(oldest / MICROSECONDS) + width + 1]),
                    ...(later === undefined ? [] : [Math.floor(later / MICROSECONDS) + 1]),
                ];
            }),
        );

        return times.flat();
    }

    /** Read the width of an events condition's window, at least a minute. */
    static #width(condition: EventsCondition): number {
        return Math.max(Duration.milliseconds(condition.window), MINUTE_MILLISECONDS);
    }

    /** Read the silences of the rule's space active at a time. */
    async #activeSilences(database: DatabaseConnection, now: number): Promise<Silence[]> {
        const active = await database
            .snapshot()
            .read(silence.table)
            .findMany({ where: { scope: this.row.scope, endsAt: { gt: now } } });

        return active.map((row) => new Silence(row));
    }

    /** Announce the rule's firing alerts a silence held back, once it no longer covers them. */
    async #announce(reconciliation: ObjectReconciliation<typeof alertRule>): Promise<void> {
        // read the rule's firing alerts held back so far
        const held = await reconciliation.store.database
            .snapshot()
            .read(alert.table)
            .findMany({
                where: {
                    rule: { id: this.row.id },
                    status: "firing",
                    announcedAt: { isNull: true },
                },
            });
        if (held.length === 0) {
            return;
        }

        // announce only the alerts no active silence covers any longer
        const now = reconciliation.store.clock.now();
        const silences = await this.#activeSilences(reconciliation.store.database, now);
        const released = held.filter((row) => !silences.some((each) => each.covers(row, now)));
        if (released.length > 0) {
            await reconciliation.mutate(
                released.map((row) => alert.call("announce", alert.target(row))),
            );
        }
    }

    /** Read the space's active silences once, for announcing and responding to one change. */
    async silences(context: MethodContext): Promise<Silence[]> {
        const rows = await context
            .read(silence)
            .findMany({ where: { scope: this.row.scope, endsAt: { gt: context.now } } });

        return rows.map((each) => new Silence(each));
    }

    /** Announce a fired or resolved alert to the rule's followers, unless a silence covers it. */
    async announce(
        context: MethodContext,
        row: Alert,
        change: "fired" | "resolved",
        silences: readonly Silence[],
    ): Promise<void> {
        // announce only for a notifying rule, a resolution only of an events alert that fired
        const isNotifying = this.row.actions.some((action) => action.kind === "notify");
        const isUnannounced =
            change === "resolved" &&
            (this.row.condition.kind === "issue" || row.announcedAt === null);
        if (
            !isNotifying ||
            isUnannounced ||
            silences.some((each) => each.covers(row, context.now))
        ) {
            return;
        }

        // announce the change on the rule
        const announced = change === "fired" ? firingAlert : resolvedAlert;
        await context.mutate(context.caller, [
            announced.call({
                source: alertRule.reference(this.row.scope, this.row.id),
                audience: { kind: "subscribers" },
                payload: { alert: row.id, rule: this.row.title, title: row.title },
            }),
        ]);
    }

    /** Start the response to a fired alert as the rule's author, unless silenced. */
    async respond(context: MethodContext, row: Alert, silences: readonly Silence[]): Promise<void> {
        // respond only for a calling rule
        if (!this.#isCalling || silences.some((each) => each.covers(row, context.now))) {
            return;
        }

        // run the calls as the rule's author, within their grant to observability
        const actor = this.row.author;
        await context.mutate(context.self, [
            respond.start({ alert: row.id }, { key: row.id, actor }),
        ]);
    }

    /** Make the rule's calls on a fired alert's installation, each a step of its response. */
    async act(step: Step<WaitOf<never>>, row: Alert): Promise<void> {
        // read the installation the labels name, else the issue's
        const named = schema.identifier("installation").safeParse(row.labels["installationId"]);
        const installationId = named.success
            ? named.data
            : (
                  await step.query(
                      "issue",
                      issue.call(
                          "get",
                          issue.target({
                              scope: this.row.scope,
                              id: present(row.issue, `the issue of alert ${row.id}`).id,
                          }),
                      ),
                  )
              ).installation.id;

        // make each call action's call on the installation
        const target = installation.target({ scope: this.row.scope, id: installationId });
        for (const [index, action] of this.row.actions.entries()) {
            if (action.kind === "call") {
                await step.call(`call.${index}`, installation.call(action.method, target));
            }
        }
    }

    /** Whether the rule calls installation methods. */
    get #isCalling(): boolean {
        return this.row.actions.some((action) => action.kind === "call");
    }

    /** Raise alerts for new crossings, fire those past the pending period, resolve cleared ones. */
    async #advance(
        reconciliation: ObjectReconciliation<typeof alertRule>,
        crossings: readonly Crossing[],
    ): Promise<void> {
        // raise an alert for each crossing without a live alert or one within the interval
        const { now } = reconciliation;
        const interval = Duration.milliseconds(this.row.interval);
        const alerts = await this.#alerts(reconciliation.database, now - interval);
        const alerted = new Set(alerts.map((each) => each.fingerprint));
        const fresh = crossings.filter((crossing) => !alerted.has(crossing.fingerprint));
        const raised = await reconciliation.mutate(
            fresh.map((crossing) =>
                alert.call("open", {
                    ...alert.in(this.row.scope),
                    rule: alertRule.reference(this.row.scope, this.row.id),
                    labels: AlertLabel.of(crossing.labels),
                    fingerprint: crossing.fingerprint,
                    ...(crossing.issue === undefined
                        ? {}
                        : { issue: issue.reference(this.row.scope, crossing.issue) }),
                    value: crossing.value,
                    title: crossing.title.slice(0, ALERT_TITLE_LENGTH),
                }),
            ),
        );

        // fire the pending alerts still crossing past the pending period, the raised ones without one
        const pending = Duration.milliseconds(this.row.pending);
        const crossed = new Set(crossings.map((crossing) => crossing.fingerprint));
        const isCrossing = (row: Alert) => crossed.has(row.fingerprint);
        const due = [
            ...alerts.filter(
                (row) =>
                    row.status === "pending" && isCrossing(row) && row.createdAt <= now - pending,
            ),
            ...(pending === 0 ? raised : []),
        ];
        const fired = await reconciliation.mutate(
            due.map((row) => alert.call("fire", alert.target(row))),
        );

        // resolve the live alerts whose subject cleared, and an issue's alert once fired
        const resolved = [
            ...alerts.filter(
                (row) => (row.status === "pending" || row.status === "firing") && !isCrossing(row),
            ),
            ...(this.row.condition.kind === "issue" ? fired : []),
        ];
        await reconciliation.mutate(
            resolved.map((row) => alert.call("resolve", alert.target(row))),
        );
    }

    /** Read the filtered issues that opened, regressed or escalated without an alert since. */
    async #issueCrossings(
        database: DatabaseConnection,
        condition: IssueCondition,
        now: number,
    ): Promise<Crossing[]> {
        // hash fingerprints with the database's WebCrypto
        const { crypto } = database.state.environment;

        // select the filtered issues of the rule's space
        const filter =
            condition.filter === undefined
                ? undefined
                : Condition.render(
                      Filter.parse(condition.filter, { fields: ISSUE_FILTER_FIELDS }),
                      issue.table,
                  );

        // select the unanswered changes since the rule began, within its alerts' retention
        const since = Math.max(this.row.createdAt, now - Duration.milliseconds(RESOLVED_RETENTION));
        const changedAt = condition.on === "open" ? issue.table.createdAt : issue.table.reopenedAt;
        const changed =
            condition.on === "open"
                ? undefined
                : eq(issue.table.status, condition.on === "regress" ? "regressed" : "unresolved");
        const answered = database
            .select({ id: alert.table.id })
            .from(alert.table)
            .where(
                and(
                    eq(alert.table.ruleId, this.row.id),
                    eq(alert.table.issueId, issue.table.id),
                    gte(alert.table.createdAt, changedAt),
                ),
            );
        const rows = await database
            .select()
            .from(issue.table)
            .where(
                and(
                    eq(issue.table.scope, this.row.scope),
                    filter,
                    changed,
                    gte(changedAt, since),
                    notExists(answered),
                ),
            );

        return Promise.all(
            rows.map(async (row) => {
                const labels = { issue: row.id };

                return {
                    labels,
                    fingerprint: await fingerprintOf(labels, crypto),
                    issue: row.id,
                    value: row.count,
                    title: row.title,
                };
            }),
        );
    }

    /** Read the groups whose fold of the events over the window crosses the threshold. */
    async #eventCrossings(
        store: ObjectStore,
        condition: EventsCondition,
        now: number,
    ): Promise<Crossing[]> {
        // read the store's events, objects and WebCrypto
        const { events, objects } = store;
        const { crypto } = store.environment;

        // read the window as one step
        const width = AlertRule.#width(condition);
        const range: JsonCondition = {
            time: { gte: (now - width) * MICROSECONDS, lt: now * MICROSECONDS },
        };
        const kind = eventsTypeOf(objects, condition.event).eventKind();
        const { group, measure } = condition;
        const fold = (where: string | undefined) => {
            const selected = FilterText.condition(where);

            return events.series(
                kind,
                {
                    scopes: [this.row.scope],
                    where: selected === undefined ? range : { AND: [range, selected] },
                },
                { fold: condition.fold, group, ...(measure === undefined ? {} : { measure }) },
            );
        };

        // fold the selection, and the denominator of a ratio by subject
        const counted = await fold(condition.where);
        const whole =
            condition.per === undefined
                ? undefined
                : new Map(
                      await Promise.all(
                          (await fold(condition.per.where)).map(
                              async (series) =>
                                  [
                                      await fingerprintOf(series.group, crypto),
                                      series.steps[0]?.value,
                                  ] as const,
                          ),
                      ),
                  );

        // fire a no-data alert for an empty window when the rule says so
        const isEmpty = counted.every((series) => series.steps.every((step) => step.events === 0));
        if (isEmpty && this.row.noData === "alerting") {
            const title = `${this.row.title} no data`;

            return [
                {
                    labels: {},
                    fingerprint: await fingerprintOf({}, crypto),
                    issue: undefined,
                    value: 0,
                    title,
                },
            ];
        }

        // compare each subject's value, as a share of the same subject's denominator when given
        const crossings = await Promise.all(
            counted.map(async (series): Promise<Crossing | undefined> => {
                // read the subject's value, as a ratio of its denominator when given
                const fingerprint = await fingerprintOf(series.group, crypto);
                const value = series.steps[0]?.value;
                const compared = whole === undefined ? value : ratio(value, whole.get(fingerprint));
                const grouped = schema.identifier("issue").safeParse(series.group["issue"]);
                const crossing = {
                    labels: series.group,
                    fingerprint,
                    issue: grouped.success ? grouped.data : undefined,
                    title: titleOf(this.row.title, series.group),
                };

                // treat a subject without a value as no data, as an empty window
                if (compared === undefined) {
                    return this.row.noData === "alerting"
                        ? { ...crossing, value: 0, title: `${crossing.title} no data` }
                        : undefined;
                }
                // cross above or below the threshold
                else {
                    const isCrossing =
                        condition.comparison === "above"
                            ? compared > condition.threshold
                            : compared < condition.threshold;

                    return isCrossing ? { ...crossing, value: compared } : undefined;
                }
            }),
        );

        return crossings.filter((crossing) => crossing !== undefined);
    }

    /** Read the rule's live alerts, and those raised after a time, the latest of each subject. */
    async #alerts(database: DatabaseConnection, since: number): Promise<Alert[]> {
        // read the pending and firing alerts and those raised within the interval, newest first
        const rows = await database
            .snapshot()
            .read(alert.table)
            .findMany({
                where: {
                    scope: this.row.scope,
                    rule: { id: this.row.id },
                    OR: [{ status: { ne: "resolved" } }, { createdAt: { gt: since } }],
                },
                orderBy: { createdAt: "desc" },
            });

        // take the latest of each subject
        const latest = new Map<string, Alert>();
        for (const row of rows) {
            if (!latest.has(row.fingerprint)) {
                latest.set(row.fingerprint, row);
            }
        }

        return [...latest.values()];
    }

    /** Report the rule evaluated at its generation and when it is next due, once each changes. */
    async #observe(
        reconciliation: ObjectReconciliation<typeof alertRule>,
        evaluateAt: number,
    ): Promise<void> {
        await reconciliation.observe(alertRule, this.row, {
            decision: { status: "true", reason: SYNCED, message: "" },
            fields: { evaluateAt },
        });
    }

    /** Refuse an events condition with keys its type lacks or a fold it cannot take. */
    static #requireEvents(
        rule: RuleDefinition,
        condition: EventsCondition,
        type: ObjectType,
    ): void {
        // require filters over the type's keys
        const kind = type.eventKind();
        for (const where of [condition.where, condition.per?.where]) {
            const parsed = FilterText.condition(where);
            if (parsed !== undefined) {
                EventFilter.check(kind, { scopes: [rule.scope], where: parsed });
            }
        }

        // require each fold's input: a distribution for quantiles, a measure but for counts, a group for calls
        const isQuantile = Fold.isQuantile(condition.fold);
        const isDistributed = kind.distribution !== undefined && condition.measure === undefined;
        if (isQuantile && (!isDistributed || condition.per !== undefined)) {
            throw ObservabilityError.of(
                "DISTRIBUTION_REQUIRED",
                `kind distribution is required: a '${condition.fold}' fold can only read a kind's distributions`,
            );
        } else if (condition.measure === undefined && condition.fold !== "count" && !isQuantile) {
            throw ObservabilityError.of(
                "MEASURE_REQUIRED",
                `measured key is required: '${condition.fold}' fold`,
            );
        } else if (
            rule.actions.some((action) => action.kind === "call") &&
            !condition.group.includes("installationId") &&
            !condition.group.includes("issue")
        ) {
            throw ObservabilityError.of(
                "CALL_GROUP_REQUIRED",
                "call action group by installation or issue is required",
            );
        }
    }
}

/** Divide a value by its denominator, absent as no data for a zero or missing one. */
function ratio(value: number | undefined, total: number | undefined): number | undefined {
    return value === undefined || total === undefined || total === 0 ? undefined : value / total;
}

/** Digest a subject's labels in key order, its fingerprint across evaluations. */
function fingerprintOf(labels: AlertLabels, crypto: DigestCrypto): Promise<Digest> {
    return Digest.json(
        Object.entries(labels).toSorted(([left], [right]) => left.localeCompare(right)),
        crypto,
    );
}

/** Describe a subject crossing an events condition: the rule's title and the subject's labels. */
function titleOf(rule: string, labels: AlertLabels): string {
    const written = Object.entries(labels).map(([key, label]) => `${key}=${String(label)}`);

    return [rule, ...written].join(" ");
}

/** Find the events type a condition names among the types a space serves. */
function eventsTypeOf(objects: readonly ObjectType[], reference: ObjectTypeReference): ObjectType {
    // find the type among the events types
    const key = ObjectTypeReference.key(reference);
    const found = objects.find(
        (object) =>
            object.storage === "events" && ObjectTypeReference.key(object.typeReference) === key,
    );
    if (found === undefined) {
        throw ObservabilityError.of(
            "EVENTS_TYPE_INVALID",
            `events type ${reference.type} is invalid: unknown to the space`,
        );
    }

    return found;
}
