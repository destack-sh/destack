import { principal } from "@destack/access";
import { Failure } from "@destack/error";
import { schema } from "@destack/schema";
import { Scope } from "@destack/sync";
import { expect, refusal, test } from "@destack/test";
import { t } from "@destack/locale";
import { defineJob, defineWorkflow, job } from "@destack/workflow";
import { actor, alice, bob, note, openWorkflow } from "./fixture/workflow.ts";
import { NOTES } from "./fixture/package.ts";

/** The machine the placed jobs run on. */
const RUNNER = principal.machine.reference(
    Scope.universe.id,
    "machine-01996ab0-0000-7000-8000-0000000000a1",
);

/** A declared compile job placed on a runner machine. */
const compileJob = defineJob(
    {
        name: "compile",
        title: t`Compile`,
        input: schema.object({ source: schema.string() }),
        output: schema.string(),
    },
    NOTES,
);

/** A workflow placing one compile job on the runner and answering its output. */
const compiling = defineWorkflow(
    {
        name: "compiling",
        title: t`Compiling`,
        input: schema.object({ source: schema.string() }),
        output: schema.string(),
    },
    NOTES,
);

/** Serve the workflow, placing its job on the runner, and start a run waiting for it. */
async function placed(options: { readonly timeout?: { readonly seconds: number } } = {}) {
    // place the compile job with the run's source
    const fixture = await openWorkflow(compiling, async (step, input) =>
        step.place("compile", compileJob, {
            input: { source: input.source },
            machine: RUNNER,
            ...(options.timeout === undefined ? {} : { timeout: options.timeout }),
        }),
    );

    // start a run and wait until it waits for its placed job
    await fixture.start(() => compiling.start({ source: "main.ts" }, actor()));
    const [run] = await fixture.waitUntil((rows) => rows[0]?.["state"] === "waiting");
    const [row] = await fixture.served.database.select().from(job.table);

    return { fixture, run, placedJob: { id: String(row?.["id"]) }, row };
}

test("complete a placed job", async () => {
    // place the job, and complete it as the runner
    const { fixture, placedJob, row } = await placed();
    await fixture.objects(RUNNER).run(job, "complete", { ...placedJob, output: "built" });
    const [run] = await fixture.waitUntil((rows) => rows[0]?.["state"] === "completed");

    // record the function, its input and the runner, and answer the runner's output
    expect({
        placed: [row?.["function"], row?.["input"], row?.["runnerId"]],
        ended: [run?.["state"], run?.["output"]],
    }).toEqual({
        placed: ["compile", { source: "main.ts" }, RUNNER.id],
        ended: ["completed", "built"],
    });
});

test("fail by the runner", async () => {
    // refuse ending the job as a member who cannot see it, as only its runner may
    const { fixture, placedJob } = await placed();
    const refused = await refusal(
        fixture.objects(bob).run(job, "complete", { ...placedJob, output: "forged" }),
    );

    // fail it as the runner, and refuse ending it again
    const failure = Failure.http("BAD_REQUEST", "could not compile main.ts");
    await fixture.objects(RUNNER).run(job, "fail", { ...placedJob, failure });
    const [run] = await fixture.waitUntil((rows) => rows[0]?.["state"] === "failed");
    const again = await refusal(
        fixture.objects(RUNNER).run(job, "complete", { ...placedJob, output: "late" }),
    );

    expect({ refused, failure: run?.["failure"], again }).toEqual({
        refused: ["NOT_FOUND", "OBJECT_NOT_FOUND", `job '${placedJob.id}' not found`],
        failure,
        again: [
            "PRECONDITION_FAILED",
            "JOB_BLOCKED",
            `cannot end job '${placedJob.id}': ended already`,
        ],
    });
});

test("fail internal failures once", async () => {
    // fail the job as the runner with a failure a retry would answer the same
    const { fixture, placedJob } = await placed();
    const failure = Failure.http("INTERNAL_SERVER_ERROR", "git commit exited with status 1");
    await fixture.objects(RUNNER).run(job, "fail", { ...placedJob, failure });

    // fail the run with the recorded failure on its first advance, as replaying the step answers it again
    const [run] = await fixture.waitUntil((rows) => rows[0]?.["state"] === "failed");
    expect({ failure: run?.["failure"], attempts: run?.["attempts"] }).toEqual({
        failure,
        attempts: 0,
    });
});

test("forward placed calls", async () => {
    // create a note through the job as its runner, and try as a member who is not
    const { fixture, placedJob } = await placed();
    const spaceId = fixture.served.scope;
    const created = await fixture.objects(RUNNER).run(job, "forward", {
        ...placedJob,
        call: note.call("create", { spaceId, title: "built" }),
    });
    const refused = await refusal(
        fixture.objects(bob).run(job, "forward", {
            ...placedJob,
            call: note.call("create", { spaceId, title: "forged" }),
        }),
    );

    // create the note as the run's actor, answer it to the runner, and refuse the member
    const notes = await fixture.served.database.snapshot().read(note.table).findMany();
    expect({
        notes: notes.map((row) => [row.title, row.owner.id]),
        answered: created,
        refused,
    }).toEqual({
        notes: [["built", alice.id]],
        answered: schema.jsonObject().parse(JSON.parse(JSON.stringify(notes[0]))),
        refused: ["NOT_FOUND", "OBJECT_NOT_FOUND", `job '${placedJob.id}' not found`],
    });
});

test("cancel job and fail step when timeout passes", async () => {
    // place the job with a 5-second timeout and let simulated time advance past it
    const { fixture, placedJob } = await placed({ timeout: { seconds: 5 } });
    const [run] = await fixture.waitUntil((rows) => rows[0]?.["state"] === "failed");
    const [ended] = await fixture.served.database.select().from(job.table);

    expect({
        state: run?.["state"],
        code: Failure.parse(run?.["failure"]).code,
        cancelled: ended?.["id"] === placedJob.id && ended?.["completedAt"] !== null,
    }).toEqual({
        state: "failed",
        code: "GATEWAY_TIMEOUT",
        cancelled: true,
    });
});

test("wait at caught placed jobs", async () => {
    // place the job inside a catch that records the failure as a step of its own
    const fixture = await openWorkflow(compiling, async (step, input) => {
        try {
            return await step.place("compile", compileJob, {
                input: { source: input.source },
                machine: RUNNER,
            });
        } catch (error) {
            await step.run("failed", schema.string(), async () => String(error));
            throw error;
        }
    });
    await fixture.start(() => compiling.start({ source: "main.ts" }, actor()));
    const [waiting] = await fixture.waitUntil((rows) => rows[0]?.["state"] === "waiting");

    // complete it as the runner, which completes the run with its output
    const steps = await fixture.served.database.select().from(compiling.step.table);
    const [placedJob] = await fixture.served.database.select().from(job.table);
    await fixture
        .objects(RUNNER)
        .run(job, "complete", { id: String(placedJob?.["id"]), output: "built" });
    const [completed] = await fixture.waitUntil((rows) => rows[0]?.["state"] === "completed");

    expect({
        waiting: waiting?.["state"],
        recorded: steps.map((row) => row["name"]),
        completed: [completed?.["state"], completed?.["output"]],
    }).toEqual({
        waiting: "waiting",
        recorded: ["compile"],
        completed: ["completed", "built"],
    });
});
