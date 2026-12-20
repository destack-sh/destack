import { testIdentity } from "../../src/test/index.ts";
import { schema } from "@destack/schema";
import { relation, through, union, principal } from "@destack/access";
import { defineDatabase } from "@destack/db";
import { definePackage } from "@destack/object";
import { defineObject, field } from "../../src/index.ts";
import { user } from "./schema.ts";
import { space } from "../../src/test/space.ts";
import { tablesOf } from "../../src/index.ts";
import objectPackage from "../../src/package.ts";
import { invitation } from "../../src/access/index.ts";
import { nested, trashable, shareable } from "../../src/index.ts";
import { argument, plural, t } from "@destack/locale";

/** A body of work in a space, planned by its members and followed by its viewers. */
export const project = defineObject(
    {
        name: "project",
        plural: "projects",
        title: t`${plural(argument("count"), { one: "project", other: "projects" })}`,
        scope: space,
        fields: {
            owner: field.reference(principal.user).caller().hidden(),
            name: field.string(schema.string().min(1).max(200)),
        },
        access: {
            relations: {
                member: {
                    subjects: [user],
                },
                viewer: {
                    subjects: [user],
                },
            },
            permissions: {
                read: union(relation("owner"), relation("member"), relation("viewer")),
                write: union(relation("owner"), relation("member")),
                manage: relation("owner"),
            },
            reserved: ["manage"],
        },
        traits: [trashable({ within: { days: 30 }, by: "manage" }), shareable({ by: "manage" })],
    },
    (method) => ({
        create: method.create({ permission: "manage" }),
        update: method.update({ permission: "manage" }),
    }),
);

/** A piece of work in a project, done by its assignee. */
export const task = defineObject(
    {
        name: "task",
        plural: "tasks",
        title: t`${plural(argument("count"), { one: "task", other: "tasks" })}`,
        scope: space,
        fields: {
            author: field.reference(principal.user).caller(),
            title: field.string(schema.string().min(1).max(500)),
            assignee: field.reference(principal.user).optional(),
            due: field.time().optional(),
            priority: field.enum(["low", "normal", "high", "urgent"]).default("normal"),
            budget: field.number().optional().guard({ read: "manage", write: "manage" }),
            origin: field.reference().optional(),
            status: field.state({
                initial: "open",
                final: ["done", "cancelled"],
                transitions: {
                    start: { from: ["open"], to: "active", permission: "work" },
                    complete: { from: ["open", "active"], to: "done", permission: "work" },
                    cancel: { from: ["open", "active"], to: "cancelled", permission: "write" },
                    reopen: { from: ["done", "cancelled"], to: "open", permission: "work" },
                },
            }),
        },
        access: {
            permissions: {
                read: union(relation("assignee"), through("parent", "read")),
                work: union(relation("assignee"), through("parent", "write")),
                write: through("parent", "write"),
                manage: through("parent", "manage"),
            },
        },
        traits: [nested({ in: project, delete: "cascade", add: "write" })],
    },
    (method) => ({
        create: method.create(),
        update: method.update(),
        delete: method.delete(),
    }),
);

/** A remark on a task, made and read by the task's readers. */
export const remark = defineObject(
    {
        name: "remark",
        plural: "remarks",
        title: t`${plural(argument("count"), { one: "remark", other: "remarks" })}`,
        scope: space,
        fields: {
            author: field.reference(principal.user).caller(),
            text: field.string(schema.string().min(1).max(10_000)),
        },
        access: {
            permissions: { read: through("parent", "read"), write: relation("author") },
        },
        traits: [nested({ in: task, delete: "cascade", add: "read" })],
    },
    (method) => ({
        create: method.create({ permission: "read" }),
        update: method.update(),
        delete: method.delete(),
    }),
);

/** Projects, tasks and remarks, with their sharing and sync. */
export const tasksPackage = definePackage({
    ...testIdentity,
    objects: [project, task, remark, invitation],
});

/** The database of one space's projects, tasks and remarks. */
export const tasksDatabase = defineDatabase({
    name: "main",
    ...tablesOf({
        packages: [objectPackage, { objects: { project, task, remark }, tables: [] }],
        follows: [],
        tables: [],
    }),
});
