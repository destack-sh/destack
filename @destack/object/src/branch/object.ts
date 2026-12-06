import { none, principal, relation, through, union } from "@destack/access";
import { LogPosition } from "@destack/db";
import { schema } from "@destack/schema";
import { Call, ObjectTypeReference, Subject } from "@destack/sync";
import { ObjectError } from "../error/error.ts";
import { field } from "../field/field.ts";
import { defineObject } from "../object/object.ts";
import { Branch } from "./branch.ts";
import { BranchType } from "./type.ts";
import { changeRequest } from "../approval/request.ts";
import { nested, shareable } from "../trait/index.ts";
import { argument, plural, t } from "@destack/locale";

/** The longest branch title, a sentence's worth. */
const MAX_TITLE_LENGTH = 200;

/** The most calls one push appends, a long editing session's worth. */
const MAX_PUSHED_CALLS = 1000;

/** A line of calls off a space's main line, merged by replaying them. */
export const branch = defineObject(
    {
        name: "branch",
        plural: "branches",
        title: t`${plural(argument("count"), { one: "Branch", other: "Branches" })}`,
        scope: [principal.space],
        fields: {
            /** The branch's title. */
            title: field.string(schema.string().min(1).max(MAX_TITLE_LENGTH)),
            /** The person who created the branch. */
            author: field.reference(principal.user).caller(),
            /** Whether the branch is open, or merged or discarded for good. */
            state: field.enum(["open", "merged", "discarded"]).default("open"),
            /** The log position of the main line the branch starts from. */
            base: field.json(LogPosition),
            /** The log position the branch's rows were last built at. */
            built: field.json(LogPosition),
            /** The SQL names of the tables the branch's calls read or write. */
            tables: field.json(schema.array(schema.string())).default([]),
        },
        attachments: [changeRequest.attach({ by: "approve" })],
        access: {
            relations: {
                /** People who read, push to and review the branch. */
                collaborator: { subjects: [principal.user] },
            },
            permissions: {
                read: union(relation("author"), relation("collaborator")),
                push: union(relation("author"), relation("collaborator")),
                merge: none(),
                approve: union(relation("author"), relation("collaborator")),
                discard: relation("author"),
                share: relation("author"),
                rebuild: none(),
            },
        },
        traits: [shareable({ by: "share" })],
    },
    (method) => ({
        create: method.create("push", { fields: ["title"] }),
        /** Append calls to an open branch as the caller's, and put their rows over the branch's. */
        push: method.mutation({
            title: t.context("action")`Push`,
            permission: "push",
            input: schema.object({
                /** The calls to append, in order. */
                calls: schema.array(Call).min(1).max(MAX_PUSHED_CALLS),
            }),
        }),

        /** Merge an open branch: run its calls in one mutation as their authors and close it. */
        merge: method.mutation({ title: t.context("action")`Merge`, permission: "merge" }),

        /** Run some of an open branch's calls on the main line, keeping the rest. */
        pick: method.mutation({
            title: t.context("action")`Pick`,
            permission: "merge",
            input: schema.object({
                /** The positions of the calls to run. */
                positions: schema.array(schema.number().int().positive()).min(1),
            }),
        }),
        /** Drop some of an open branch's calls without running them, keeping the rest. */
        drop: method.mutation({
            title: t.context("action")`Drop`,
            permission: "push",
            input: schema.object({
                /** The positions of the calls to drop. */
                positions: schema.array(schema.number().int().positive()).min(1),
            }),
        }),
        /** Close an open branch without replaying its calls. */
        discard: method.mutation({ title: t.context("action")`Discard`, permission: "discard" }),

        /** Rebuild an open branch's rows once the main line changed a table they read. */
        rebuild: method.mutation({
            title: t.context("action")`Rebuild`,
            permission: "rebuild",
            visibility: "package",
        }),
    }),
).implement({
    methods: {
        create: async (call, next) => {
            // start the branch at the mutation's base position
            const position = call.base;

            return next(call.with({ input: { ...call.input, base: position, built: position } }));
        },
        push: async (call) => {
            // refuse a closed branch and calls the served types refuse
            const target = branchType.requireOpen(call.target);
            for (const entry of call.input.calls) {
                branchType.resolve(call.objects, entry, call.scope);
            }

            // append the calls and replay only them over the branch's rows
            const opened = new Branch(branchType, call, target.id);
            const appended = await opened.append(call, call.input.calls);

            return call.update(await opened.build(call, target, appended, await opened.rows()));
        },
        merge: {
            expand: async (context) => [
                ...(await new Branch(branchType, context, context.target.id).entries()).values(),
            ],
            handle: async (context) => {
                // refuse calls pushed after the server's expansion read them
                const target = branchType.requireOpen(context.target);
                const opened = new Branch(branchType, context, target.id);
                const expansion = context.expansion;
                if (expansion !== undefined && (await opened.count()) !== expansion.length) {
                    throw ObjectError.of(
                        "MERGE_BLOCKED",
                        "cannot merge the branch: has calls the merge did not run",
                    );
                }

                // drop the rows the merge wrote for real and close the branch
                await opened.store(context, []);

                return context.update({ state: "merged" });
            },
        },
        pick: {
            expand: async (context) => [
                ...(
                    await new Branch(branchType, context, context.target.id).entries(
                        context.input.positions,
                    )
                ).values(),
            ],
            handle: async (context) => {
                // remove the calls the expansion ran, refusing those it did not read
                const target = branchType.requireOpen(context.target);
                const opened = new Branch(branchType, context, target.id);
                await opened.remove(context, context.input.positions);

                // replay the rest over the main line, which now holds the picked calls' changes
                return context.update(
                    await opened.build(context, target, [...(await opened.entries()).values()], []),
                );
            },
        },
        drop: async (call) => {
            // remove the calls, then replay the rest over the main line
            const target = branchType.requireOpen(call.target);
            const opened = new Branch(branchType, call, target.id);
            await opened.remove(call, call.input.positions);

            return call.update(
                await opened.build(call, target, [...(await opened.entries()).values()], []),
            );
        },
        discard: async (call) => {
            // drop the branch's rows and close it
            const target = branchType.requireOpen(call.target);
            await new Branch(branchType, call, target.id).store(call, []);

            return call.update({ state: "discarded" });
        },
        rebuild: async (call) => {
            // leave a closed branch, which its controller found stale while open
            const target = call.target;
            if (target.state !== "open") {
                return target;
            }

            // replay every call over the main line
            const opened = new Branch(branchType, call, target.id);

            return call.update(
                await opened.build(call, target, [...(await opened.entries()).values()], []),
            );
        },
    },
});

