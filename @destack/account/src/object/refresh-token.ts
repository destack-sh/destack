import { AuthenticationAssurance, none } from "@destack/access";
import { and, eq, type SelectRecord, Table } from "@destack/db";
import type { DatabaseConnection, Transaction } from "@destack/db/database";
import type { Environment } from "@destack/environment";
import { defineObject, field, expiring } from "@destack/object";
import type { ObjectStore } from "@destack/object/server";
import { Digest, present, schema } from "@destack/schema";
import { RequestId } from "@destack/sync";
import { Credential } from "../credential/credential.ts";
import { factor } from "./factor.ts";
import { type OAuthConsent, oauthConsent } from "./oauth-consent.ts";
import { user } from "./user.ts";
import { argument, plural, t } from "@destack/locale";

/** How long a refresh token lives unused: thirty days, after which the person signs in again. */
const REFRESH_TOKEN_MILLISECONDS = 30 * 24 * 60 * 60_000;

/** The states of a refresh token: live, then rotated into its successor (RFC 9700 4.14.2). */
export const REFRESH_TOKEN_STATUSES = ["live", "rotated"] as const;

/** A token a client renews its access with, rotated at each use (RFC 6749 6). */
export const refreshToken = defineObject(
    {
        name: "refresh-token",
        plural: "refreshTokens",
        title: t`${plural(argument("count"), { one: "refresh token", other: "refresh tokens" })}`,
        scope: user,
        fields: {
            /** The SHA-256 digest of the token. */
            digest: field.string(Digest).sensitive("deterministic"),
            /** The family the token rotates within: the code, device or session it began with. */
            family: field.string(),
            /** The consent the token rests on, whose revocation ends it. */
            consent: field.reference(oauthConsent, { delete: "cascade" }).local(),
            /** The granted OAuth scopes. */
            scopes: field.json(schema.array(schema.string())),
            /** The package the renewed access tokens are for, as its resource (RFC 8707). */
            resource: field.string().optional(),
            /** How the person authenticated when the family began, kept across renewals. */
            assurance: field.json(AuthenticationAssurance).optional(),
            /** Whether the token renews, or was spent on its successor. */
            status: field.enum(REFRESH_TOKEN_STATUSES),
            /** The digest of the successor its client drew, absent for one the issuer drew. */
            successor: field.string(Digest).sensitive("deterministic").optional(),
            /** When the token lapses. */
            expiresAt: field.time(),
        },
        constraints: {
            digest: { kind: "unique", on: ["digest"] },
            family: { kind: "index", on: ["family"] },
            expiry: { kind: "index", on: ["expiresAt"] },
        },
        access: {
            permissions: { create: none(), write: none(), delete: none() },
        },
        traits: [expiring([{ after: { milliseconds: 0 }, from: "expiresAt" }])],
    },
    (method) => ({
        /** Issue a token in a family. */
        create: method.create({
            fields: [
                "digest",
                "family",
                "consent",
                "scopes",
                "resource",
                "assurance",
                "status",
                "expiresAt",
            ],
            visibility: "package",
            isPredicted: false,
        }),
        /** Spend a token on its successor, refusing one spent before. */
        rotate: method.mutation({
            permission: "write",
            visibility: "package",
            input: schema.object({
                /** The digest of the successor the client drew, absent for one the issuer drew. */
                successor: Digest.exactOptional(),
            }),
        }),
        /** Remove a token, as its family ends. */
        delete: method.delete({ visibility: "package" }),
    }),
);
/** A stored refresh token. */
export type RefreshToken = SelectRecord<typeof refreshToken.table>;

