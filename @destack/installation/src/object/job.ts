import { relation, through, union } from "@destack/access";
import { machine, space } from "@destack/account/object";
import { Failure } from "@destack/error";
import { argument, plural, t } from "@destack/locale";
import { defineObject, field } from "@destack/object";
import { schema } from "@destack/schema";
import { ObjectReference } from "@destack/sync";
import { InstallationError } from "../error/index.ts";

/** Placed work a space dispatches to a runner machine, ending with output, failure, or cancel. */
export const job = defineObject(
    {
        name: "job",
        plural: "jobs",
        title: t`${plural(argument("count"), { one: "Job", other: "Jobs" })}`,
        scope: space,
        fields: {
            /** The runner machine executing the job. */
            runner: field.subject(machine),
            /** The registered handler name to run. */
            function: field.string(),
            /** The JSON input passed to the handler. */
            input: field.json(schema.json()),
            /** The handler's output once completed. */
            output: field.json(schema.json()).optional(),
            /** The failure once failed or cancelled. */
            failure: field.json(Failure).optional(),
            /** When the job ended, absent while open. */
            completedAt: field.time().optional(),
        },
        access: {
            relations: { runner: { subjects: [machine] } },
            permissions: {
                read: union(through("space", "read"), relation("runner")),
                create: through("space", "write"),
                write: through("space", "write"),
                end: relation("runner"),
            },
            reserved: ["end"],
        },
    },
    (method) => ({
        list: method.list(),
        create: method.create({ fields: ["runner", "function", "input"] }),
        /** Record a job's output once, as its runner returned it. */
        complete: method.mutation({
            title: t.context("action")`Complete`,
            permission: "end",
            input: schema.object({ output: schema.json() }),
            output: schema.object({}),
        }),
        /** Record a job's failure once, as its runner threw it. */
        fail: method.mutation({
            title: t.context("action")`Fail`,
            permission: "end",
            input: schema.object({ failure: Failure }),
            output: schema.object({}),
        }),
        /** Cancel an open job, stopping its runner's work. */
        cancel: method.mutation({
            title: t.context("action")`Cancel`,
            permission: "write",
            input: schema.object({}),
            output: schema.object({}),
        }),
    }),
).implement({
    methods: {
        // relate the runner machine so it can read and end the job
        create: {
            relate: (context) => {
                const { runner } = schema
                    .looseObject({ runner: ObjectReference })
                    .parse(context.input);

                return { relationships: [{ relation: "runner", subject: runner }] };
            },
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
                    InstallationError.of(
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

/** Refuse ending or cancelling a job that ended already. */
function requireOpen(target: { readonly id: string; readonly completedAt: number | null }): void {
    if (target.completedAt !== null) {
        throw InstallationError.of("JOB_BLOCKED", `cannot end job '${target.id}': ended already`);
    }
}