/** One call of a branch, in the order it replays. */
export const branchEntry = defineObject(
    {
        name: "branch-entry",
        plural: "branchEntries",
        title: t`${plural(argument("count"), { one: "Branch entry", other: "Branch entries" })}`,
        scope: [principal.space],
        fields: {
            /** The call's place on the branch. */
            position: field.integer(),
            /** The package-qualified object type. */
            type: field.json(ObjectTypeReference),
            /** The method's name, such as create. */
            method: field.string(),
            /** The method's input, as the call recorded it. */
            input: field.json(schema.jsonObject()),
            /** The release of the object type's package the call was made against. */
            release: field.string(),
            /** The edition of the method's input the call was made against. */
            edition: field.integer(),
            /** The principal who made the call, whom a merge records as its caller. */
            author: field.subject(),
            /** The actors the author called through, none for a direct call. */
            actors: field.json(schema.array(Subject)).default([]),
        },
        constraints: {
            position: { kind: "unique", on: ["parent", "position"] },
        },
        access: {
            permissions: { read: through("parent", "read"), record: through("parent", "push") },
        },
        traits: [nested({ in: branch, delete: "cascade", add: "push" })],
    },
    (method) => ({
        create: method.create("record", {
            visibility: "package",
            fields: [
                "position",
                "type",
                "method",
                "input",
                "release",
                "edition",
                "author",
                "actors",
            ],
        }),
        delete: method.delete("record", { visibility: "package" }),
    }),
);

/** A change a branch makes to one row over the main line, as its calls leave the row. */
export const branchChange = defineObject(
    {
        name: "branch-change",
        plural: "branchChanges",
        title: t`${plural(argument("count"), { one: "Branch change", other: "Branch changes" })}`,
        scope: [principal.space],
        fields: {
            /** The SQL name of the row's table. */
            table: field.string(),
            /** The row's key columns. */
            key: field.json(schema.jsonObject()),
            /** The row as the branch leaves it, absent when the branch removes it. */
            after: field.json(schema.jsonObject()).optional(),
            /** The main line's row the branch replaces, absent when the branch creates it. */
            before: field.json(schema.jsonObject()).optional(),
        },
        access: {
            permissions: { read: through("parent", "read"), record: through("parent", "push") },
        },
        traits: [nested({ in: branch, delete: "cascade", add: "push" })],
    },
    (method) => ({
        create: method.create("record", {
            visibility: "package",
            fields: ["table", "key", "after", "before"],
        }),
        update: method.update("record", { visibility: "package", fields: ["after", "before"] }),
        delete: method.delete("record", { visibility: "package" }),
    }),
);

/** A space's branch types. */
export const branchType = new BranchType({
    object: branch,
    entry: branchEntry,
    change: branchChange,
});
