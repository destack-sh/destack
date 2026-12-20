import {
    accessGrant,
    Grant,
    type GrantPermission,
    principal,
    relation,
    self,
    through,
    union,
    WILDCARD,
} from "@destack/access";
import objectPackage from "@destack/object/package";
import { space } from "@destack/account/object";
import { eq, Table, TABLE } from "@destack/db";
import { defineObject, field, CallError } from "@destack/object";
import { Identifier, present, schema } from "@destack/schema";
import { Scope, Subject } from "@destack/sync";
import { Failure } from "@destack/error";
import { expect, refusal, test } from "@destack/test";
import { defineWorkflow, NO_OUTPUT } from "../index.ts";
import { Run, implementWorkflow } from "./index.ts";
import {
    actor,
    alice,
    bob,
    note,
    openWorkflow,
    type TestWorkflow,
    openServed,
} from "../../tests/fixture/workflow.ts";
import { TEST_START } from "@destack/object/test";
import { NOTES } from "../../tests/fixture/package.ts";
import { argument, plural, t } from "@destack/locale";

/** A minute, in milliseconds. */
const MINUTE = 60_000;

test("retry with backoff", async () => {
    // fail twice before succeeding
    const flaky = defineWorkflow(
        {
            name: "flaky",
            title: t`Flaky`,
            input: schema.object({ succeedAt: schema.number() }),
            output: schema.number(),
            retries: { initialInterval: 1000, backoffCoefficient: 2 },
        },
        NOTES,
    );
    let calls = 0;
    const fixture = await openWorkflow(flaky, async (step, input) => {
        calls += 1;
        if (calls < input.succeedAt) {
            throw new Error(`could not succeed after ${calls} attempts`);
        }

        return step.run("answer", schema.number(), async () => calls);
    });

    // start a run that succeeds on its third attempt, a second, then a third after a second's backoff
    await fixture.start(() => flaky.start({ succeedAt: 3 }, actor()));
    const [run] = await fixture.waitUntil((rows) => rows[0]?.["state"] === "completed");
    expect([run?.["attempts"], run?.["output"], run?.["failure"]]).toEqual([
        2,
        3,
        Failure.http("INTERNAL_SERVER_ERROR", "could not succeed after 2 attempts"),
    ]);
});

test("fail after the last attempt", async () => {
    const brittle = defineWorkflow(
        {
            name: "brittle",
            title: t`Brittle`,
            input: schema.object({}),
            retries: { initialInterval: 1000, maximumAttempts: 2 },
            output: NO_OUTPUT,
        },
        NOTES,
    );
    const fixture = await openWorkflow(brittle, async () => {
        throw new Error("always");
    });

    // start a run that fails both attempts
    await fixture.start(() => brittle.start({}, actor()));
    const [run] = await fixture.waitUntil((rows) => rows[0]?.["state"] === "failed");
    expect([run?.["attempts"], run?.["failure"]]).toEqual([
        1,
        Failure.http("INTERNAL_SERVER_ERROR", "always"),
    ]);
});

test("time out while sleeping", async () => {
    const slow = defineWorkflow(
        {
            name: "slow",
            title: t`Slow`,
            input: schema.object({}),
            timeout: { hours: 1 },
            output: NO_OUTPUT,
        },
        NOTES,
    );
    const fixture = await openWorkflow(slow, async (step) => {
        await step.sleep("nap", { hours: 2 });
    });

    // start a run sleeping two hours under an hour's timeout, and move to its deadline
    await fixture.start(() => slow.start({}, actor()));
    await fixture.simulation.jump(TEST_START + 60 * MINUTE);
    const [run] = await fixture.waitUntil((rows) => rows[0]?.["state"] === "failed");
    expect([run?.["deadline"], run?.["failure"]]).toEqual([
        TEST_START + 60 * MINUTE,
        {
            code: "TOO_MANY_REQUESTS",
            reason: "RUN_EXHAUSTED",
            domain: "@destack/workflow",
            message: `run '${String(run?.["id"])}' exceeds its deadline`,
        },
    ]);
});

