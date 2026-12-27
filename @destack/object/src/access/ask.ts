import { grantersOf, none, principal, relation, Role, union } from "@destack/access";
import type { SelectRecord } from "@destack/db";
import { argument, plural, t } from "@destack/locale";
import { schema } from "@destack/schema";
import { field } from "../field/field.ts";
import { defineObject } from "../object/object.ts";
import { presentable } from "../trait/index.ts";
import { role } from "./role.ts";

/** The longest note with a request, a short message's worth. */
const NOTE_LENGTH = 500;

/** The roles a person may ask for, all but owner, by the permission each gives. */
export const REQUEST_ROLES = [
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
            attributes: { "object-package-id": "string" },
            permissions: {
                read: union(relation("requester"), grantersOf("object")),
                open: relation("requester"),
                decide: grantersOf("object"),
                withdraw: relation("requester"),
                settle: none(),
            },
            reserved: ["read", "open", "decide", "withdraw"],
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
);

/** A stored access request. */
export type AccessRequest = SelectRecord<typeof accessRequest.table>;