/** The refresh tokens of consents, rotated at each use within a family (RFC 9700 4.14.2). */
export const RefreshToken = {
    /** Issue a refresh token of a consent in a family, answering one its client did not draw. */
    async issue(
        objects: Pick<ObjectStore, "mutate" | "as">,
        terms: {
            /** The consent the token rests on. */
            readonly row: OAuthConsent;
            /** The family the token joins. */
            readonly family: string;
            /** The granted OAuth scopes. */
            readonly scopes: readonly string[];
            /** The package the renewed access tokens are for. */
            readonly resource?: string | undefined;
            /** How the person authenticated when the family began. */
            readonly assurance?: AuthenticationAssurance | undefined;
            /** The token the new one succeeds, spent in the same mutation. */
            readonly rotating?: RefreshToken | undefined;
            /** The digest of the new token its client drew, absent for one to draw here. */
            readonly successor?: Digest | undefined;
        },
        environment: Pick<Environment, "clock" | "crypto" | "random">,
        transaction: Transaction,
    ): Promise<string | undefined> {
        // draw the token unless its client did, then store its digest, spending its predecessor with it
        const { rotating, successor } = terms;
        const drawn =
            successor === undefined
                ? await Credential.create("refresh-token", environment)
                : undefined;
        await objects.mutate(
            objects.as(refreshToken),
            {
                id: RequestId.create(environment),
                calls: [
                    ...(rotating === undefined
                        ? []
                        : [
                              refreshToken.call("rotate", {
                                  ...refreshToken.target(rotating),
                                  ...(successor === undefined ? {} : { successor }),
                              }),
                          ]),
                    refreshToken.call("create", {
                        ...refreshToken.in(terms.row.scope),
                        digest: present(successor ?? drawn?.digest, "the new token's digest"),
                        family: terms.family,
                        consent: oauthConsent.reference(terms.row.scope, terms.row.id),
                        scopes: [...terms.scopes],
                        resource: terms.resource ?? null,
                        assurance: terms.assurance ?? null,
                        status: "live",
                        expiresAt: environment.clock.now() + REFRESH_TOKEN_MILLISECONDS,
                    }),
                ],
            },
            { transaction },
        );

        return drawn?.secret;
    },

    /** Spend a refresh token without a successor, as a renewal dropping the offline scope does. */
    async spend(
        objects: Pick<ObjectStore, "mutate" | "as">,
        rotating: RefreshToken | undefined,
        environment: Pick<Environment, "clock" | "random">,
        transaction: Transaction,
    ): Promise<undefined> {
        if (rotating !== undefined) {
            await objects.mutate(
                objects.as(refreshToken),
                {
                    id: RequestId.create(environment),
                    calls: [refreshToken.call("rotate", refreshToken.target(rotating))],
                },
                { transaction },
            );
        }

        return undefined;
    },

    /** Find an unexpired refresh token by its digest, with the consent it rests on. */
    async find(
        token: string,
        database: DatabaseConnection,
        environment: Pick<Environment, "clock" | "crypto">,
    ): Promise<{ readonly row: RefreshToken; readonly consent: OAuthConsent } | undefined> {
        // read the token by its digest, and its consent
        const digest = await Digest.of(token, environment.crypto);
        const [found] = await database
            .select()
            .from(refreshToken.table)
            .where(eq(refreshToken.table.digest, digest))
            .limit(1);
        const row = found === undefined ? undefined : Table.record(refreshToken.table, found);
        if (row === undefined || row.expiresAt <= environment.clock.now()) {
            return undefined;
        }
        const consent = await database
            .snapshot()
            .read(oauthConsent.table)
            .findFirst({ where: { id: row.consent.id } });

        return { row, consent: present(consent, `the consent of refresh token ${row.id}`) };
    },

    /** Read how the person authenticated, without a mailed code once they have a factor. */
    async assurance(
        row: RefreshToken,
        database: DatabaseConnection,
    ): Promise<AuthenticationAssurance | undefined> {
        // leave a token without a sign-in
        const { assurance } = row;
        if (assurance === null) {
            return undefined;
        }

        // lower a sign-in older than the person's first factor
        const first = await database
            .snapshot()
            .read(factor.table)
            .findFirst({ where: { scope: row.scope }, orderBy: { createdAt: "asc" } });
        const isBefore = first !== undefined && first.createdAt > assurance.authenticatedAt;

        return isBefore ? { ...assurance, level: 1 } : assurance;
    },

    /** Report whether a spent token's successor is unused, so its client may ask again. */
    async isRepeatable(
        spent: RefreshToken,
        successor: Digest,
        database: DatabaseConnection,
    ): Promise<boolean> {
        // read the successor by its digest in the token's family
        const { table } = refreshToken;
        const [next] = await database
            .select({ status: table.status })
            .from(table)
            .where(and(eq(table.digest, successor), eq(table.family, spent.family)))
            .limit(1);

        return next?.status === "live";
    },

    /** Revoke a family's tokens, as a replayed code or token reveals a theft (RFC 9700 4.14.2). */
    async revoke(
        objects: Pick<ObjectStore, "mutate" | "as">,
        database: DatabaseConnection,
        family: Pick<RefreshToken, "scope" | "family">,
        environment: Pick<Environment, "clock" | "random">,
    ): Promise<void> {
        // remove every token of the family
        const rows = await database
            .snapshot()
            .read(refreshToken.table)
            .findMany({ where: { scope: family.scope, family: family.family } });
        await objects.mutate(objects.as(refreshToken), {
            id: RequestId.create(environment),
            calls: rows.map((row) => refreshToken.call("delete", refreshToken.target(row))),
        });
    },
};
