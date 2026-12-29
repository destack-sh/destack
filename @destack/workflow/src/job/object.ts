import { relation, through, union } from "@destack/access";
import { machine, space } from "@destack/account/object";
import { Failure } from "@destack/error";
import { argument, plural, t } from "@destack/locale";
import { defineObject, expiring, field } from "@destack/object";
import { Retention, schema } from "@destack/schema";
import { Call } from "@destack/sync";

/** Placed work a space dispatches to a runner machine, ending with output, failure, or cancel. */
export const job = defineObject(
    {
        name: "job",
        plural: "jobs",
        title: t`${plural(argument("count"), { one: "job", other: "jobs" })}`,
        restore: "none",
        scope: space,
        fields: {
            /** The runner machine executing the job. */
            runner: field.subject(machine),
            /** The installation whose package declared the job, absent for builtin jobs. */
            installation: field.reference().optional(),
            /** The declared job function name to run. */
            function: field.string(),
            /** The JSON input passed to the handler. */
            input: field.json(schema.json()),
            /** The actor whose grants forwarded calls act under, absent when no callbacks run. */
            actor: field.subject().optional(),
            /** The handler's output once completed. */
            output: field.json(schema.json()).optional(),
            /** The failure once failed or cancelled. */
            failure: field.json(Failure).optional(),
            /** When the job ended, absent while open. */
            completedAt: field.time().optional(),
        },
        traits: [expiring([{ after: Retention.week, from: "completedAt" }])],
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
        create: method.create({
            fields: ["runner", "installation", "function", "input", "actor"],
        }),
        /** Forward a call as the job's actor for the runner, answering it unrecorded. */
        forward: method.mutation({
            permission: "end",
            input: schema.object({ call: Call }),
            output: schema.json(),
            prepared: schema.json(),
        }),
        /** Record a job's output once, as its runner returned it. */
        complete: method.mutation({
            permission: "end",
            input: schema.object({ output: schema.json() }),
            output: schema.object({}),
        }),
        /** Record a job's failure once, as its runner threw it. */
        fail: method.mutation({
            permission: "end",
            input: schema.object({ failure: Failure }),
            output: schema.object({}),
        }),
        /** Cancel an open job, stopping its runner's work. */
        cancel: method.mutation({
            title: t.context("action")`Cancel`,
            success: t`${argument("objects")} canceled`,
            failure: t`Could not cancel ${argument("objects")}`,
            icon: "x",
            permission: "write",
            input: schema.object({}),
            output: schema.object({}),
        }),
    }),
);
