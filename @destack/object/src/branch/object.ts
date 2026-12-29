import { none, principal, relation, through, union } from "@destack/access";
import { schema } from "@destack/schema";
import { Call, ObjectTypeReference, Subject } from "@destack/sync";
import { field } from "../field/field.ts";
import { defineObject } from "../object/object.ts";
import { BranchType } from "./type.ts";
import { grantRequest } from "../access/request.ts";
import { nested, shareable, Undoable } from "../trait/index.ts";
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
        title: t`${plural(argument("count"), { one: "branch", other: "branches" })}`,
        scope: [principal.space],
        fields: {
            /** The branch's title. */
            title: field.string(schema.string().min(1).max(MAX_TITLE_LENGTH)),
            /** The person who created the branch. */
            author: field.reference(principal.user).caller(),
            /** Whether the branch is open, or merged or discarded for good. */
            state: field.enum(["open", "merged", "discarded"]).default("open"),
            /** The log position of the main line the branch starts from. */
            base: field.position(),
            /** The log position the branch's rows were last built at, absent after a restore. */
            built: field.position().optional(),
            /** The SQL names of the tables the branch's calls read or write. */
            tables: field.json(schema.array(schema.string())).default([]),
        },
        attachments: [grantRequest.attach({ by: "approve" })],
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
                manage: relation("author"),
                rebuild: none(),
            },
            reserved: ["discard", "manage"],
            private: {},
        },
        traits: [shareable({ by: "manage" })],
    },
    (method) => ({
        create: method.create({ permission: "push", fields: ["title"] }),
        /** Append calls to an open branch as the caller's, and put their rows over the branch's. */
        push: method.mutation({
            title: t.context("action")`Push`,
            isHidden: true,
            success: t`Changes added to ${argument("objects")}`,
            failure: t`Could not add the changes to ${argument("objects")}`,
            permission: "push",
            input: schema.object({
                /** The calls to append, in order. */
                calls: schema.array(Call).min(1).max(MAX_PUSHED_CALLS),
            }),
            inverse: Undoable.nested,
        }),

        /** Merge an open branch: run its calls in one mutation as their authors and close it. */
        merge: method.mutation({
            title: t.context("action")`Merge`,
            success: t`${argument("objects")} merged`,
            failure: t`Could not merge ${argument("objects")}`,
            icon: "git-merge",
            permission: "merge",
        }),

        /** Run some of an open branch's calls on the main line, keeping the rest. */
        pick: method.mutation({
            title: t.context("action")`Pick`,
            success: t`Some changes of ${argument("objects")} merged`,
            failure: t`Could not merge the changes of ${argument("objects")}`,
            icon: "cherry",
            permission: "merge",
            input: schema.object({
                /** The positions of the calls to run. */
                positions: schema.array(schema.number().int().positive()).min(1),
            }),
        }),
        /** Drop some of an open branch's calls without running them, keeping the rest. */
        drop: method.mutation({
            title: t.context("action")`Drop`,
            isHidden: true,
            success: t`Some changes of ${argument("objects")} dropped`,
            failure: t`Could not drop the changes of ${argument("objects")}`,
            permission: "push",
            input: schema.object({
                /** The positions of the calls to drop. */
                positions: schema.array(schema.number().int().positive()).min(1),
            }),
        }),
        /** Close an open branch without replaying its calls. */
        discard: method.mutation({
            title: t.context("action")`Discard`,
            success: t`${argument("objects")} discarded`,
            failure: t`Could not discard ${argument("objects")}`,
            icon: "trash",
            permission: "discard",
        }),

        /** Rebuild an open branch's rows once the main line changed a table they read. */
        rebuild: method.mutation({
            permission: "rebuild",
            visibility: "package",
        }),
    }),
);

/** One call of a branch, in the order it replays. */
export const branchEntry = defineObject(
    {
        name: "branch-entry",
        plural: "branchEntries",
        title: t`${plural(argument("count"), { one: "branch entry", other: "branch entries" })}`,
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
            permissions: { read: through("parent", "read"), write: through("parent", "push") },
        },
        traits: [nested({ in: branch, delete: "cascade", add: "push" })],
    },
    (method) => ({
        create: method.create({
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
        delete: method.delete({ visibility: "package" }),
    }),
);

/** A change a branch makes to one row over the main line, as its calls leave the row. */
export const branchChange = defineObject(
    {
        name: "branch-change",
        plural: "branchChanges",
        restore: "none",
        title: t`${plural(argument("count"), { one: "branch change", other: "branch changes" })}`,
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
            permissions: { read: through("parent", "read"), write: through("parent", "push") },
        },
        traits: [nested({ in: branch, delete: "cascade", add: "push" })],
    },
    (method) => ({
        create: method.create({
            visibility: "package",
            fields: ["table", "key", "after", "before"],
        }),
        update: method.update({ visibility: "package", fields: ["after", "before"] }),
        delete: method.delete({ visibility: "package" }),
    }),
);

/** A space's branch types. */
export const branchType = new BranchType({
    object: branch,
    entry: branchEntry,
    change: branchChange,
});
