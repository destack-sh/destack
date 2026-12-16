import { eq, asc, Table } from "@destack/db";
import { revision } from "@destack/object";
import { Identifier, present, schema } from "@destack/schema";
import { ids } from "@destack/machine/test";
import { expect, refusal, test } from "@destack/test";
import observabilityPackage from "../package.ts";
import { NOTES, TestEmitter, type TestLog, TestObservability } from "../test/index.ts";
import {
    alert,
    type AlertAction,
    type AlertCondition,
    alertRule,
    issue,
    log,
    metric,
    respond,
    silence,
} from "./index.ts";

/** What an alert notified of. */
const NOTIFIED = schema.enum(["firing", "resolved"]);

/** The time past a rule's repeat interval of half an hour, after which a subject alerts again. */
const REPEAT_MILLISECONDS = 31 * 60_000;

/** A condition over events, as a rule declares it. */
type EventsCondition = Extract<AlertCondition, { readonly kind: "events" }>;

/** More than two error records per installation over five minutes. */
const ERROR_COUNT: EventsCondition = {
    kind: "events",
    event: log.typeReference,
    where: "severity >= 17",
    fold: "count",
    group: ["installationId"],
    window: { minutes: 5 },
    comparison: "above",
    threshold: 2,
};

/** Write three error records of the notes installation within the minute before a time. */
function errors(now: number): TestLog[] {
    return [40, 30, 20].map((seconds) => ({
        time: now - seconds * 1000,
        name: "note.failed",
        severity: 17,
    }));
}

/** Create an alert rule in the space as the member, notifying its followers. */
function rule(
    fixture: TestObservability,
    title: string,
    condition: AlertCondition,
    actions: AlertAction[] = [{ kind: "notify" }],
) {
    return fixture.member.client(observabilityPackage).alertRule.create({
        ...alertRule.in(ids.space),
        title,
        condition,
        actions,
    });
}

/** Read the space's alert statuses, what their revisions notified, and the responses. */
async function outcome(fixture: TestObservability) {
    const { database } = fixture.space;
    const alerts = await database.select().from(alert.table);
    const revisions = await database.select().from(revision.table);
    const rows = await database
        .select()
        .from(respond.run.table)
        .orderBy(asc(respond.run.table.createdAt), asc(respond.run.table.id));
    const responses = rows.map((row) => Table.record(respond.run.table, row));

    return {
        statuses: alerts.map((row) => row.status),
        notified: revisions
            .map((row) => Table.record(revision.table, row))
            .flatMap((row) => {
                const notified =
                    row.parent.type === alert.name ? row.fields["notified"] : undefined;

                return notified === undefined ? [] : [NOTIFIED.parse(notified.after)];
            })
            .toSorted(),
        responses: responses.map((row) => ({
            key: row["key"],
            actor: row.actor,
        })),
        alerts,
    };
}

