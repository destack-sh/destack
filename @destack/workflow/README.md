# @destack/workflow

Run durable functions step by step as objects of the space they run in.

## Overview

`@destack/workflow` is Destack's workflow engine, like DBOS with each run an object of its space.
You write a workflow as steps, and a run resumes where it stopped after a crash or a deploy.

1. **Workflows**: declare a workflow with `defineWorkflow`, and implement it with `implementWorkflow`.
2. **Jobs**: declare placed work with `defineJob`, and run it on runner machines through `job`.
3. **Steps**: call objects, place jobs on runners, start child runs and ask for approval, each step recorded once.
4. **Triggers**: start runs per change, on a schedule, or per webhook delivery.
5. **Limits**: limit, retry and bound runs.

For example, this is how you declare a workflow, implement it, and start a run.

```ts
import { t } from "@destack/locale";
import { schema } from "@destack/schema";
import type { Subject } from "@destack/sync";
import { defineWorkflow, NO_OUTPUT } from "@destack/workflow";
import { implementWorkflow } from "@destack/workflow/server";

// declare the workflow
export const summarize = defineWorkflow({
    name: "summarize",
    title: t`Summarize`,
    input: schema.object({ text: schema.string() }),
    output: NO_OUTPUT,
});

export const served = implementWorkflow(summarize, {
    run: async (step, input) => {
        // count once, then pause for five minutes
        await step.run("count", schema.number(), async () => input.text.length);
        await step.sleep("pause", { minutes: 5 });
    },
});

// start a run, one live run per key
export function startSummary(actor: Subject) {
    return summarize.start({ text: "Hello" }, { key: "note-1", actor });
}
```

## Reference

### Workflows

A package declares a workflow with `defineWorkflow`, and its server implements the workflow with `implementWorkflow`, so clients start runs without the code.

```ts
import { t } from "@destack/locale";
import { schema } from "@destack/schema";
import { defineWorkflow } from "@destack/workflow";

// declare a workflow that returns a word count
export const count = defineWorkflow({
    name: "count",
    title: t`Count`,
    input: schema.object({ text: schema.string() }),
    output: schema.object({ words: schema.number() }),
});
```

A run waits only for the object types in `waits`, and a write to one of them wakes it.

```ts excerpt src/workflow/workflow.ts
/** What a workflow declares. */
export interface WorkflowDefinition<
    Input,
    Output,
    Waits extends ObjectType = ObjectType,
    Name extends string = string,
> {
    /** The workflow's name, unique among the package's declarations. */
    readonly name: Name;
    /** The workflow's name as people read it, such as in a run's history. */
    readonly title: Message;
    /** The schema of a run's input. */
    readonly input: schema.Schema<Input>;
    /** The schema of a run's output, `NO_OUTPUT` for a workflow returning nothing. */
    readonly output: schema.Schema<Output>;
    /** The object types a run waits for, whose writes wake it. */
    readonly waits?: readonly Waits[];
    /** How a run retries a failed advance, Temporal's default policy filling what is left out. */
    readonly retries?: Partial<RetryPolicy>;
    /** How long a run lasts at most from its creation. */
    readonly timeout?: Duration;
    /** How long an ended run stays before it is removed. */
    readonly expiring?: { readonly after: Duration };
    /** How often runs start and how many advance at once. */
    readonly limits?: Limits;
    /** The declared triggers starting runs, each with its name. */
    readonly triggers?: readonly TriggerDefinition<Input>[];
}
```

`Workflow.start` builds the call that starts a run; a second start with the same `key` returns the live run, or replaces its input with `mode: "replace"`.

```ts excerpt src/workflow/workflow.ts
/** How a run starts: its actor, the key one live run takes, a repeated start's effect, and when. */
export interface RunStart {
    /** The key one live run takes at a time, absent for none. */
    readonly key?: string;
    /** What a start of a live run's key does: return it, or replace its input before it begins. */
    readonly mode?: "dedupe" | "replace";
    /** When the run starts, at once by default, in UTC epoch milliseconds. */
    readonly at?: number;
    /** The principal the run acts as, which its creation records. */
    readonly actor: Subject;
    /** The logged transaction whose change started the run for its actor, absent for none. */
    readonly cause?: string;
}
```

