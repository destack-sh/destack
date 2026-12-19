import { type Authentication, none, principal, through } from "@destack/access";
import {
    type AssertionKey,
    Bearer,
    type TokenTrust,
    type TokenVerification,
    TokenVerifier,
} from "@destack/access/token";
import type { Crypto, Environment } from "@destack/environment";
import { Scope } from "@destack/sync";
import { TABLE, type SelectRecord } from "@destack/db";
import type { DatabaseConnection, Snapshot } from "@destack/db/database";
import { EVERY_SCOPE, defineObject, field, nested, type Shape } from "@destack/object";
import { IdentityOperation, KeySet, PublicKey } from "@destack/identity";
import { Key } from "./key.ts";
import { Digest, schema } from "@destack/schema";
import { AccountError } from "../error/error.ts";
import { argument, plural, t } from "@destack/locale";

/** The longest signed operation, in characters: eight public keys with room to spare. */
const OPERATION_LENGTH = 16_384;

/** A signed identity operation, a compact JSON Web Signature. */
const SignedOperation = schema.string().min(1).max(OPERATION_LENGTH);

/** A space's or the universe's identity, the registry entry its signed operations change. */
export const identity = defineObject(
    {
        name: "identity",
        plural: "identities",
        title: t`${plural(argument("count"), { one: "identity", other: "identities" })}`,
        scope: "universe",
        key: "subject",
        fields: {
            /** The space or the universe the identity is of. */
            subject: field.string(schema.string().min(1)).immutable(),
        },
        access: {
            permissions: { read: none(), create: none(), write: none() },
        },
    },
    (method) => ({
        /** Start an identity with its first signed operation. */
        create: method.create({
            fields: ["subject"],
            input: schema.object({ operation: SignedOperation }),
            isPredicted: false,
        }),

        /** Read an identity, by its identifier or its subject. */
        get: method.get(),

        /** Read the keys that verify what the identity signs, as a JSON Web Key Set. */
        keys: method.query({
            title: t.context("action")`List keys`,
            permission: "read",
            output: KeySet,
        }),
    }),
);

/** A signed change of an identity's keys, in the identity's log. */
export const operation = defineObject(
    {
        name: "operation",
        identity: "identity-operation",
        plural: "operations",
        title: t`${plural(argument("count"), { one: "operation", other: "operations" })}`,
        scope: "universe",
        fields: {
            /** The position in the identity's log, from zero. */
            sequence: field.integer(),
            /** The digest of the signed operation, which the next operation refers to. */
            digest: field.string(Digest),
            /** The signed operation. */
            operation: field.string(SignedOperation),
            /** The signing rotation key's priority among the keys of the operation it follows. */
            priority: field.integer(),
            /** When the registry applied it, in UTC epoch milliseconds. */
            appliedAt: field.time(),
            /** Whether a higher-priority rotation key nullified it. */
            isNullified: field.boolean().default(false),
        },
        constraints: {
            sequence: { kind: "unique", on: ["parent", "sequence"] },
            digest: { kind: "index", on: ["digest"] },
        },
        access: {
            permissions: {
                read: through("parent", "read"),
                write: through("parent", "write"),
            },
        },
        traits: [nested({ in: identity, delete: "restrict", add: "write" })],
    },
    (method) => ({
        /** Append a signed operation to its identity's log, nullifying later ones it recovers. */
        create: method.create({
            fields: [],
            input: schema.object({ operation: SignedOperation }),
            isPredicted: false,
        }),

        /** Mark an operation nullified by a later one a higher-priority rotation key signed. */
        nullify: method.update({
            fields: ["isNullified"],
            visibility: "package",
            isPredicted: false,
        }),
    }),
);
/** An identity operation as its table stores it. */
export type Operation = SelectRecord<typeof operation.table>;

