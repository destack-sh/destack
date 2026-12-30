import type { SelectRecord } from "@destack/db";
import { contained, none, permission, principal, relation, union } from "@destack/access";
import { defineObject, field } from "@destack/object";
import { Retention, schema } from "@destack/schema";
import { AccountHandle } from "../address/handle.ts";
import { RegionCode } from "./region.ts";
import { sudo } from "../authentication/sudo.ts";
import { DisplayName } from "./display-name.ts";
import { trashable } from "@destack/object";
import { argument, plural, t } from "@destack/locale";

/** A membership in an organization: a relation to its users, granted by its managers. */
const MEMBERSHIP = { subjects: [principal.user], grantedBy: "manage" };

/** The relations of an organization's members. */
export const MEMBERSHIPS = ["owner", "admin", "billing", "member", "guest"] as const;
/** A relation of an organization's members. */
export type Membership = (typeof MEMBERSHIPS)[number];

/** An organization with accounts, and the people who are its members. */
export const organization = defineObject(
    {
        name: "organization",
        plural: "organizations",
        title: t`${plural(argument("count"), { one: "organization", other: "organizations" })}`,
        scope: "universe",
        fields: {
            /** The display name. */
            name: field.string(DisplayName).labeled(t.context("label")`name`),
            /** The logo image URL. */
            image: field
                .string(schema.url())
                .optional()
                .labeled(t.context("label")`logo`),
            /** What the organization is: a business, a family, a community or a school. */
            kind: field
                .enum(["business", "family", "community", "education"])
                .default("business")
                .labeled(t.context("label")`kind`),
            /** The account the charges of the organization's accounts consolidate to. */
            payer: field.string(schema.identifier("account")).guardWrite("bill"),
        },
        container: "scope",
        access: {
            relations: {
                owner: { ...MEMBERSHIP, grantedBy: "administer", isRequired: true },
                admin: MEMBERSHIP,
                billing: MEMBERSHIP,
                member: MEMBERSHIP,
                guest: MEMBERSHIP,
            },
            permissions: {
                read: union(
                    relation("owner"),
                    relation("admin"),
                    relation("billing"),
                    relation("member"),
                    relation("guest"),
                ),
                member: union(relation("owner"), relation("admin"), relation("member")),
                manage: union(relation("owner"), relation("admin")),
                bill: union(relation("owner"), relation("billing")),
                administer: relation("owner"),
                replicate: contained(principal.space),
                write: none(),
                delete: permission("administer"),
                restore: permission("administer"),
                place: none(),
                provision: none(),
            },
            relationships: { read: "read" },
            reserved: ["administer", "replicate", "place", "provision"],
            elevated: { delete: sudo, administer: sudo },
        },
        traits: [trashable({ within: Retention.month, by: "delete", restore: "restore" })],
    },
    (method) => ({
        list: method.list(),
        create: method.create({
            fields: ["name", "image", "kind"],
            input: schema.object({
                /** The handle the organization's account claims. */
                handle: AccountHandle,
                /** The jurisdiction the organization's account stores data in. */
                regionId: RegionCode,
            }),
            isPredicted: false,
        }),
        update: method.update({ fields: ["name", "image", "kind", "payer"] }),
    }),
);
/** A persisted organization. */
export type Organization = SelectRecord<typeof organization.table>;