### Jobs

A package declares placed work with `defineJob`, and runner machines execute `job` rows through `implementJob`.

```ts excerpt src/job/job.ts
export interface JobDefinition<Input, Output> {
    /** The job's name, unique among the package's declarations. */
    readonly name: string;
    /** The job's name as people read it. */
    readonly title: Message;
    /** The schema of a job's input. */
    readonly input: schema.Schema<Input>;
    /** The schema of a job's output. */
    readonly output: schema.Schema<Output>;
    /** The runtime required on the runner machine executing this job, absent for any. */
    readonly runtime?: ServerRuntime;
}
```

### Steps

Each verb of `Step` records its result under the name of the step, and a replay returns the recorded result.
Each step of a run takes a name of its own.

```ts excerpt src/server/step.ts
export class Step<Waits extends ObjectType = ObjectType> {
    /** Make an object method call once as the run's actor, waiting for any approval it needs. */
    call<Result>(name: string, call: sync.Call<Result>): Promise<Result>;
    /** Read an object query method once as the run's actor. */
    query<Result>(name: string, call: sync.Call<Result>): Promise<Result>;
    /** Run local code once, recording its output. */
    run<Output>(
        name: string,
        output: schema.Schema<Output>,
        work: () => Promise<Output>,
    ): Promise<Output>;
    /** Place a declared job on a runner machine and wait for its output. */
    place<Input, Output>(
        name: string,
        placed: Job<Input, Output>,
        options: PlaceOptions<Input>,
    ): Promise<Output>;
    /** Wait for a duration from the step's first advance. */
    async sleep(name: string, duration: Duration): Promise<void>;
    /** Wait until a time. */
    async sleepUntil(name: string, at: number): Promise<void>;
    /** Wait for a listing's first object as the run's actor lists it. */
    async waitFor<Item>(
        name: string,
        listing: ObjectCall<Waits, { readonly items: readonly Item[] }>,
        options: { readonly timeout?: Duration } = {},
    ): Promise<Item | undefined>;
    /** Ask approvers to decide on an object, and return the decision, requested past a timeout. */
    async approve(
        name: string,
        subject: ObjectReference,
        request: ApprovalRequest,
        ..._undeclared: typeof approval extends Waits ? [] : [never]
    ): Promise<ApprovalState>;
    /** Start a run of a workflow the store serves once, and return its output once it ends. */
    invoke<Input, Output>(
        name: string,
        workflow: Workflow<Input, Output> & { readonly run: Waits },
        input: Input,
        options: InvokeOptions = {},
    ): Promise<Output>;
}
```

#### Step.call

`step.call`, `step.query` and `step.waitFor` call object methods as the run's actor.

```ts
import { argument, plural, t } from "@destack/locale";
import { defineObject, field } from "@destack/object";
import { schema } from "@destack/schema";
import { defineWorkflow } from "@destack/workflow";
import { implementWorkflow } from "@destack/workflow/server";

const note = defineObject(
    {
        name: "note",
        plural: "notes",
        title: t`${plural(argument("count"), { one: "Note", other: "Notes" })}`,
        container: "scope",
        fields: { title: field.string() },
        access: { permissions: ["read", "write"] },
    },
    (method) => ({
        create: method.create(),
        get: method.get(),
        list: method.list(),
    }),
);

const draft = defineWorkflow({
    name: "draft",
    title: t`Draft`,
    input: schema.object({ title: schema.string().min(1) }),
    output: schema.object({ approval: schema.string().nullable() }),
    waits: [note],
});

export const drafting = implementWorkflow(draft, {
    run: async (step, input, context) => {
        const { scope } = context;
        const written = await step.call(
            "write",
            note.call("create", { scope, title: input.title }),
        );
        const read = await step.query("read", note.call("get", { scope, id: written.id }));
        const where = { title: `Approved: ${read.title}` };
        const listing = note.call("list", { scope, where, limit: 1 });
        const approval = await step.waitFor("approval", listing, { timeout: { hours: 1 } });

        return { approval: approval?.title ?? null };
    },
});
```