test("fire events conditions", async () => {
    await using fixture = await TestObservability.open();
    const now = fixture.clock.now();

    // log three errors and one note in the last minute, and record a 5 ms render
    await fixture.post(
        "logs",
        fixture.emitter.logs([
            ...errors(now),
            { time: now - 10_000, name: "note.saved", severity: 9 },
        ]),
    );
    await fixture.post(
        "metrics",
        fixture.emitter.metrics([
            {
                name: "note.render.duration",
                unit: "ms",
                exponentialHistogram: {
                    aggregationTemporality: 1,
                    dataPoints: [
                        {
                            attributes: [],
                            startTimeUnixNano: TestEmitter.nanoseconds(now - 10_000),
                            timeUnixNano: TestEmitter.nanoseconds(now - 10_000),
                            count: "1",
                            sum: 5,
                            min: 5,
                            max: 5,
                            scale: 0,
                            zeroCount: "0",
                            positive: { offset: 2, bucketCounts: ["1"] },
                        },
                    ],
                },
            },
        ]),
    );

    // watch the errors per installation, their share of every record, and the slowest renders
    const created = await rule(fixture, "Errors", ERROR_COUNT);
    await rule(fixture, "Error rate", { ...ERROR_COUNT, per: {}, threshold: 0.5 });
    await rule(fixture, "Slow renders", {
        kind: "events",
        event: metric.typeReference,
        where: 'name = "note.render.duration"',
        fold: "p99",
        group: [],
        window: { minutes: 5 },
        comparison: "above",
        threshold: 4,
    });

    // evaluate the rules, then raise the errors' threshold above the count and evaluate again
    const client = fixture.member.client(observabilityPackage);
    const alerts = async () =>
        (await client.alert.findMany({ scope: ids.space }))
            .map(({ title, value, labels, status }) => ({ title, value, labels, status }))
            .toSorted((left, right) => left.title.localeCompare(right.title));
    const statuses = async () => (await alerts()).map((each) => each.status);
    await fixture.simulation.waitUntil(
        async () => (await statuses()).join() === "firing,firing,firing",
    );
    const fired = await alerts();
    await client.alertRule.update({
        ...alertRule.target(created),
        condition: { ...ERROR_COUNT, threshold: 10 },
    });
    await fixture.simulation.waitUntil(async () => (await statuses()).includes("resolved"));

    // fire once per rule for the notes installation's group, or the space's, and settle the errors' alert
    const labels = { installationId: fixture.notes };
    expect({ fired, settled: await alerts() }).toEqual({
        fired: [
            {
                title: `Error rate installationId=${fixture.notes}`,
                value: 0.75,
                labels,
                status: "firing",
            },
            {
                title: `Errors installationId=${fixture.notes}`,
                value: 3,
                labels,
                status: "firing",
            },
            { title: "Slow renders", value: 5, labels: {}, status: "firing" },
        ],
        settled: [
            {
                title: `Error rate installationId=${fixture.notes}`,
                value: 0.75,
                labels,
                status: "firing",
            },
            {
                title: `Errors installationId=${fixture.notes}`,
                value: 3,
                labels,
                status: "resolved",
            },
            { title: "Slow renders", value: 5, labels: {}, status: "firing" },
        ],
    });
});

test("fire events conditions over a compacted log", async () => {
    await using fixture = await TestObservability.open();
    const now = fixture.clock.now();

    // compact the space's log, so it starts past zero
    const { database } = fixture.space;
    await database.log.compact(now + 1, now);
    const store = await fixture.space.store();
    const tables = store.objects
        .filter((object) => object.storage === "events")
        .map((object) => object.table);
    const { sequence } = await database.log.position();
    expect(await refusal(() => database.log.range({ tables, after: 0 }, sequence))).toEqual([
        "NOT_FOUND",
        "CHANGES_NOT_FOUND",
        "changes after '0' not found: they were compacted, so list the tables again",
    ]);

    // log three errors and watch them
    await fixture.post("logs", fixture.emitter.logs(errors(now)));
    await rule(fixture, "Errors", ERROR_COUNT);

    // fire from the oldest change
    const client = fixture.member.client(observabilityPackage);
    const statuses = async () =>
        (await client.alert.findMany({ scope: ids.space })).map((each) => each.status);
    await fixture.simulation.waitUntil(async () => (await statuses()).join() === "firing");
    expect(await statuses()).toEqual(["firing"]);
});

test("refuse invalid alert rules", async () => {
    // call an installation from a rule grouping by nothing, and watch a type no package serves here
    await using fixture = await TestObservability.open();
    const condition: EventsCondition = {
        kind: "events",
        event: log.typeReference,
        fold: "count",
        group: [],
        window: { minutes: 5 },
        comparison: "above",
        threshold: 1,
    };
    const ungrouped = await refusal(
        rule(fixture, "Calling", condition, [{ kind: "call", method: "reconcile" }]),
    );
    const unserved = await refusal(
        rule(fixture, "Unserved", {
            ...condition,
            event: { packageId: NOTES.id, type: "page-view" },
        }),
    );

    // let the member edit alert rules without managing them, and refuse their rule deploying the installation
    await fixture.allow([alertRule.permission("read"), alertRule.permission("write")]);
    const { member } = fixture;
    const id = Identifier.create("alert-rule", fixture.environment);
    const unmanaged = await refusal(
        member.client(observabilityPackage).alertRule.create({
            ...alertRule.in(ids.space),
            id,
            title: "Redeploy",
            condition: { ...condition, group: ["installationId"] },
            actions: [{ kind: "call", method: "reconcile" }],
        }),
    );

    expect({ ungrouped, unserved, unmanaged }).toEqual({
        ungrouped: [
            "BAD_REQUEST",
            "CALL_GROUP_REQUIRED",
            "call action group by installation or issue is required",
        ],
        unserved: [
            "BAD_REQUEST",
            "EVENTS_TYPE_INVALID",
            "events type page-view is invalid: unknown to the space",
        ],
        unmanaged: [
            "FORBIDDEN",
            "PERMISSION_DENIED",
            `permission 'alert-rule.manage' is forbidden: user '${member.subject.scope}/${member.subject.id}' cannot manage alert-rule '${ids.space}/${id}'`,
        ],
    });
});

