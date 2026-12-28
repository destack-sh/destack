import { AuthenticationAssurance, principal, relation, through, union } from "@destack/access";
import type { PersonCredential, SignInCredential } from "@destack/access/token";
import type { SelectRecord } from "@destack/db";
import type { Snapshot, Transaction } from "@destack/db/database";
import { argument, plural, t } from "@destack/locale";
import { defineObject, expiring, field, type MethodCall } from "@destack/object";
import type { ObjectStore } from "@destack/object/server";
import { canonicalize, type Identifier, present, schema } from "@destack/schema";
import { type Call, RequestId, Scope } from "@destack/sync";
import { client } from "./client.ts";
import { Session, session } from "./session.ts";
import { user } from "./user.ts";

/** A person's session at a space, which the space follows to know that they are signed in. */
export const spaceSession = defineObject(
    {
        name: "space-session",
        plural: "spaceSessions",
        title: t`${plural(argument("count"), { one: "space session", other: "space sessions" })}`,
        scope: user,
        fields: {
            /** The space. */
            space: field.reference(principal.space).immutable(),
            /** The browser session it was opened in, absent for one a computer opened. */
            session: field.reference(session, { delete: "cascade" }).local().optional(),
            /** The computer's client that opened it, or the browser's once bound. */
            client: field.reference(principal.client).optional(),
            /** The origin the browser stores the space's data at, absent for a computer's. */
            origin: field.string(schema.url()).optional(),
            /** The person's verified email address, which shares may name. */
            email: field.string(schema.email()).optional(),
            /** How strongly and recently the person signed in, absent for a computer's. */
            assurance: field.json(AuthenticationAssurance).optional(),
            /** The time the browser session expires, absent for a computer's. */
            expiresAt: field.time().optional(),
            /** The time the person signed out or withdrew the client. */
            revokedAt: field.time().optional(),
        },
        constraints: {
            space: { kind: "index", on: ["space"] },
            session: { kind: "index", on: ["session"] },
            client: { kind: "index", on: ["client"] },
        },
        access: {
            relations: { space: { subjects: [principal.space] } },
            permissions: {
                read: through("user", "act"),
                list: union(through("user", "act"), relation("space")),
                write: through("user", "act"),
            },
        },
        traits: [
            expiring([
                { after: { milliseconds: 0 }, from: "expiresAt" },
                { after: { days: 1 }, from: "revokedAt" },
            ]),
        ],
    },
    (method) => ({
        list: method.list(),
        create: method.create({
            fields: ["space", "session", "client", "origin", "email", "assurance", "expiresAt"],
            visibility: "package",
            isPredicted: false,
        }),
        /** Link it to the browser's client, whose revocation ends it too. */
        link: method.update({ visibility: "package", fields: ["client"] }),
        /** Follow the person's email address, their latest sign-in and its expiry. */
        renew: method.update({
            visibility: "package",
            fields: ["email", "assurance", "expiresAt"],
        }),
        revoke: method.update({ visibility: "package", fields: ["revokedAt"] }),
    }),
);
/** A stored session at a space. */
export type SpaceSession = SelectRecord<typeof spaceSession.table>;

/** What a session at a space follows of its person and their sign-in. */
type Renewal = Pick<SpaceSession, "email" | "assurance" | "expiresAt">;

