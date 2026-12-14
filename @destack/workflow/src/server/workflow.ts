import { present } from "@destack/schema";
import { ObjectTypeReference } from "@destack/sync";
import { now } from "@destack/db";
import { ObjectController, type ObjectReconciliation, type ObjectType } from "@destack/object";
import type { Workflow, WorkflowCode, WorkflowImplementation } from "../workflow/workflow.ts";
import { Run } from "./run.ts";
import { TriggerServer } from "./trigger.ts";

/** Implement a workflow with its code: its runs and steps advanced, its triggers fired. */
export function implementWorkflow<Input, Output, Waits extends ObjectType, Name extends string>(
    workflow: Workflow<Input, Output, Waits, Name>,
    code: WorkflowCode<Input, Output, Waits>,
): WorkflowImplementation {
    // read the workflow's types
    const { run, step, waits } = workflow;

    // serve the triggers through the workflow's server
    const triggers = new TriggerServer(workflow);
    const webhooks = triggers.webhooks(code.server);

    // advance each run of a reconciliation through the workflow's code
    const advance = async (reconciliation: ObjectReconciliation<typeof run>) => {
        await Promise.all(
            reconciliation.rows.map((row) =>
                new Run(workflow, row).advance(code.run, reconciliation),
            ),
        );
    };
    const objects = [
        run.implement({
            methods: {
                create: (call, next) => Run.create(workflow, call, next),
                reset: (call) => new Run(workflow, present(call.target, "the run")).reset(call),
                // close the children ending with the run on each transition ending it
                complete: (call, next) =>
                    Run.end(workflow, call, present(call.target, "the run"), "completed", next),
                fail: (call, next) =>
                    Run.end(workflow, call, present(call.target, "the run"), "failed", next),
                cancel: (call, next) =>
                    Run.end(workflow, call, present(call.target, "the run"), "cancelled", next),
            },
            controllers: [
                {
                    // advance a pending run, and a waiting one once a type it waits for changes
                    name: "advance",
                    when: { state: { in: ["pending", "waiting"] } },
                    reads: waits.map((type) => ({
                        table: type.table,
                        fields: ObjectController.fields(type.table),
                        matches: {
                            conditions: (row) => [row["waitCondition"]],
                            where: {
                                state: "waiting",
                                waitType: ObjectTypeReference.key(type.typeReference),
                            },
                        },
                    })),
                    reconcile: async (reconciliation) => advance(reconciliation),
                },
                {
                    // wake a run once its sleep, retry, limit or deadline comes, which its controller then advances
                    name: "wake",
                    when: {
                        state: { in: ["pending", "waiting"] },
                        wakeAt: { lte: now },
                    },
                    reconcile: async ({ rows, mutate }) => {
                        await mutate(
                            rows.map((row) =>
                                run.call("delay", {
                                    ...run.target(row),
                                    attempts: row.attempts,
                                    wakeAt: null,
                                    failure: row.failure,
                                    waitType: row.waitType,
                                    waitCondition: row.waitCondition,
                                }),
                            ),
                        );
                    },
                },
            ],
        }),
        step,
        triggers.implement(),
    ];

    return { workflow, objects, mounts: Object.fromEntries(webhooks) };
}