test("start and replace keyed runs", async () => {
    const digest = defineWorkflow(
        {
            name: "digest",
            title: t`Digest`,
            input: schema.object({ topic: schema.string() }),
            output: schema.string(),
        },
        NOTES,
    );
    const fixture = await openWorkflow(digest, async (step, input) =>
        step.run("send", schema.string(), async () => input.topic),
    );

    // start a run in ten minutes, replace its topic, and start the key again
    const at = TEST_START + 10 * MINUTE;
    await fixture.start(() => digest.start({ topic: "a" }, { key: "daily", at, ...actor() }));
    await fixture.start(() =>
        digest.start({ topic: "b" }, { key: "daily", at, mode: "replace", ...actor() }),
    );
    await fixture.start(() => digest.start({ topic: "c" }, { key: "daily", ...actor() }));
    const waiting = await fixture.waitUntil(() => true);

    // run it at its time, then start the key anew once it ended
    const [ran] = await fixture.waitUntil((rows) => rows[0]?.["state"] === "completed");
    await fixture.start(() => digest.start({ topic: "d" }, { key: "daily", ...actor() }));
    const rows = await fixture.waitUntil(
        (all) => all.length === 2 && all[1]?.["state"] === "completed",
    );
    expect({
        waiting: waiting.map((row) => [row["state"], row["input"]]),
        ran: [ran?.["startedAt"], ran?.["output"]],
        outputs: rows.map((row) => row["output"]),
    }).toEqual({
        waiting: [["pending", { topic: "b" }]],
        ran: [at, "b"],
        outputs: ["b", "d"],
    });
});

test("pause resume and cancel", async () => {
    const wait = defineWorkflow(
        { name: "wait", title: t`Wait`, input: schema.object({}), output: NO_OUTPUT },
        NOTES,
    );
    const fixture = await openWorkflow(wait, async (step) => {
        await step.sleep("hold", { hours: 1 });
    });

    // start a sleeping run as alice, pause and resume it, then cancel it
    await fixture.start(() => wait.start({}, actor()));
    const [started] = await fixture.waitUntil((rows) => rows[0]?.["state"] === "waiting");
    const runs = fixture.objects(alice);
    const target = { id: String(started?.["id"]) };
    await runs.run(wait.run, "pause", target);
    const paused = await fixture.waitUntil(() => true);
    await runs.run(wait.run, "resume", target);
    const resumed = await fixture.waitUntil((rows) => rows[0]?.["state"] === "pending");
    await runs.run(wait.run, "cancel", target);
    const cancelled = await fixture.waitUntil(() => true);
    // resume it due at its sleep's end
    expect([
        paused[0]?.["state"],
        [resumed[0]?.["state"], resumed[0]?.["wakeAt"]],
        cancelled[0]?.["state"],
    ]).toEqual(["paused", ["pending", TEST_START + 60 * MINUTE], "cancelled"]);
});

test("reset to a step", async () => {
    const tally = defineWorkflow(
        {
            name: "tally",
            title: t`Tally`,
            input: schema.object({}),
            output: schema.number(),
        },
        NOTES,
    );
    const counted: string[] = [];
    const fixture = await openWorkflow(tally, async (step) => {
        const first = await step.run("first", schema.number(), async () => {
            counted.push("first");

            return 1;
        });
        const second = await step.run("second", schema.number(), async () => {
            counted.push("second");

            return 2;
        });

        return first + second;
    });

    // complete a run, reset it to its second step as alice, and complete it again
    await fixture.start(() => tally.start({}, actor()));
    const [done] = await fixture.waitUntil((rows) => rows[0]?.["state"] === "completed");
    const runs = fixture.objects(alice);
    const id = String(done?.["id"]);
    const reset = await runs.run(tally.run, "reset", { id, step: "second" });
    const missing = await refusal(runs.run(tally.run, "reset", { id, step: "third" }));
    const [again] = await fixture.waitUntil((rows) => rows[0]?.["state"] === "completed");
    expect({ reset, missing, counted, output: again?.["output"] }).toEqual({
        reset: { forgotten: 1 },
        missing: [
            "NOT_FOUND",
            "STEP_NOT_FOUND",
            `step 'third' of run '${String(done?.["id"])}' not found`,
        ],
        counted: ["first", "second", "second"],
        output: 3,
    });
});

test("limit rate and key concurrency", async () => {
    // start one run a minute, and hold one slot per space from a run's start to its end
    const report = defineWorkflow(
        {
            name: "report",
            title: t`Report`,
            input: schema.object({ title: schema.string() }),
            limits: {
                rate: { count: 1, every: { minutes: 1 } },
                concurrency: { slots: 1, until: "end" },
            },
            output: NO_OUTPUT,
        },
        NOTES,
    );
    const fixture = await openWorkflow(report, async (step, input) => {
        await step.call(
            "write",
            note.call("create", { spaceId: fixture.served.scope, title: input.title }),
        );
        await step.sleep("settle", { seconds: 30 });
    });

    // start three runs at once
    for (const title of ["a", "b", "c"]) {
        await fixture.start(() => report.start({ title }, actor(alice)));
    }
    const rows = await fixture.waitUntil(
        (all) => all.length === 3 && all.every((row) => row["state"] === "completed"),
    );

    // started a minute apart, each after the one before ended
    const started = rows
        .map((row) => Number(row["startedAt"]) - TEST_START)
        .toSorted((left, right) => left - right);
    expect(started).toEqual([0, MINUTE, 2 * MINUTE]);
});