test("call as the rule's author", async () => {
    // let the member create a rule notifying of an error count
    await using fixture = await TestObservability.open();
    const now = fixture.clock.now();
    const created = await rule(fixture, "Redeploy", ERROR_COUNT);
    const author = async () => {
        const [row] = await fixture.space.database
            .select()
            .from(alertRule.table)
            .where(eq(alertRule.table.id, created.id));

        return Table.record(alertRule.table, present(row, "the rule")).author;
    };
    const first = await author();

    // let the space's owner make it roll the installation back, then let it fire on errors
    const owner = fixture.space.person(fixture.space.owner).client(observabilityPackage);
    const update = (fields: Partial<Parameters<typeof owner.alertRule.update>[0]>) => ({
        ...alertRule.target(created),
        ...fields,
    });
    await owner.alertRule.update(update({ actions: [{ kind: "call", method: "reconcile" }] }));
    const acted = await author();
    await fixture.post("logs", fixture.emitter.logs(errors(now)));
    await fixture.simulation.waitUntil(async () => (await outcome(fixture)).responses.length === 1);
    const { responses } = await outcome(fixture);

    // let the owner change only its title, then the member only its condition
    await owner.alertRule.update(update({ title: "Errors" }));
    const titled = await author();
    const member = fixture.member.client(observabilityPackage);
    await member.alertRule.update(update({ condition: { ...ERROR_COUNT, threshold: 10 } }));
    const conditioned = await author();
    await fixture.simulation.waitUntil(
        async () => (await outcome(fixture)).statuses.join() === "resolved",
    );

    // past the repeat interval, let the member restore the condition and fire again on new errors
    await fixture.space.simulation.jump(now + REPEAT_MILLISECONDS);
    await member.alertRule.update(update({ condition: ERROR_COUNT }));
    await fixture.post("logs", fixture.emitter.logs(errors(fixture.clock.now())));
    await fixture.simulation.waitUntil(async () => (await outcome(fixture)).responses.length === 2);
    const responders = (await outcome(fixture)).responses.map((response) => response.actor);

    // move the author with the actions and the condition, keep it for the title, and respond as it
    expect({
        authors: [first, acted, titled, conditioned],
        first: responses.length,
        responders,
    }).toEqual({
        authors: [
            fixture.member.subject,
            fixture.space.owner.subject,
            fixture.space.owner.subject,
            fixture.member.subject,
        ],
        first: 1,
        responders: [fixture.space.owner.subject, fixture.member.subject],
    });
});

test("fire after the pending period", async () => {
    await using fixture = await TestObservability.open();
    const now = fixture.clock.now();
    await fixture.post("logs", fixture.emitter.logs(errors(now)));

    // watch the errors, notifying followers and rolling back the installation after two minutes
    const client = fixture.member.client(observabilityPackage);
    const created = await client.alertRule.create({
        ...alertRule.in(ids.space),
        title: "Errors",
        condition: ERROR_COUNT,
        actions: [{ kind: "notify" }, { kind: "call", method: "reconcile" }],
        pending: { minutes: 2 },
    });

    // evaluate now, each minute until the pending period ends, and once the threshold rises above the count
    const statuses = async () => (await outcome(fixture)).statuses.join();
    await fixture.simulation.waitUntil(async () => (await statuses()) === "pending");
    const pending = (await outcome(fixture)).statuses;
    await fixture.simulation.run(now + 2 * 60_000);
    const fired = await outcome(fixture);
    await client.alertRule.update({
        ...alertRule.target(created),
        condition: { ...ERROR_COUNT, threshold: 10 },
    });
    await fixture.simulation.waitUntil(async () => (await statuses()) === "resolved");
    const resolved = await outcome(fixture);

    // expect pending, firing, then resolved, each its own revision
    expect({
        statuses: [pending, fired.statuses, resolved.statuses],
        responses: fired.responses,
        notified: resolved.notified,
    }).toEqual({
        statuses: [["pending"], ["firing"], ["resolved"]],
        responses: [{ key: fired.alerts[0]?.id, actor: fixture.member.subject }],
        notified: ["firing", "resolved"],
    });
});