/** The openings, reads and ends of sessions at spaces. */
export const SpaceSession = {
    /** Open a person's session at a space in their browser session or client, or renew it. */
    async open(
        objects: Pick<ObjectStore, "mutate" | "as" | "environment">,
        reader: Pick<Snapshot, "read">,
        opened: {
            readonly user: Identifier<"user">;
            readonly space: Identifier<"space">;
            readonly credential: SignInCredential;
            readonly origin?: string;
        },
        transaction?: Transaction,
    ): Promise<void> {
        // renew one that is open
        const { space, credential, origin } = opened;
        const standing = await SpaceSession.find(reader, opened);
        const renewal = await SpaceSession.renewal(reader, opened.user, credential);
        if (standing !== undefined) {
            const calls = SpaceSession.renew(standing, renewal);
            if (calls.length > 0) {
                await objects.mutate(
                    objects.as(spaceSession),
                    { id: RequestId.create(objects.environment), calls },
                    transaction === undefined ? {} : { transaction },
                );
            }

            return;
        }

        // open it until the browser session expires
        const within = session.identifies(credential)
            ? { session: session.reference(opened.user, credential) }
            : { client: principal.client.reference(Scope.universe.id, credential) };
        const call = spaceSession.call("create", {
            ...spaceSession.in(opened.user),
            space: principal.space.reference(Scope.universe.id, space),
            ...within,
            ...(origin === undefined ? {} : { origin }),
            ...renewal,
        });
        await objects.mutate(
            objects.as(spaceSession),
            { id: RequestId.create(objects.environment), calls: [call] },
            transaction === undefined ? {} : { transaction },
        );
    },

    /** Renew a session at a space that differs from what it follows. */
    renew(row: SpaceSession, renewal: Renewal): Call[] {
        const isCurrent =
            row.email === renewal.email &&
            row.expiresAt === renewal.expiresAt &&
            canonicalize(row.assurance) === canonicalize(renewal.assurance);

        return isCurrent
            ? []
            : [spaceSession.call("renew", { ...spaceSession.target(row), ...renewal })];
    },

    /** Read what a session at a space follows: the person's email address and their sign-in. */
    async renewal(
        reader: Pick<Snapshot, "read">,
        userId: Identifier<"user">,
        signIn: SignInCredential,
    ): Promise<Renewal> {
        const person = present(
            await reader.read(user.table).findFirst({ where: { id: userId } }),
            `the user '${userId}'`,
        );
        const current = session.identifies(signIn)
            ? await reader.read(session.table).findFirst({
                  where: { id: session.identifier(signIn) },
              })
            : undefined;

        return {
            email: person.emailVerified ? person.email : null,
            assurance:
                current === undefined
                    ? null
                    : (Session.assurance(current, await Session.isEnrolled(reader, userId)) ??
                      null),
            expiresAt: current?.expiresAt ?? null,
        };
    },

    /** Find a person's open session at a space by itself, their browser session or their client. */
    async find(
        reader: Pick<Snapshot, "read">,
        opened: {
            readonly user: Identifier<"user">;
            readonly space: Identifier<"space">;
            readonly credential: PersonCredential;
        },
    ): Promise<SpaceSession | undefined> {
        return await reader.read(spaceSession.table).findFirst({
            where: {
                scope: opened.user,
                space: { id: opened.space },
                revokedAt: { isNull: true },
                ...SpaceSession.within(opened.credential),
            },
        });
    },

    /** Match the sessions at spaces of a credential. */
    within(credential: PersonCredential) {
        // match one session at a space
        if (spaceSession.identifies(credential)) {
            return { id: spaceSession.identifier(credential) };
        }
        // match those of a browser session
        else if (session.identifies(credential)) {
            return { session: { id: session.identifier(credential) } };
        }
        // match those of a client
        else {
            return { client: { id: client.identifier(credential) } };
        }
    },

    /** End the sessions at spaces of a browser session, a client or a person. */
    async revoke(
        context: Pick<MethodCall, "read" | "mutate" | "self" | "now">,
        where:
            | { readonly session: { readonly id: Identifier<"session"> } }
            | { readonly client: { readonly id: Identifier<"client"> } }
            | { readonly scope: Identifier<"user"> },
    ): Promise<void> {
        const rows = await context.read(spaceSession).findMany({
            where: { AND: [where, { revokedAt: { isNull: true } }] },
        });
        await context.mutate(
            context.self,
            rows.map((row) =>
                spaceSession.call("revoke", {
                    ...spaceSession.target(row),
                    revokedAt: context.now,
                }),
            ),
        );
    },
};
