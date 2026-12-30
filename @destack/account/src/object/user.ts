import {
    anyone,
    Contact,
    none,
    principal,
    permission,
    relation,
    union,
    Invitation,
    Relationship,
} from "@destack/access";
import { and, eq, isNull, type SQL, type SelectRecord } from "@destack/db";
import type { DatabaseConnection } from "@destack/db/database";
import {
    defineObject,
    field,
    presentable,
    trashable,
    shareable,
    suspendable,
} from "@destack/object";
import { argument, LocaleTag, plural, t } from "@destack/locale";
import { type Identifier, Retention, schema, TimeZone } from "@destack/schema";
import { Subject } from "@destack/sync";
import { AccountHandle, HandleAvailability } from "../address/handle.ts";
import { sudo } from "../authentication/sudo.ts";
import { DisplayName } from "./display-name.ts";
import { Recipient } from "./recipient.ts";
import { AccountError } from "../error/error.ts";

/** The largest picture of a person: 5 MiB, a 2000 px square JPEG with room to spare. */
export const PICTURE_BYTES = 5 * 1024 * 1024;

/** The longest text a handle check accepts, beyond which nothing is a handle. */
const HANDLE_INPUT_LENGTH = 256;

/** A person, the user principal. */
export const user = defineObject(
    {
        name: "user",
        plural: "users",
        title: t`${plural(argument("count"), { one: "user", other: "users" })}`,
        scope: "universe",
        fields: {
            /** The display name. */
            name: field.string(DisplayName).labeled(t.context("label")`name`),
            /** The primary email address, unique across users. */
            email: field
                .string(schema.email())
                .labeled(t.context("label")`email`)
                .guard({ read: "act" }),
            /** Whether the user proved control of the email address. */
            emailVerified: field.boolean().default(false).guard({ read: "act" }).hidden(),
            /** The login the sign-in provider knows the user by. */
            login: field.string().optional().guard({ read: "act" }).hidden(),
            /** The time zone the user lives in, public. */
            timeZone: field
                .string(TimeZone)
                .labeled(t.context("label")`time zone`)
                .described(t`Apps show times in this zone.`),
            /** The language and region the user reads, public. */
            locale: field
                .string(LocaleTag)
                .labeled(t.context("label")`language`)
                .described(t`Apps and emails use this language.`),
            /** The home space of the person's personal account, acting for them. */
            home: field
                .reference(principal.space)
                .local()
                .labeled(t.context("label")`home`),
        },
        constraints: {
            email: { kind: "unique", on: ["email"] },
        },
        container: "scope",
        access: {
            represents: principal.user,
            relations: {
                self: { subjects: [principal.user] },
                home: { subjects: [principal.space] },
                delegate: { subjects: [principal.user], grantedBy: "delegate" },
                public: { subjects: [anyone.all()] },
            },
            permissions: {
                list: union(permission("read"), relation("public")),
                read: relation("self"),
                act: relation("self"),
                write: relation("self"),
                follow: relation("self"),
                open: relation("self"),
                contact: relation("home"),
                delegate: relation("self"),
                impersonate: relation("delegate"),
                delete: relation("self"),
                restore: relation("self"),
                manage: none(),
                resume: permission("manage"),
            },
            reserved: [
                "manage",
                "act",
                "write",
                "follow",
                "open",
                "delegate",
                "delete",
                "restore",
                "resume",
            ],
            elevated: { delegate: sudo, impersonate: sudo, delete: sudo, manage: sudo },
            suspended: ["resume"],
        },
        traits: [
            presentable({
                title: "name",
                icon: { accept: ["image/*"], size: PICTURE_BYTES },
                color: true,
            }),
            trashable({ within: Retention.month, by: "delete", restore: "restore" }),
            shareable({ by: "delegate" }),
            suspendable({ by: "manage", resume: "resume", read: "act" }),
        ],
    },
    (method) => ({
        get: method.get({ permission: "list" }),
        update: method.update({
            fields: ["name", "icon", "color", "timeZone", "locale"],
        }),

        suggestHandle: method.query({
            title: t.context("action")`Suggest handle`,
            isHidden: true,
            permission: "read",
            output: schema.object({ handle: AccountHandle }),
        }),
        invitations: method.query({
            title: t.context("action")`List invitations`,
            isHidden: true,
            permission: "open",
            output: schema.object({
                /** The pending invitations to the user or the user's verified email. */
                items: schema.array(Invitation.schema),
            }),
        }),
        accept: method.mutation({
            title: t.context("action")`Accept invitation`,
            success: t.context("label")`Invitation accepted`,
            failure: t`Could not accept the invitation`,
            icon: "check",
            permission: "open",
            input: schema.object({
                /** The invitation to accept, one of the user's. */
                invitation: schema.identifier("invitation"),
            }),
            output: Relationship.schema,
        }),
        /** Read where the person receives notifications beyond an inbox, and in which language. */
        recipient: method.query({
            title: t.context("action")`Read recipient`,
            isHidden: true,
            permission: "contact",
            output: Recipient,
        }),
        /** Read how the person is in a space, null where they are not, or only as anyone may be. */
        membership: method.query({
            title: t.context("action")`Read membership`,
            isHidden: true,
            permission: "contact",
            input: schema.object({
                /** The space. */
                space: schema.identifier("space"),
            }),
            // a member has a role on the space, and a collaborator a share of something in it alone
            output: schema.enum(["member", "collaborator"]).nullable(),
        }),
        checkHandle: method.query({
            title: t.context("action")`Check handle`,
            isHidden: true,
            permission: "read",
            input: schema.object({
                /** The handle as the user typed it. */
                handle: schema.string().max(HANDLE_INPUT_LENGTH),
            }),
            output: schema.object({
                /** The handle checked. */
                handle: schema.string(),
                /** Whether the handle is free, taken, or not a handle at all. */
                availability: HandleAvailability,
            }),
        }),
    }),
);
/** A persisted user record. */
export type User = SelectRecord<typeof user.table>;

