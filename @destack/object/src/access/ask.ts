import {
    AccessContext,
    Caller,
    grantersOf,
    none,
    PermissionReference,
    principal,
    relation,
    Role,
    union,
} from "@destack/access";
import type { SelectRecord } from "@destack/db";
import { argument, plural, t } from "@destack/locale";
import { present, schema } from "@destack/schema";
import { ObjectError } from "../error/error.ts";
import { field } from "../field/field.ts";
import { defineObject } from "../object/object.ts";
import { presentable } from "../trait/index.ts";
import { Shareable } from "../trait/shareable.ts";
import { relationship } from "./relationship.ts";
import { role } from "./role.ts";

/** The longest note with a request, a short message's worth. */
const NOTE_LENGTH = 500;

/** The roles a person may ask for, all but owner, by the permission each gives. */
const ASKED = [
    { role: Role.VIEWER, name: "read" },
    { role: Role.COMMENTER, name: "comment" },
    { role: Role.EDITOR, name: "write" },
] as const;

/** A person's request for a role on an object, which whoever shares the object answers. */
export const accessRequest = defineObject(
    {
        name: "access-request",
        plural: "access-requests",
        title: t`${plural(argument("count"), { one: "access request", other: "access requests" })}`,
        scope: [principal.space],
        fields: {
            /** Who asks. */
            requester: field
                .subject()
                .caller()
                .labeled(t.context("label")`requested by`),
            /** The object they ask for. */
            object: field
                .reference()
                .local()
                .immutable()
                .inverse("accessRequests")
                .labeled(t.context("label")`object`),
            /** The role they ask for, the one given once approved. */
            role: field
                .reference(() => role)
                .default(Role.VIEWER.id)
                .labeled(t.context("label")`role`),
            /** What they write with it. */
            note: field
                .string(schema.string().max(NOTE_LENGTH))
                .optional()
                .labeled(t.context("label")`note`),
            /** Whether the request is open, approved, rejected or withdrawn. */
            state: field
                .state({
                    initial: "open",
                    final: ["approved", "rejected", "withdrawn"],
                    transitions: {
                        approve: {
                            title: t.context("action")`Approve`,
                            icon: "check",
                            from: ["open"],
                            to: "approved",
                            permission: "decide",
                        },
                        reject: {
                            title: t.context("action")`Reject`,
                            icon: "x",
                            from: ["open"],
                            to: "rejected",
                            permission: "decide",
                        },
                        withdraw: {
                            title: t.context("action")`Withdraw`,
                            icon: "undo-2",
                            from: ["open"],
                            to: "withdrawn",
                            permission: "withdraw",
                        },
                        settle: {
                            from: ["open"],
                            to: "approved",
                            permission: "settle",
                            visibility: "package",
                        },
                    },
                })
                .labeled(t.context("label")`status`),
        },
        constraints: {
            requester: { kind: "unique", on: ["requester", "object"] },
        },
        access: {
            permissions: {
                read: union(relation("requester"), grantersOf("object")),
                open: relation("requester"),
                decide: grantersOf("object"),
                withdraw: relation("requester"),
                settle: none(),
            },
            reserved: ["open", "withdraw"],
        },
        traits: [presentable({ title: "object", icon: "lock" })],
    },
    (method) => ({
        create: method.create({
            title: t.context("action")`Request access`,
            icon: "lock",
            // ask the home, as the person's device lacks the object
            isPredicted: false,
            permission: "open",
            fields: ["object", "role", "note"],
            onConflict: { key: "requester", update: ["note"] },
        }),
        list: method.list(),
    }),
).implement({
    methods: {
        create: async (context, next) => {
            // require a role below owner
            const { object, role: asked = Role.VIEWER } = context.input;
            if (!ASKED.some(({ role: each }) => each.id === asked.id)) {
                throw ObjectError.of(
                    "INPUT_INVALID",
                    `role '${asked.id}' is invalid: must be viewer, commenter or editor`,
                    {
                        data: { issues: [] },
                    },
                );
            }

            // require an object people share through roles
            const type = context.requireType(object);
            if (Shareable.of(type.declared) === undefined) {
                throw ObjectError.of(
                    "OBJECT_INVALID",
                    `object '${object.id}' is invalid: must be shared by role`,
                );
            }

            // require the object
            const found = await context.read(type.table).findFirst({ where: { id: object.id } });
            if (found === undefined) {
                throw ObjectError.of("OBJECT_NOT_FOUND", `${object.type} '${object.id}' not found`);
            }

            // open an answered request again, with the role asked for now
            const row = await next();
            if (row.state !== "open") {
                return await context.at(row).update({ state: "open", role: asked });
            }
            // refuse to change the role of an open one, which its approver may be reading
            else if (row.role.id !== asked.id) {
                throw ObjectError.of(
                    "OBJECT_BLOCKED",
                    `cannot change request '${row.id}': it is open`,
                );
            }

            return row;
        },
        approve: async (context, next) => {
            // share the object as the approver, with the role asked for
            const { object, role: asked, requester } = context.target;
            await context.mutate(context.caller, [
                relationship.call("create", {
                    object: { ...object, scope: context.scope },
                    role: asked,
                    subject: requester,
                }),
            ]);

            return await next();
        },
    },
    controllers: [
        {
            name: "settle",
            when: { state: "open" },
            // settle again as the object is shared
            reads: [
                { table: relationship.table, fields: ["roleId"], on: { objectId: "objectId" } },
            ],
            reconcile: async ({ rows, now, store: { authorizer }, database, mutate }) => {
                const snapshot = database.snapshot();
                for (const row of rows) {
                    // check whether the person has what they ask for by now
                    const { name } = present(
                        ASKED.find((each) => each.role.id === row.role.id),
                        `the permission of role '${row.role.id}'`,
                    );
                    const { packageId, type } = row.object;
                    const target = { ...row.object, scope: row.scope };
                    const access = await authorizer.resolve(
                        snapshot,
                        authorizer.chain.governingScope(target),
                        AccessContext.of(Caller.of(row.requester), now),
                    );
                    const { isAllowed } = await authorizer.check(
                        snapshot,
                        PermissionReference.parse({ packageId, type, name }),
                        target,
                        access,
                    );

                    // settle the request
                    if (isAllowed) {
                        await mutate([accessRequest.call("settle", accessRequest.target(row))]);
                    }
                }
            },
        },
    ],
});

/** A stored access request. */
export type AccessRequest = SelectRecord<typeof accessRequest.table>;