test("take late call steps", async () => {
    const late = defineWorkflow(
        { name: "late", title: t`Late`, input: schema.object({}), output: NO_OUTPUT },
        NOTES,
    );
    const fixture = await openWorkflow(late, async (step) => {
        await step.sleep("wait", { hours: 3 });
        await step.call(
            "write",
            note.call("create", { spaceId: fixture.served.scope, title: "late" }),
        );
    });

    // start a run that writes a note three hours in, and move to its wake
    await fixture.start(() => late.start({}, actor()));
    await fixture.simulation.jump(TEST_START + 180 * MINUTE);
    const [run] = await fixture.waitUntil((rows) => rows[0]?.["state"] === "completed");
    const titles = await fixture.served.database
        .select({ title: note.table.title })
        .from(note.table);

    // read the steps' spans that ended in an error, as a sleep only pauses the run
    const failed = fixture.simulation.telemetry.spans
        .filter((span) => span.name.startsWith("destack.workflow.step."))
        .filter((span) => span.attributes["error.type"] !== undefined)
        .map((span) => span.name);
    expect([run?.["state"], titles, failed]).toEqual(["completed", [{ title: "late" }], []]);
});

test("fail without consent", async () => {
    const write = defineWorkflow(
        { name: "write", title: t`Write`, input: schema.object({}), output: NO_OUTPUT },
        NOTES,
    );
    const fixture = await openWorkflow(write, async (step) => {
        await step.call(
            "write",
            note.call("create", { spaceId: fixture.served.scope, title: "late" }),
        );
    });

    // start a run acting for carol, who never consented to the installation serving it
    const carol = principal.user.reference(
        Scope.universe.id,
        "user-01996ab0-0000-7000-8000-000000000102",
    );
    await fixture.start(() => write.start({}, actor(carol)));
    const [run] = await fixture.waitUntil((rows) => rows[0]?.["state"] === "failed");
    const { failure } = schema.looseObject({ failure: Failure }).parse(run);
    expect([failure.code, failure.message]).toEqual([
        "FORBIDDEN",
        `user '${carol.id}' is forbidden: missing grant for installation '${fixture.served.store.as(write.run).subject.id}'`,
    ]);
});