/** The reads of identities from their logs. */
export const Identity = {
    /** The object types of identities and their logs. */
    objects: [identity, operation],

    /** Every identity and its log at the universe, which tokens verify against. */
    shape(): Shape {
        return {
            scope: Scope.universe.id,
            queries: [
                identity.query({ scope: EVERY_SCOPE }),
                operation.query({ scope: EVERY_SCOPE }),
            ],
        };
    },

    /** List an identity's log in order, nullified operations included. */
    async log(reader: Pick<Snapshot, "read">, subject: string): Promise<Operation[]> {
        // read the subject's identity, none before its first operation
        const found = await reader.read(identity.table).findFirst({ where: { subject } });
        if (found === undefined) {
            return [];
        }

        return reader.read(operation.table).findMany({
            where: { parent: { id: found.id } },
            orderBy: { sequence: "asc" },
        });
    },

    /** Read an identity's state from its latest operation in force, absent before its first. */
    current(log: readonly Pick<Operation, "operation" | "digest" | "isNullified">[]) {
        // read the latest operation in force, which records the identity's whole key state
        const latest = log.findLast((entry) => !entry.isNullified);
        if (latest === undefined) {
            return undefined;
        }
        const { signingKeys, rotationKeys } = IdentityOperation.read(latest.operation);

        return { signingKeys, rotationKeys, digest: latest.digest };
    },

    /** Read a space's signing key by an assertion's thumbprint, absent for none. */
    async assertionKey(
        snapshot: Snapshot,
        thumbprint: string,
        spaceId: string,
        crypto: Crypto,
    ): Promise<AssertionKey | undefined> {
        // find the key among the space's current signing keys
        const current = Identity.current(await Identity.log(snapshot, spaceId));
        const thumbprints = await Promise.all(
            (current?.signingKeys ?? []).map(async (key) => ({
                key,
                thumbprint: await PublicKey.thumbprint(key, crypto),
            })),
        );
        const found = thumbprints.find((entry) => entry.thumbprint === thumbprint);

        return found === undefined
            ? undefined
            : {
                  id: thumbprint,
                  subject: principal.space.reference(Scope.universe.id, spaceId),
                  publicKey: found.key,
              };
    },

    /** Read the key set verifying what an identity signs, refusing one without operations. */
    async keys(reader: Pick<Snapshot, "read">, subject: string, crypto: Crypto): Promise<KeySet> {
        const found = Identity.current(await Identity.log(reader, subject));
        if (found === undefined) {
            throw AccountError.of("IDENTITY_NOT_FOUND", `identity of '${subject}' not found`);
        }

        return PublicKey.keySet(found.signingKeys, crypto);
    },

    /** Resolve an issuer to the universe's or a space's trust in its current keys, else absent. */
    async trust(
        reader: Pick<Snapshot, "read">,
        issuer: string,
        universe: string,
    ): Promise<TokenTrust | undefined> {
        // read the issuing universe or space, distrusting any other issuer
        const space = schema.identifier("space").safeParse(issuer);
        const signer =
            issuer === universe
                ? { authority: { kind: "universe" } as const, subject: Scope.universe.id }
                : space.success
                  ? {
                        authority: { kind: "space", space: space.data } as const,
                        subject: space.data,
                    }
                  : undefined;
        if (signer === undefined) {
            return undefined;
        }

        // trust its current signing keys, refusing an identity without operations
        const found = Identity.current(await Identity.log(reader, signer.subject));
        if (found === undefined) {
            throw AccountError.of(
                "IDENTITY_NOT_FOUND",
                `identity of '${signer.subject}' not found`,
            );
        }

        return { authority: signer.authority, keys: { keys: found.signingKeys } };
    },

    /** Build a token verifier caching issuer trust by the identity tables' commit versions. */
    verifier(
        database: DatabaseConnection,
        universe: () => string | Promise<string>,
        environment: Pick<Environment, "crypto" | "telemetry">,
        options: { readonly isUniverseOnly?: boolean } = {},
    ): TokenVerifier {
        // cache per-issuer trust while the identity and operation tables' commit versions match
        const watched = [identity.table[TABLE].sqlName, operation.table[TABLE].sqlName];
        const snapshot = database.snapshot();
        let cache:
            | { readonly stamp: string; readonly entries: Map<string, TokenTrust | undefined> }
            | undefined;

        return new TokenVerifier({
            issuers: async (issuer) => {
                // reuse the cached trust when the identity tables have not committed since
                const stamp = database.cacheVersions(watched)?.join(",");
                if (stamp !== undefined && cache?.stamp === stamp && cache.entries.has(issuer)) {
                    return cache.entries.get(issuer);
                }

                // resolve the issuer's trust and store it under the current table commit stamp
                const expected = await universe();
                const resolved =
                    options.isUniverseOnly === true && issuer !== expected
                        ? undefined
                        : await Identity.trust(snapshot, issuer, expected);
                if (stamp !== undefined) {
                    const entries =
                        cache?.stamp === stamp
                            ? cache.entries
                            : new Map<string, TokenTrust | undefined>();
                    entries.set(issuer, resolved);
                    cache = { stamp, entries };
                }

                return resolved;
            },
            environment,
        });
    },

    /** Verify a request's bearer token and a machine token's key, absent without a token. */
    async authenticate(
        snapshot: Snapshot,
        request: Request,
        verifier: TokenVerifier,
        verification: TokenVerification,
    ): Promise<Authentication | undefined> {
        // call anonymously without a bearer token
        const token = Bearer.token(request.headers.get("authorization"));
        if (token === undefined) {
            return undefined;
        }

        // verify the token, and the key of a machine's token
        const authentication = await verifier.verify(token, verification);
        await Key.requireActive(snapshot, authentication.credential, verification.now);

        return authentication;
    },
};
