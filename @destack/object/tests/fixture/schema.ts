import { type ObjectOf, defineObject, field } from "../../src/index.ts";

import { relation, through, union, principal } from "@destack/access";
import { defineDatabase } from "@destack/db";
import { schema } from "@destack/schema";
import { space } from "../../src/test/space.ts";
import { tablesOf } from "../../src/index.ts";
import objectPackage from "../../src/package.ts";
import { nested, numbered, trashable, shareable } from "../../src/index.ts";
import { argument, plural, t } from "@destack/locale";

/** People, the user principal the example objects reference. */
export const user = defineObject({
    name: "user",
    plural: "users",
    title: t`${plural(argument("count"), { one: "User", other: "Users" })}`,
    scope: "universe",
    fields: { name: field.string(schema.string().min(1)) },
    access: {
        represents: principal.user,
        permissions: [],
    },
});

/** Notes stacks declare by name. */
export const note = defineObject(
    {
        name: "note",
        plural: "notes",
        title: t`${plural(argument("count"), { one: "Note", other: "Notes" })}`,
        scope: space,
        fields: { title: field.string() },
        access: {
            permissions: ["write"],
        },
    },
    (method) => ({
        create: method.create("write"),
        get: method.get("write"),
        update: method.update("write", { fields: ["title"] }),
        delete: method.delete("write"),
    }),
);

/** Labels referencing declared notes by name. */
export const label = defineObject(
    {
        name: "label",
        plural: "labels",
        title: t`${plural(argument("count"), { one: "Label", other: "Labels" })}`,
        scope: space,
        fields: { note: field.reference(note, { delete: "restrict" }), text: field.string() },
        access: {
            permissions: ["write"],
        },
    },
    (method) => ({
        create: method.create("write"),
        get: method.get("write"),
        update: method.update("write", { fields: ["text"] }),
        delete: method.delete("write"),
    }),
);

/** Teams of users within a space that tasks may list as viewers. */
export const team = defineObject({
    name: "team",
    plural: "teams",
    title: t`${plural(argument("count"), { one: "Team", other: "Teams" })}`,
    scope: space,
    fields: { owner: field.reference(principal.user).caller() },
    access: {
        relations: { member: { subjects: [user] } },
        permissions: { read: relation("owner"), write: relation("owner") },
    },
    traits: [shareable({ by: "write" })],
});

/** Tasks callers manage through methods within a space. */
export const task = defineObject(
    {
        name: "task",
        plural: "tasks",
        title: t`${plural(argument("count"), { one: "Task", other: "Tasks" })}`,
        scope: space,
        fields: {
            owner: field.reference(principal.user).caller(),
            title: field.string(schema.string().min(1).max(512)),
            archived: field.boolean().default(false),
            token: field.string().sensitive().optional(),
            estimate: field
                .integer()
                .labeled(t`Estimate`)
                .optional()
                .guard({ read: "plan", write: "plan" }),
            origin: field.reference().optional(),
            current: field
                .reference((): ObjectOf<{ identity: "task-version" }> => taskVersion, {
                    delete: "null",
                })
                .optional(),
            status: field.state({
                initial: "open",
                final: ["done"],
                transitions: {
                    complete: { from: ["open"], to: "done", permission: "write" },
                    reopen: { from: ["done"], to: "open", permission: "write" },
                },
            }),
        },
        access: {
            attributes: { title: "string" },
            relations: {
                viewer: { subjects: [user, principal.installation, team.members("member")] },
                editor: { subjects: [user] },
            },
            permissions: {
                read: union(relation("owner"), relation("viewer"), relation("editor")),
                write: union(relation("owner"), relation("editor")),
                plan: relation("owner"),
                tidy: through("scope", "share"),
            },
        },
        traits: [trashable({ within: { minutes: 1 }, by: "write" }), shareable({ by: "write" })],
    },
    (method) => ({
        create: method.create("write", { fields: ["title"] }),
        update: method.update("write", { fields: ["title", "estimate", "current"] }),
        archive: method.mutation({ title: t`Archive`, permission: "write" }),
        export: method.mutation({
            title: t`Export`,
            permission: "write",
            prepared: schema.string(),
        }),
        archiveAll: method.mutation({
            title: t`Archive all`,
            permission: "tidy",
            target: "scope",
            output: schema.object({
                /** The tasks archived. */
                archived: schema.number().int().nonnegative(),
            }),
        }),
    }),
);

/** Comments on a task, deleted with it. */
export const comment = defineObject({
    name: "comment",
    plural: "comments",
    title: t`${plural(argument("count"), { one: "Comment", other: "Comments" })}`,
    scope: space,
    fields: { text: field.string(schema.string().min(1)) },
    access: {
        permissions: ["read", "write"],
    },
    traits: [nested({ in: task, delete: "cascade", add: "write" })],
});

/** Versions of a task's title, numbered within it, added but never changed. */
export const taskVersion = defineObject(
    {
        name: "task-version",
        plural: "taskVersions",
        title: t`${plural(argument("count"), { one: "Task version", other: "Task versions" })}`,
        scope: space,
        fields: { title: field.string(schema.string().min(1)) },
        access: {
            permissions: { read: through("parent", "read"), add: through("parent", "write") },
        },
        traits: [
            nested({ in: task, delete: "cascade", add: "write" }),
            numbered({ within: "parent" }),
        ],
    },
    (method) => ({ create: method.create("add") }),
);

/** Copies of a task's title stored in an external store, which each creation prepares. */
export const taskCopy = defineObject(
    {
        name: "task-copy",
        plural: "taskCopies",
        title: t`${plural(argument("count"), { one: "Task copy", other: "Task copies" })}`,
        scope: space,
        fields: { title: field.string(schema.string().min(1)) },
        access: {
            permissions: { read: through("parent", "read"), write: through("parent", "write") },
        },
        traits: [nested({ in: task, delete: "cascade", add: "write" })],
    },
    (method) => ({
        create: method.create("write", {
            prepared: schema.string(),
        }),
    }),
);

/** Folders nested in folders. */
export const folder = defineObject(
    {
        name: "folder",
        plural: "folders",
        title: t`${plural(argument("count"), { one: "Folder", other: "Folders" })}`,
        scope: space,
        fields: { name: field.string(schema.string().min(1)) },
        access: {
            permissions: ["read", "write"],
        },
        traits: [nested({ in: "self", optional: true, add: "write" })],
    },
    (method) => ({
        draw: method.mutation({
            title: t`Draw`,
            permission: "write",
            target: "scope",
            output: schema.object({
                /** A task identifier the call generated. */
                id: schema.string(),
                /** The numbers the call drew. */
                draws: schema.array(schema.number()),
            }),
        }),
    }),
);

/** The example database with the objects, their access and the journal journal. */
export const objectDatabase = defineDatabase({
    name: "main",
    ...tablesOf({
        packages: [
            objectPackage,
            { objects: { task, team, comment, taskVersion, taskCopy, folder }, tables: [] },
        ],
        follows: [],
        tables: [space.table, note.table, label.table],
    }),
});