test("fire issue rules", async () => {
    await using fixture = await TestObservability.open();
    const now = fixture.clock.now();
    const client = fixture.member.client(observabilityPackage);
    const fired = async (title: string) => {
        const rules = await fixture.space.database.select().from(alertRule.table);
        const ruleId = present(
            rules.find((row) => row.title === title),
            title,
        ).id;
        const alerts = await fixture.space.database.select().from(alert.table);

        return alerts.filter((row) => row.ruleId === ruleId).map((row) => row.status);
    };

    // watch issues opening and regressing, then fail once, opening an issue
    await rule(fixture, "Opened", { kind: "issue", on: "open" });
    await rule(fixture, "Regressed", { kind: "issue", on: "regress" });
    await fixture.post("logs", fixture.emitter.exceptions([fixture.renameFailure(now, "dana")]));
    await fixture.simulation.waitUntil(async () => (await fired("Opened")).length === 1);
    const opened = [await fired("Opened"), await fired("Regressed")];

    // resolve the issue, then fail again, regressing it
    const [row] = await client.issue.findMany({ scope: ids.space });
    await client.issue.resolve({
        ...issue.target(present(row, "the issue")),
        until: { kind: "event" },
    });
    await fixture.post(
        "logs",
        fixture.emitter.exceptions([fixture.renameFailure(now + 10, "dana")]),
    );
    await fixture.simulation.waitUntil(async () => (await fired("Regressed")).length === 1);
    const regressed = [await fired("Opened"), await fired("Regressed")];

    // let the resolved alerts expire, evaluating the rules again after
    await fixture.space.simulation.jump(now + 121 * 3_600_000);
    await fixture.simulation.sleep(2 * 60_000);
    const expired = [await fired("Opened"), await fired("Regressed")];

    // expect each change answered by one alert, settled at once, and nothing raised again
    expect({ opened, regressed, expired }).toEqual({
        opened: [["resolved"], []],
        regressed: [["resolved"], ["resolved"]],
        expired: [[], []],
    });
});

test("silence alerts", async () => {
    await using fixture = await TestObservability.open();
    const now = fixture.clock.now();
    await fixture.post("logs", fixture.emitter.logs(errors(now)));

    // silence the notes installation's alerts for two minutes, and watch its errors
    await fixture.member.client(observabilityPackage).silence.create({
        ...silence.in(ids.space),
        matchers: [{ label: "installationId", operator: "=", value: fixture.notes }],
        startsAt: now,
        endsAt: now + 120_000,
        comment: "Deploying notes",
    });
    await rule(fixture, "Errors", ERROR_COUNT, [
        { kind: "notify" },
        { kind: "call", method: "reconcile" },
    ]);
    await fixture.simulation.waitUntil(
        async () => (await outcome(fixture)).statuses.join() === "firing",
    );
    const silenced = await outcome(fixture);

    // release it after the silence ends
    await fixture.simulation.waitUntil(async () => (await outcome(fixture)).notified.length > 0);
    const lapsed = await outcome(fixture);

    expect({
        silenced: [silenced.statuses, silenced.notified.length, silenced.responses.length],
        lapsed: [lapsed.statuses, lapsed.notified.length, lapsed.responses.length],
    }).toEqual({
        silenced: [["firing"], 0, 0],
        lapsed: [["firing"], 1, 1],
    });
});

test("alert on no data", async () => {
    await using fixture = await TestObservability.open();

    // watch a metric nothing records, alerting on no data, and the same counting no data as clear
    const missing: EventsCondition = {
        kind: "events",
        event: metric.typeReference,
        where: 'name = "note.missing"',
        fold: "count",
        group: [],
        window: { minutes: 5 },
        comparison: "above",
        threshold: 0,
    };
    const client = fixture.member.client(observabilityPackage);
    await client.alertRule.create({
        ...alertRule.in(ids.space),
        title: "Missing",
        condition: missing,
        actions: [{ kind: "notify" }],
        noData: "alerting",
    });
    await rule(fixture, "Quiet", missing);
    await fixture.simulation.waitUntil(async () =>
        (await outcome(fixture)).alerts.some((each) => each.status === "firing"),
    );

    // expect one no-data alert, of the alerting rule
    const { alerts } = await outcome(fixture);
    expect(alerts.map(({ title, labels, status }) => ({ title, labels, status }))).toEqual([
        { title: "Missing no data", labels: {}, status: "firing" },
    ]);
});