test("act as an agent for its owner", async () => {
    // serve agents beside notes, and a run writing a note as one
    const agent = defineObject(
        {
            name: "agent",
            plural: "agents",
            title: t`${plural(argument("count"), { one: "agent", other: "agents" })}`,
            scope: [principal.space],
            fields: { owner: field.reference(principal.user).caller() },
            access: {
                represents: principal.agent,
                permissions: {
                    read: through("scope", "read"),
                    list: through("scope", "read"),
                    create: through("scope", "read"),
                    write: union(self(), relation("owner")),
                },
            },
        },
        (method) => ({ create: method.create() }),
        NOTES,
    );
    const write = defineWorkflow(
        { name: "write", title: t`Write`, input: schema.object({}), output: NO_OUTPUT },
        NOTES,
    );
    const fixture = await openWorkflow(
        write,
        async (step) => {
            await step.call(
                "write",
                note.call("create", { spaceId: fixture.served.scope, title: "by the agent" }),
            );
        },
        undefined,
        [agent],
    );
    const runner = fixture.served.store.as(write.run).subject;

    // create alice's agent
    const created = await fixture
        .objects(alice)
        .run(agent, "create", { scope: fixture.served.scope });
    const id = schema.looseObject({ id: schema.string() }).parse(created).id;
    const running = principal.agent.reference(fixture.served.scope, id);

    // give the agent its own role in the space
    const access = fixture.served.as(alice).client(objectPackage);
    const writer = await access.role.create({
        scope: fixture.served.scope,
        name: "writer",
        description: "Writes notes",
        permissions: [space.permission("read"), note.permission("write")],
    });
    await access.relationship.create({
        scope: fixture.served.scope,
        object: principal.space.reference(Scope.universe.id, fixture.served.scope),
        role: writer.id,
        subject: running,
    });

    // bind the agent to the installation at the space's home and replica
    const permissions: GrantPermission[] = [{ permission: WILDCARD, scope: fixture.served.scope }];
    const bound = Table.complete(accessGrant, {
        id: Identifier.create("grant", fixture.environment),
        createdAt: fixture.environment.clock.now(),
        scope: fixture.served.scope,
        delegator: Subject.object(runner),
        delegate: Subject.object(running),
        delegateSpaceId: Grant.spaceId(running),
        permissions,
        expiresAt: null,
        sessionId: null,
        delegation: "agent",
    });
    for (const database of [fixture.universal.database, fixture.served.database]) {
        await database.commit(
            async (transaction) =>
                await transaction.write({ table: accessGrant, before: null, after: bound }),
        );
    }

    // let the installation run agents for alice
    const consent = await fixture.universal.as(alice).client(objectPackage).grant.create({
        scope: alice.id,
        delegate: runner,
        permissions,
        delegation: "agent",
    });

    // wait until the space follows both grants
    await fixture.simulation.idle();
    const snapshot = fixture.served.database.snapshot();
    const replicated = await Promise.all(
        [bound.id, consent.id].map(async (grant) => (await Grant.read(snapshot, grant))?.id),
    );
    expect(replicated).toEqual([bound.id, consent.id]);

    // run as the agent
    await fixture.start(() => write.start({}, actor(running)));
    const [run] = await fixture.waitUntil((rows) => rows[0]?.["state"] !== "running");
    const written = await fixture.served.database.select().from(note.table);
    expect([run?.["state"], written.map((row) => row.title)]).toEqual([
        "completed",
        ["by the agent"],
    ]);
});

test("refuse a stranger controlling another's run", async () => {
    const idle = defineWorkflow(
        { name: "idle", title: t`Idle`, input: schema.object({}), output: NO_OUTPUT },
        NOTES,
    );
    const fixture = await openWorkflow(idle, async (step) => {
        await step.sleep("hold", { hours: 1 });
    });

    // start alice's run, and pause it as bob
    await fixture.start(() => idle.start({}, actor()));
    const [started] = await fixture.waitUntil((rows) => rows[0]?.["state"] === "waiting");
    const target = { id: String(started?.["id"]) };
    expect(await refusal(fixture.objects(bob).run(idle.run, "pause", target))).toEqual([
        "NOT_FOUND",
        "OBJECT_NOT_FOUND",
        `idle-run '${String(started?.["id"])}' not found`,
    ]);
});

test("fail on nondeterministic steps", async () => {
    // take a step named after the advance, then sleep, so the second advance takes another name first
    const fickle = defineWorkflow(
        { name: "fickle", title: t`Fickle`, input: schema.object({}), output: NO_OUTPUT },
        NOTES,
    );
    let advances = 0;
    const fixture = await openWorkflow(fickle, async (step) => {
        advances += 1;
        const name = advances === 1 ? "first" : "second";
        await step.run(name, schema.number(), async () => advances);
        await step.sleep("pause", { minutes: 1 });
    });

    // expect the run failed for good at its second advance with the divergence, as the first step changed
    await fixture.start(() => fickle.start({}, actor()));
    const [run] = await fixture.waitUntil((rows) => rows[0]?.["state"] === "failed");
    expect([advances, run?.["failure"]]).toEqual([
        2,
        {
            code: "BAD_REQUEST",
            reason: "RUN_NONDETERMINISTIC_INVALID",
            domain: "@destack/workflow",
            message: `step 'second' is invalid: run '${String(run?.["id"])}' recorded 'first' at this point`,
        },
    ]);
});

/** Stamps their owners issue through an external counter, which a preparing call reserves. */
const stamp = defineObject(
    {
        name: "stamp",
        plural: "stamps",
        title: t`${plural(argument("count"), { one: "stamp", other: "stamps" })}`,
        scope: space,
        fields: { owner: field.subject().caller(), title: field.string() },
        access: {
            permissions: { read: relation("owner"), write: relation("owner") },
        },
    },
    (method) => ({
        create: method.create({ fields: ["title"] }),
        issue: method.mutation({
            title: t`Issue`,
            permission: "write",
            prepared: schema.number(),
            output: schema.number(),
        }),
    }),
    NOTES,
);

