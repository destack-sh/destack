import { AccessContext, AccessError, Caller } from "@destack/access";
import { Failure } from "@destack/error";
import { CallSite } from "@destack/object";
import { present, schema } from "@destack/schema";
import { ObjectReference, RequestId, Subject } from "@destack/sync";
import { WorkflowError } from "../error/index.ts";
import { job } from "../job/object.ts";
import { recorded } from "../workflow/workflow.ts";

/** Implement the space job object: relate runners, forward actor calls, and end jobs once. */
export function implementJob() {
    return job.implement({
        methods: {
            // relate the runner machine and require any job actor to match the caller
            create: {
                relate: (context) => {
                    const { runner, actor } = schema
                        .looseObject({
                            runner: ObjectReference,
                            actor: ObjectReference.nullable().exactOptional(),
                        })
                        .parse(context.input);
                    if (
                        actor !== undefined &&
                        actor !== null &&
                        (context.caller.subject === undefined ||
                            !Subject.same(context.caller.subject, actor))
                    ) {
                        throw AccessError.of(
                            "AUTHORITY_DENIED",
                            "authority is forbidden: a job's actor must match its caller",
                        );
                    }

                    return { relationships: [{ relation: "runner", subject: runner }] };
                },
            },
            // forward the runner's call as the job's actor before the transaction
            forward: {
                prepare: async (context) => {
                    // require an open job with an actor
                    requireOpen(context.target);
                    if (context.target.actor === null) {
                        throw WorkflowError.of(
                            "JOB_BLOCKED",
                            `cannot forward on job '${context.target.id}': no actor`,
                        );
                    }

                    // act as the job's actor through the space store
                    const { store } = context.execution;
                    const caller = AccessContext.of(Caller.of(context.target.actor), context.now);
                    const called = context.input.call;
                    const declared = present(
                        store.typeOf(called),
                        `the type of '${called.type.type}.${called.method}'`,
                    ).method(called.method);

                    // read a query, else make the mutation
                    const answered = !declared.mutates
                        ? await store.query(caller, called, CallSite.store)
                        : (
                              await store.mutate(
                                  caller,
                                  {
                                      id: RequestId.create(store.environment),
                                      calls: [called],
                                  },
                                  { site: CallSite.store },
                              )
                          )[0];

                    return recorded(answered);
                },
                handle: async (context) => context.prepared,
            },
            // record output once on an open job
            complete: async (context) => {
                requireOpen(context.target);
                await context.update({ output: context.input.output, completedAt: context.now });

                return {};
            },
            // record failure once on an open job
            fail: async (context) => {
                requireOpen(context.target);
                await context.update({ failure: context.input.failure, completedAt: context.now });

                return {};
            },
            // cancel an open job with a declared failure
            cancel: async (context) => {
                requireOpen(context.target);
                await context.update({
                    failure: Failure.of(
                        WorkflowError.of(
                            "JOB_BLOCKED",
                            `cannot run job '${context.target.id}': cancelled`,
                        ),
                    ),
                    completedAt: context.now,
                });

                return {};
            },
        },
    });
}

/** Refuse forwarding, ending, or cancelling a job that ended already. */
function requireOpen(target: { readonly id: string; readonly completedAt: number | null }): void {
    if (target.completedAt !== null) {
        throw WorkflowError.of("JOB_BLOCKED", `cannot end job '${target.id}': ended already`);
    }
}