#### Step.place

`step.place` creates a `job` for a job declared with `defineJob` on a runner machine (by explicit reference or `MachineSelector`), and waits for its output.
When `timeout` passes before the runner ends the job, the step cancels the job and fails with a timeout.

```ts
import { defineJob } from "@destack/workflow";

const renderPage = defineJob({
    name: "render-page",
    title: t`Render page`,
    input: schema.object({ page: schema.string() }),
    output: schema.object({ bytes: schema.number() }),
    runtime: "bun",
});

const render = defineWorkflow({
    name: "render",
    title: t`Render`,
    input: schema.object({ page: schema.string() }),
    output: schema.object({ bytes: schema.number() }),
});

export const rendering = implementWorkflow(render, {
    run: (step, input) =>
        step.place("render", renderPage, {
            input: { page: input.page },
            machine: { name: "mac-mini" },
            timeout: { minutes: 5 },
        }),
});
```

#### Step.invoke

`step.invoke` starts a run of another workflow once, and waits for its output.

```ts
const Value = schema.object({ value: schema.number().int() });
const double = defineWorkflow({ name: "double", title: t`Double`, input: Value, output: Value });
const sum = defineWorkflow({
    name: "sum",
    title: t`Sum`,
    input: schema.object({ left: schema.number().int(), right: schema.number().int() }),
    output: Value,
    waits: [double.run],
});

export const summing = implementWorkflow(sum, {
    run: async (step, input) => {
        const left = await step.invoke("left", double, { value: input.left });
        const right = await step.invoke("right", double, { value: input.right });

        return { value: left.value + right.value };
    },
});
```

#### Step.approve

`step.approve` asks approvers to decide on an object, and returns once enough approve, one rejects, or the timeout ends.

```ts
import { approval } from "@destack/object";
import type { PackageId } from "@destack/package";
import type { Subject } from "@destack/sync";

export function reviewWorkflow(notes: PackageId, approvers: readonly Subject[]) {
    const review = defineWorkflow({
        name: "review",
        title: t`Review`,
        input: schema.object({ id: schema.string() }),
        output: schema.enum(["requested", "approved", "rejected"]),
        waits: [approval],
    });

    return implementWorkflow(review, {
        run: (step, input, context) =>
            step.approve(
                "review",
                { packageId: notes, type: "note", scope: context.scope, id: input.id },
                { approvers, count: 2, timeout: { hours: 1 } },
            ),
    });
}
```

### Triggers

#### Changes

A `change` trigger starts one run per matching change of an object type.

```ts
import { argument, plural, t } from "@destack/locale";
import { defineObject, field } from "@destack/object";
import { schema } from "@destack/schema";
import { defineWorkflow, NO_OUTPUT } from "@destack/workflow";

const note = defineObject({
    name: "note",
    plural: "notes",
    title: t`${plural(argument("count"), { one: "Note", other: "Notes" })}`,
    container: "scope",
    fields: { title: field.string() },
});

export const triage = defineWorkflow({
    name: "triage",
    title: t`Triage`,
    input: schema.object({ at: schema.number() }),
    output: NO_OUTPUT,
    triggers: [
        {
            name: "urgent",
            kind: "change",
            change: { object: note, where: { title: "urgent" }, operations: ["create"] },
            input: (change) => ({ at: change.position.sequence }),
        },
    ],
});
```

A change trigger's runs act as the package, and `actor` changes who they act as.
`actor: "change"` acts for the person who made the change; `actor: { field }` acts as the agent in a subject field of the row.

```ts
const task = defineObject({
    name: "task",
    plural: "tasks",
    title: t`${plural(argument("count"), { one: "Task", other: "Tasks" })}`,
    container: "scope",
    fields: { title: field.string(), assignee: field.subject() },
});

export const draft = defineWorkflow({
    name: "draft",
    title: t`Draft`,
    input: schema.object({ at: schema.number() }),
    output: NO_OUTPUT,
    triggers: [
        {
            name: "assigned",
            kind: "change",
            change: { object: task, operations: ["update"], actor: { field: "assignee" } },
            input: (change) => ({ at: change.position.sequence }),
        },
    ],
});
```