/** Users: their access at birth, their identification and their standing. */
export const User = {
    /** Build a person's access at birth: shown to anyone, owning their scope as its principal. */
    creation() {
        return { relationships: [{ relation: "public", subject: anyone.reference("*", "*") }] };
    },

    /** Read the user of a subject key, refusing another principal's key. */
    identify(key: string): Identifier<"user"> {
        const subject = Subject.read(key);
        if (!principal.user.is(subject)) {
            throw AccountError.of("PERSON_NOT_FOUND", `person '${key}' not found`);
        }

        return schema.identifier("user").parse(subject.id);
    },

    /** Match the active users: unsuspended and undeleted. */
    isActive(): SQL {
        return and(isNull(user.table.suspendedAt), isNull(user.table.deletedAt));
    },

    /** Report whether a user may sign in: unsuspended and undeleted. */
    async maySignIn(database: DatabaseConnection, userId: string): Promise<boolean> {
        const [active] = await database
            .select({ id: user.table.id })
            .from(user.table)
            .where(and(eq(user.table.id, schema.identifier("user").parse(userId)), User.isActive()))
            .limit(1);

        return active !== undefined;
    },

    /** Read a user's contacts: their email address once verified. */
    async contacts(database: DatabaseConnection, userId: string): Promise<Contact[]> {
        const [row] = await database
            .select({ email: user.table.email, emailVerified: user.table.emailVerified })
            .from(user.table)
            .where(eq(user.table.id, schema.identifier("user").parse(userId)))
            .limit(1);
        if (row === undefined) {
            throw AccountError.of("USER_NOT_FOUND", `user '${userId}' not found`);
        }

        return row.emailVerified && row.email !== null ? [Contact.email(row.email)] : [];
    },
};
