import { principal } from "@destack/access";
import { Failure } from "@destack/error";
import { PackageMount, SpaceMount } from "@destack/object";
import { ObjectCollection } from "@destack/object/client";
import { job } from "@destack/workflow";
import workflowPackage from "@destack/workflow/package";
import { Scope, Subject } from "@destack/sync";
import { expect, refusal, test } from "@destack/test";
import { TestComputer } from "../computer/test/computer.ts";
import { ids, TestSpace } from "../test/index.ts";
import { MachineError } from "../error/index.ts";

/** How long a test waits for a runner to complete a placed job. */
const WAIT_MILLISECONDS = 15_000;

test("complete, fail, and cancel jobs with runner permissions", async () => {
    // open a space with an owner and a runner machine
    const fixture = await TestSpace.open();
    const owner = fixture.as(fixture.owner.subject).client(workflowPackage);
    const runnerSubject = principal.machine.reference(Scope.universe.id, fixture.machine.id);
    const runner = fixture.as(runnerSubject).client(workflowPackage);
    const runnerInput = Subject.object(runnerSubject);

    // create three jobs and verify only the assigned runner can complete them
    const first = await owner.job.create({
        spaceId: ids.space,
        runner: runnerInput,
        function: "agent.run",
        input: { prompt: "hi" },
    });
    const nonRunnerComplete = await refusal(
        owner.job.complete({ spaceId: ids.space, id: first.id, output: { ok: true } }),
    );
    await runner.job.complete({ spaceId: ids.space, id: first.id, output: { reply: "hello" } });
    const completed = await owner.job.get({ scope: ids.space, id: first.id });
    const secondComplete = await refusal(
        runner.job.complete({ spaceId: ids.space, id: first.id, output: { reply: "again" } }),
    );

    // fail a second job as the runner and cancel a third as the owner
    const second = await owner.job.create({
        spaceId: ids.space,
        runner: runnerInput,
        function: "agent.run",
        input: { prompt: "fail" },
    });
    const boom = Failure.of(MachineError.of("FUNCTION_NOT_FOUND", "function 'boom' not found"));
    await runner.job.fail({ spaceId: ids.space, id: second.id, failure: boom });
    const failed = await owner.job.get({ scope: ids.space, id: second.id });

    const third = await owner.job.create({
        spaceId: ids.space,
        runner: runnerInput,
        function: "agent.run",
        input: { prompt: "cancel" },
    });
    await owner.job.cancel({ spaceId: ids.space, id: third.id });
    const cancelled = await owner.job.get({ scope: ids.space, id: third.id });
    const secondCancel = await refusal(owner.job.cancel({ spaceId: ids.space, id: third.id }));

    expect([
        nonRunnerComplete[1],
        completed.output,
        completed.completedAt !== null,
        secondComplete[1],
        failed.failure?.reason,
        cancelled.failure?.reason,
        secondCancel[1],
    ]).toEqual([
        "PERMISSION_DENIED",
        { reply: "hello" },
        true,
        "JOB_BLOCKED",
        "FUNCTION_NOT_FOUND",
        "JOB_BLOCKED",
        "JOB_BLOCKED",
    ]);
});

test("dispatch placed jobs to a runner machine end to end", async () => {
    // start a computer with two registered job handlers and enroll it in a space
    const computer = await TestComputer.open({
        jobs: {
            "agent.echo": async (input) => ({ echoed: input }),
            "agent.fail": async () => {
                throw MachineError.of("FUNCTION_NOT_FOUND", "function 'agent.fail' not found");
            },
        },
    });
    const login = await computer.signIn(computer.world.owner.email);
    const { account: accountId } = computer.world.owner;
    await computer.enroll(login, accountId);
    const spaceId = await computer.space(login.id, accountId, "jobs");
    const { credential } = await computer.device.session(login.id);
    const token = await credential.token(workflowPackage.id, { partition: spaceId });
    const client = ObjectCollection.http(
        workflowPackage,
        {
            url: `${SpaceMount.url(computer.endpoint, spaceId)}${PackageMount.path(workflowPackage.id)}`,
            headers: { authorization: `Bearer ${token}` },
        },
        computer.device.environment,
    );
    const runner = Subject.object(
        principal.machine.reference(Scope.universe.id, computer.machine.id),
    );

    // create a succeeding job and a failing job targeting this runner
    const okJob = await client.job.create({
        spaceId,
        runner,
        function: "agent.echo",
        input: { prompt: "summarize" },
    });
    const badJob = await client.job.create({
        spaceId,
        runner,
        function: "agent.fail",
        input: {},
    });

    // wait for MachineRunner to replicate, execute, and record both outcomes
    const deadline = computer.clock.timeout(WAIT_MILLISECONDS);
    const waitDone = async (id: string) => {
        await computer.world.simulation.wait(
            (async () => {
                while (!deadline.aborted) {
                    const row = await client.job.get({ scope: spaceId, id });
                    if (row.completedAt !== null) {
                        return;
                    }
                    await computer.clock.sleep(25);
                }
            })(),
        );

        return await client.job.get({ scope: spaceId, id });
    };
    const [doneOk, doneBad] = await Promise.all([waitDone(okJob.id), waitDone(badJob.id)]);

    expect([doneOk.output, doneBad.failure?.reason, job.name]).toEqual([
        { echoed: { prompt: "summarize" } },
        "FUNCTION_NOT_FOUND",
        "job",
    ]);
});