#### Schedules

A `schedule` trigger starts one run per occurrence.

```ts
export const remind = defineWorkflow({
    name: "remind",
    title: t`Remind`,
    input: schema.object({ at: schema.number() }),
    output: NO_OUTPUT,
    triggers: [
        {
            name: "daily",
            kind: "schedule",
            schedule: {
                timing: { timing: "cron", cron: "0 9 * * *", timezone: "Europe/Zurich" },
                concurrency: "forbid",
                deadline: 60_000,
            },
            input: (occurrence) => ({ at: occurrence.at }),
        },
    ],
});
```

#### Webhooks

A `webhook` trigger starts one run per delivery that a `defineWebhook` mount verifies, such as with `StandardSignature`.

```ts
import type { Webhook } from "@destack/workflow";

export function deliveries(webhook: Webhook) {
    return defineWorkflow({
        name: "deliver",
        title: t`Deliver`,
        input: schema.object({ event: schema.string() }),
        output: NO_OUTPUT,
        triggers: [
            {
                name: "pushed",
                kind: "webhook",
                webhook,
                input: (delivery) => ({ event: delivery.event }),
            },
        ],
    });
}
```

### Limits

`retries`, `timeout` and `expiring` bound each run, and `limits` bound how many runs start and advance per key.

```ts
import { t } from "@destack/locale";
import { schema } from "@destack/schema";
import { defineWorkflow } from "@destack/workflow";

export const digest = defineWorkflow({
    name: "digest",
    title: t`Digest`,
    input: schema.object({ person: schema.string() }),
    output: schema.object({ sent: schema.number() }),
    retries: { maximumAttempts: 3 },
    timeout: { hours: 1 },
    expiring: { after: { days: 7 } },
    limits: {
        rate: { count: 10, every: { minutes: 1 } },
        concurrency: { slots: 1, until: "end" },
        key: { input: "person" },
    },
});
```

`Limits` from `@destack/object` also limit method calls; for a workflow, `concurrency` limits the runs that advance at once.

```ts excerpt ../object/src/method/limits.ts
/** How often calls or runs start per key, and how many runs advance at once. */
export interface Limits {
    /** How many start per period, and at most at once after idling. */
    readonly rate?: { readonly count: number; readonly every: Duration; readonly burst?: number };
    /** How many advance at once, for workflows' runs, and how long a run keeps its slot. */
    readonly concurrency?: {
        /** The runs advancing at once. */
        readonly slots: number;
        /** How long a run keeps its slot: until each advance ends, or until the run ends. */
        readonly until?: "advance" | "end";
    };
    /** Whose limit each counts against, its scope's by default. */
    readonly key?: LimitKey;
}
```

## Comparison

### DBOS

Workflows and steps follow DBOS: steps record their results in the database, and a replay skips them.
A workflow is declared apart from its implementation, and a run is an object of the space.

| DBOS               | `@destack/workflow`                   | Difference                   |
| ------------------ | ------------------------------------- | ---------------------------- |
| `@DBOS.workflow()` | `defineWorkflow`, `implementWorkflow` | declared apart from the code |
| `@DBOS.step()`     | `step.run`                            | named                        |
| workflow ID        | `key`                                 | one live run per key         |
| `DBOS.sleep`       | `step.sleep`                          |                              |
| `DBOS.recv`        | `step.waitFor`                        | waits for objects            |
| workflow status    | `<workflow>-run`                      | an object of the space       |

### Temporal

Retry policies follow Temporal, and its defaults fill what `retries` leaves out.

| Temporal             | `@destack/workflow`  | Difference |
| -------------------- | -------------------- | ---------- |
| `RetryPolicy`        | `retries`            |            |
| child workflow       | `step.invoke`        |            |
| workflow run timeout | `timeout`            |            |
| schedule             | a `schedule` trigger |            |