test("call once across crashes", async () => {
    // issue each stamp through an external counter, which only the preparing phase advances
    let issued = 0;
    const issuing = stamp.implement({
        methods: {
            issue: {
                prepare: async () => {
                    issued += 1;

                    return issued;
                },
                handle: async (context) => context.prepared,
            },
        },
    });
    const press = defineWorkflow(
        {
            name: "press",
            title: t`Press`,
            input: schema.object({}),
            output: schema.number(),
        },
        NOTES,
    );
    const fixture: TestWorkflow = await openWorkflow(
        press,
        async (step) => {
            const spaceId = fixture.served.scope;
            const created = await step.call(
                "create",
                stamp.call("create", { spaceId, title: "first" }),
            );

            return step.call("issue", stamp.call("issue", { spaceId, id: created.id }));
        },
        async () => ({}),
        [issuing],
    );
    await fixture.start(() => press.start({}, actor()));
    const [first] = await fixture.waitUntil((rows) => rows[0]?.["state"] === "completed");

    // rewrite rows, as no verb reaches the moment between a call's commit and its step's record
    //  leave the state a crash after the issue committed and before its step completed leaves: the step started, the run due
    const steps = press.step.table;
    const runs = press.run.table;
    await fixture.served.database.transaction(async (transaction) => {
        await transaction
            .update(steps)
            .set({ output: null, completedAt: null })
            .where(eq(steps[TABLE].column("name"), "issue"));
        await transaction
            .update(runs)
            .set({ state: "pending", output: null, wakeAt: null })
            .where(eq(runs[TABLE].column("id"), String(first?.["id"])));
    });
    const [again] = await fixture.waitUntil((rows) => rows[0]?.["state"] === "completed");

    // expect one issue, answered again by the journal under the request its started step derives
    expect([issued, first?.["output"], again?.["output"]]).toEqual([1, 1, 1]);
});

test("wait for a run's end", async () => {
    // answer a number at once, or sleep an hour first
    const answer = defineWorkflow(
        {
            name: "answer",
            title: t`Answer`,
            input: schema.object({ isSleeping: schema.boolean() }),
            output: schema.number(),
        },
        NOTES,
    );
    const fixture = await openWorkflow(answer, async (step, input) => {
        if (input.isSleeping) {
            await step.sleep("nap", { hours: 1 });
        }

        return step.run("answer", schema.number(), async () => 42);
    });
    const runOf = async (isSleeping: boolean) => {
        await fixture.start(() => answer.start({ isSleeping }, actor()));
        const rows = await fixture.served.database.select().from(answer.run.table);
        const row = rows.find(
            (each) =>
                schema.object({ isSleeping: schema.boolean() }).parse(each["input"]).isSleeping ===
                isSleeping,
        );

        return new Run(answer, Table.record(answer.run.table, present(row, "the started run")));
    };

    // wait for the quick run, and abort the wait for the sleeping one
    const ended = await (
        await runOf(false)
    ).ended(fixture.served.database, fixture.simulation.clock.timeout(5000));
    const aborted = new AbortController();
    const waiting = (await runOf(true)).ended(fixture.served.database, aborted.signal);
    aborted.abort(new Error("stopped waiting"));

    // expect the quick run completed with its answer, and the aborted wait refused
    expect([
        ended.row.state,
        ended.row.output,
        await waiting.catch((error: unknown) => String(error)),
    ]).toEqual(["completed", 42, "Error: stopped waiting"]);
});

/** A number a run takes or answers. */
const Value = schema.object({ value: schema.number().int() });

/** Double a number, refusing a negative one. */
const double = defineWorkflow(
    { name: "double", title: t`Double`, input: Value, output: Value },
    NOTES,
);

/** Double two numbers in child runs and add the results. */
const sum = defineWorkflow(
    {
        name: "sum",
        title: t`Sum`,
        input: schema.object({ left: schema.number().int(), right: schema.number().int() }),
        output: Value,
        waits: [double.run],
    },
    NOTES,
);

/** Serve the sum workflow over the doubling one, doubling as given. */
function openSum(doubled: (value: number) => number = (value) => 2 * value) {
    return openServed(
        sum,
        implementWorkflow(sum, {
            run: async (step, input) => {
                const left = await step.invoke("left", double, { value: input.left });
                const right = await step.invoke("right", double, { value: input.right });

                return { value: left.value + right.value };
            },
        }),
        [
            implementWorkflow(double, {
                run: async (_step, input) => {
                    if (input.value < 0) {
                        throw CallError.http("BAD_REQUEST", { message: "a negative number" });
                    }

                    return { value: doubled(input.value) };
                },
            }),
        ],
    );
}

