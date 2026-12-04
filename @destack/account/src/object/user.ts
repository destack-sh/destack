import { anyone, Contact, none, principal, relation, union, Invitation } from "@destack/access";
import { and, eq, isNull, type Row, type SQL, type SelectRecord, Table } from "@destack/db";
import type { DatabaseConnection, Transaction } from "@destack/db/database";
import { defineObject, field, recoverable, shareable } from "@destack/object";
import { argument, LocaleTag, plural, t } from "@destack/locale";
import { type Identifier, schema, TimeZone } from "@destack/schema";
import { Subject } from "@destack/sync";
import { AccountHandle, HandleAvailability } from "../address/handle.ts";
import { sudo } from "../authentication/sudo.ts";
import { DisplayName } from "./display-name.ts";
import { Recipient } from "./recipient.ts";
import type {} from "@destack/package/import-meta";
import { AccountError } from "../error/error.ts";

/** The longest text a handle check accepts, beyond which nothing is a handle. */
const HANDLE_INPUT_LENGTH = 256;

/** A person, the user principal. */
export const user = defineObject(
    {
        name: "user",
        plural: "users",
        title: t`${plural(argument("count"), { one: "User", other: "Users" })}`,
        scope: "universe",
        fields: {
            /** The display name. */
            name: field.string(DisplayName),
            /** The primary email address, unique across users. */
            email: field.string(schema.email()).guard({ read: "self" }),
            /** Whether the user proved control of the email address. */
            emailVerified: field.boolean().default(false).guard({ read: "self" }),
            /** The profile image URL. */
            image: field.string().optional(),
            /** The login the sign-in provider knows the user by. */
            login: field.string().optional().guard({ read: "self" }),
            /** The time zone the user lives in, the OpenID Connect zoneinfo claim. */
            timeZone: field.string(TimeZone).guard({ read: "self" }),
            /** The language and region the user reads, public so spaces write to them in it. */
            locale: field.string(LocaleTag),
            /** Whether sign-in requires a second factor. */
            /** When the platform suspended the user, in UTC epoch milliseconds. */
            suspendedAt: field.time().optional().guard({ read: "self" }),
            /** The home space of the person's personal account, acting for them. */
            home: field.reference(principal.space).local(),
        },
        constraints: {
            email: { kind: "unique", on: ["email"] },
        },
        container: "scope",
        access: {
            represents: principal.user,
            relations: {
                self: { subjects: [principal.user] },
                // the person's home space, acting for them in their scope
                home: { subjects: [principal.space] },
                delegate: { subjects: [principal.user], grantedBy: "delegate" },
                public: { subjects: [anyone.all()] },
            },
            permissions: {
                // anyone reads a person's public profile, the person alone their private fields
                read: union(relation("self"), relation("public")),
                // the person's private fields
                self: relation("self"),
                // the person's home, following replicas on their behalf
                follow: relation("home"),
                // the person's home, reading where the person receives notifications
                recipient: relation("home"),
                update: relation("self"),
                delegate: relation("self"),
                impersonate: relation("delegate"),
                delete: relation("self"),
                // the platform's operators alone, never the person
                suspend: none(),
            },
            reserved: ["suspend"],
            elevated: { delegate: sudo, impersonate: sudo, delete: sudo, suspend: sudo },
        },
        traits: [
            recoverable({ within: { days: 30 }, by: "delete" }),
            shareable({ by: "delegate" }),
        ],
    },
    (method) => ({
        update: method.update("update", {
            fields: ["name", "image", "timeZone", "locale"],
        }),

        /** Refuse the person's sign-ins and tokens until resumed. */
        suspend: method.mutation({
            title: t.context("action")`Suspend`,
            permission: "suspend",
            isPredicted: false,
        }),
        /** Let a suspended person sign in again. */
        resume: method.mutation({
            title: t.context("action")`Resume`,
            permission: "suspend",
            isPredicted: false,
        }),
        suggestHandle: method.query({
            title: t.context("action")`Suggest handle`,
            permission: "read",
            output: schema.object({ handle: AccountHandle }),
        }),
        invited: method.query({
            title: t.context("action")`List invitations`,
            permission: "update",
            output: schema.object({
                /** The pending invitations to the user or the user's verified email. */
                items: schema.array(Invitation.schema),
            }),
        }),
        shared: method.query({
            title: t`List shared spaces`,
            permission: "update",
            output: schema.object({
                /** The addresses of the spaces of other accounts the user has a role in. */
                items: schema.array(schema.string().min(1)),
            }),
        }),
        /** Read where the person receives notifications beyond an inbox, and in which language. */
        recipient: method.query({
            title: t.context("action")`Read recipient`,
            permission: "recipient",
            output: Recipient,
        }),
        checkHandle: method.query({
            title: t.context("action")`Check handle`,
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

    /** Write a person's row as they sign up: completed, stamped now and homed at their home. */
    async signUp(transaction: Transaction, person: Row, home: string, now: number): Promise<Row> {
        // complete the row with its defaults, its times and its home
        const stamped = { ...person, homeId: home, createdAt: now, updatedAt: now };
        const row = Table.record(user.table, Table.completeRow(user.table, stamped));

        // write it through the log, as the person's replicas follow
        await transaction.write({ table: user.table, before: null, after: row });

        return row;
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