test("add child run outputs", async () => {
    // sum two doubled numbers
    const fixture = await openSum();
    const started = await fixture.start(() => sum.start({ left: 2, right: 3 }, actor()));
    const { id } = schema.looseObject({ id: schema.string() }).parse(started);
    const [run] = await fixture.waitUntil((rows) => rows[0]?.["state"] === "completed");

    // expect the sum, and the two child runs completed under the parent's keys
    const children = (await fixture.served.database.select().from(double.run.table))
        .map((row) => [row["key"], row["state"], row["output"]])
        .toSorted((left, right) =>
            schema.string().parse(left[0]).localeCompare(schema.string().parse(right[0])),
        );
    expect([run?.["output"], children]).toEqual([
        { value: 10 },
        [
            [`${id}/left`, "completed", { value: 4 }],
            [`${id}/right`, "completed", { value: 6 }],
        ],
    ]);
});

test("reinvoke after reset", async () => {
    // sum two numbers doubled with a hundred per earlier child run, then reset the sum to its right step as alice
    let invoked = 0;
    const fixture = await openSum((value) => 2 * value + 100 * invoked++);
    const started = await fixture.start(() => sum.start({ left: 2, right: 3 }, actor()));
    const { id } = schema.looseObject({ id: schema.string() }).parse(started);
    await fixture.waitUntil((rows) => rows[0]?.["state"] === "completed");
    const reset = await fixture.objects(alice).run(sum.run, "reset", { id, step: "right" });
    const [run] = await fixture.waitUntil((rows) => rows[0]?.["state"] === "completed");

    // expect the right child run started again under its key, and the sum read from the new run
    const children = (await fixture.served.database.select().from(double.run.table))
        .map((row) => [
            row["key"],
            schema.looseObject({ value: schema.number() }).parse(row["output"]).value,
        ])
        .toSorted((left, right) => Number(left[1]) - Number(right[1]));
    expect([reset, run?.["output"], children]).toEqual([
        { forgotten: 1 },
        { value: 210 },
        [
            [`${id}/left`, 4],
            [`${id}/right`, 106],
            [`${id}/right`, 206],
        ],
    ]);
});

test("fail with a child's refusal", async () => {
    const fixture = await openSum();
    await fixture.start(() => sum.start({ left: 2, right: -1 }, actor()));
    const [run] = await fixture.waitUntil((rows) => rows[0]?.["state"] === "failed");
    expect(run?.["failure"]).toEqual(Failure.http("BAD_REQUEST", "a negative number"));
});

/** Sleep an hour, answering nothing. */
const nap = defineWorkflow(
    { name: "nap", title: t`Nap`, input: schema.object({}), output: NO_OUTPUT },
    NOTES,
);

/** Invoke a nap, cancelling it with this run or letting it run on. */
const watch = defineWorkflow(
    {
        name: "watch",
        title: t`Watch`,
        input: schema.object({ isAbandoned: schema.boolean() }),
        waits: [nap.run],
        output: NO_OUTPUT,
    },
    NOTES,
);

test("cancel children with parents", async () => {
    // start a watch that cancels its nap with it, and one that abandons it
    const fixture = await openServed(
        watch,
        implementWorkflow(watch, {
            run: async (step, input) => {
                const onParentClose = input.isAbandoned ? "abandon" : "cancel";
                await step.invoke("nap", nap, {}, { onParentClose });
            },
        }),
        [
            implementWorkflow(nap, {
                run: async (step) => {
                    await step.sleep("nap", { hours: 1 });
                },
            }),
        ],
    );
    const ids: string[] = [];
    for (const isAbandoned of [false, true]) {
        const started = await fixture.start(() => watch.start({ isAbandoned }, actor()));
        ids.push(schema.looseObject({ id: schema.string() }).parse(started).id);
    }
    await fixture.waitUntil(() => true);

    // cancel both watches as their actor
    for (const id of ids) {
        await fixture
            .objects(actor().actor)
            .run(watch.run, "cancel", watch.run.target({ scope: fixture.served.scope, id }));
    }
    await fixture.served.simulation.idle();

    // expect the first nap cancelled with its watch, and the abandoned one still sleeping
    const naps = await fixture.served.database.select().from(nap.run.table);
    const state = (id: string) => naps.find((row) => row["key"] === `${id}/nap`)?.["state"];
    expect(ids.map((id) => state(id))).toEqual(["cancelled", "waiting"]);
});
