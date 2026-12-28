import type { Environment } from "@destack/environment";
import type { Keyring } from "@destack/identity";
import { CallError, Limits } from "@destack/object";
import type { ObjectStore } from "@destack/object/server";
import type { DatabaseConnection, Transaction } from "@destack/db/database";
import { Digest, type Identifier, schema } from "@destack/schema";
import { type Call, RequestId } from "@destack/sync";
import { AccountError } from "../error/error.ts";
import { and, eq, type Select, Table } from "@destack/db";
import type { challenge } from "../object/challenge.ts";
import {
    type AuthenticatorCredential,
    type Factor,
    factor,
    type FactorCredential,
} from "../object/factor.ts";
import { recoveryCode } from "../object/recovery-code.ts";
import { type SecurityEvent, securityEvent } from "../object/security-event.ts";
import { Session } from "../object/session.ts";
import { user } from "../object/user.ts";
import { Totp } from "./totp.ts";
import { Credential } from "../credential/credential.ts";
import { ANSWER_MILLISECONDS, VerificationStore } from "./verification.ts";
import { refusal, type RelyingParty } from "./passkey.ts";
import type { FactorAnswer, FactorRegistration, PasskeyAssertion } from "./request.ts";

/** The label the keyring seals each factor's secret under, with its user as context. */
const FACTOR_LABEL = "@destack/account/factor";

/** The bytes of a TOTP secret, RFC 4226 4's recommended 160 bits. */
const SECRET_BYTES = 20;

/** The recovery codes an enrollment issues, each usable once. */
const RECOVERY_CODE_COUNT = 10;

/** The base32 characters of each half of a recovery code. */
const RECOVERY_HALF = 5;

/** The RFC 4648 base32 alphabet authenticator apps read secrets in. */
const BASE32 = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";

/** The bits each base32 character encodes. */
const BASE32_BITS = 5;

/** The issuer authenticator apps list a factor under. */
const ISSUER = "Destack";

/** The codes a person tries over all factors: 5 per 15 minutes, 480 a day of a million. */
const CODE_RATE = { count: 5, every: { minutes: 15 } } as const;

/** The name of the limit on tried codes. */
const CODE_LIMIT = "factor-code";

/** What a new factor's first answer is checked against, stored until it arrives. */
export const FactorEnrollment = schema.discriminatedUnion("kind", [
    schema.object({
        /** A new passkey. */
        kind: schema.literal("passkey"),
        /** The challenge its device answers. */
        challenge: schema.string(),
    }),
    schema.object({
        /** A new authenticator app. */
        kind: schema.literal("authenticator"),
        /** The sealed secret the app shows codes of. */
        secret: schema.string(),
    }),
]);
/** What a new factor's first answer is checked against. */
export type FactorEnrollment = schema.Infer<typeof FactorEnrollment>;

/** What factors are read, checked and written with. */
export interface FactorOptions {
    /** The account database with the factors. */
    readonly database: DatabaseConnection;
    /** The account objects, which write factors and recovery codes. */
    readonly objects: Pick<ObjectStore, "mutate" | "as">;
    /** The keyring sealing the secrets of authenticator apps. */
    readonly keyring: Keyring;
    /** The universe as passkeys know it. */
    readonly party: RelyingParty;
    /** The clock, WebCrypto and randomness of codes. */
    readonly environment: Pick<Environment, "clock" | "crypto" | "random">;
}

/** One person's factors and recovery codes. */
export class FactorStore {
    /** The person. */
    readonly userId: Identifier<"user">;
    /** What the factors are read, checked and written with. */
    readonly #options: FactorOptions;
    /** The used challenges. */
    readonly #verifications: VerificationStore;

    /** Open a person's factors. */
    constructor(userId: string, options: FactorOptions) {
        this.userId = user.identifier(userId);
        this.#options = options;
        this.#verifications = new VerificationStore(options.database, options.environment);
    }

    /** List the factors, of one kind if given. */
    async list(kind?: Factor["kind"]): Promise<Factor[]> {
        const { scope, kind: column } = factor.table;
        const rows = await this.#options.database
            .select()
            .from(factor.table)
            .where(and(eq(scope, this.userId), kind === undefined ? undefined : eq(column, kind)));

        return rows.map((row) => Table.record(factor.table, row));
    }

    /** Draw a secret for a new authenticator app, answering it sealed and as the app reads it. */
    async secret(email: string): Promise<{ readonly secret: string; readonly uri: string }> {
        // seal a drawn secret under the person
        const { environment, keyring } = this.#options;
        const drawn = environment.random.bytes(SECRET_BYTES);
        const secret = await keyring.encrypt(drawn, this.#label());

        // describe it as authenticator apps read it (Key Uri Format)
        const uri = new URL(`otpauth://totp/${encodeURIComponent(`${ISSUER}:${email}`)}`);
        uri.searchParams.set("secret", base32(drawn));
        uri.searchParams.set("issuer", ISSUER);

        return { secret, uri: uri.href };
    }

    /** Check the first answer of a new factor. */
    async register(
        registration: FactorRegistration,
        enrollment: FactorEnrollment,
    ): Promise<Pick<Factor, "credentialId" | "credential">> {
        // check a new passkey against its challenge
        if (registration.kind === "passkey" && enrollment.kind === "passkey") {
            return this.#options.party.register(registration.registration, enrollment.challenge);
        }
        // check a new app's code against its secret
        else if (registration.kind === "authenticator" && enrollment.kind === "authenticator") {
            const { secret } = enrollment;
            const enrolled = { kind: "authenticator", secret, lastStep: 0 } as const;

            return {
                credentialId: null,
                credential: await this.#step(enrolled, registration.code),
            };
        }
        // refuse the answer of another kind
        else {
            throw AccountError.of(
                "CHALLENGE_UNAUTHENTICATED",
                `authentication required: missing enrollment of a new ${registration.kind}`,
            );
        }
    }

    /** Add a checked factor, answering the recovery codes issued with the first one. */
    async add(
        title: string,
        checked: Pick<Factor, "credentialId" | "credential">,
        signIn: Session,
    ): Promise<readonly string[] | undefined> {
        // describe the factor
        const { database, environment } = this.#options;
        const now = environment.clock.now();
        const { credentialId, credential } = checked;
        const added = factor.call("create", {
            ...factor.in(this.userId),
            kind: credential.kind,
            title,
            ...(credentialId === null ? {} : { credentialId }),
            credential,
            usedAt: now,
        });

        // add it, with recovery codes for the first one
        return database
            .commit(async (transaction) => {
                // issue recovery codes, or require the confirmation a person with a factor needs
                const known = await transaction
                    .read(factor.table)
                    .findFirst({ where: { scope: this.userId } });
                if (known !== undefined) {
                    const assurance = Session.assurance(signIn, true);
                    Session.requireSudo({ session: signIn, assurance }, now);
                }
                const issued = known === undefined ? await this.#issue(transaction) : undefined;
                await this.#mutate([added, ...(issued?.calls ?? [])], transaction);

                return issued?.codes;
            })
            .catch((error: unknown) => {
                throw CallError.of(error)?.code === "CONFLICT"
                    ? AccountError.of("FACTOR_EXISTS", `the ${credential.kind} already exists`)
                    : error;
            });
    }

    /** Replace the recovery codes, refusing a person without a factor. */
    async renew(): Promise<readonly string[]> {
        // require a factor the codes stand in for
        if ((await this.list()).length === 0) {
            throw AccountError.of("FACTOR_NOT_FOUND", "the person's factor not found");
        }

        // issue new codes in place of the old ones
        return this.#options.database.commit(async (transaction) => {
            const { codes, calls } = await this.#issue(transaction);
            await this.#mutate([...calls, this.#event("recovery-codes-renewed")], transaction);

            return codes;
        });
    }

    /** Accept an answer once, naming the method it proves. */
    async accept(
        answer: FactorAnswer,
        challenge: string | undefined,
    ): Promise<"webauthn" | "totp" | "recovery"> {
        // check a passkey, which nobody guesses
        if (answer.kind === "passkey") {
            await this.#assert(answer.assertion, challenge);

            return "webauthn";
        }

        // count a code before checking it
        await this.#count();

        // check an app's code
        if (answer.kind === "authenticator") {
            const [row] = await this.list("authenticator");
            if (row?.credential.kind !== "authenticator") {
                throw AccountError.of("FACTOR_NOT_FOUND", "the person's authenticator not found");
            }
            await this.#use(row, await this.#step(row.credential, answer.code));

            return "totp";
        }
        // spend a recovery code
        else {
            await this.#recover(answer.code);

            return "recovery";
        }
    }

    /** Accept an answer by one of the person's passkeys. */
    async #assert(assertion: PasskeyAssertion, challenge: string | undefined): Promise<void> {
        // find the person's passkey, refusing one of somebody else
        const passkeys = await this.list("passkey");
        const row = passkeys.find(({ credentialId }) => credentialId === assertion.id);
        if (row?.credential.kind !== "passkey" || challenge === undefined) {
            throw refusal();
        }

        // check the answer, use up its challenge, then record it
        const { party } = this.#options;
        const credential = await party.authenticate(assertion, row.credential, challenge);
        await this.#verifications.spend(challenge);
        await this.#use(row, credential);
    }

    /** Check an app's code, answering the credential after it. */
    async #step(credential: AuthenticatorCredential, code: string) {
        // open the secret
        const { environment, keyring } = this.#options;
        const secret = await keyring.decrypt(credential.secret, this.#label());

        // accept a step after the last one
        const totp = await Totp.of(secret, environment.crypto);
        const lastStep = await totp.verify(code, credential.lastStep, environment);

        return { ...credential, lastStep };
    }

    /** Record an accepted answer, refusing it when another was accepted since the row was read. */
    async #use(row: Factor, credential: FactorCredential): Promise<void> {
        const used = factor.call("use", {
            ...factor.target(row),
            revision: row.revision,
            credential,
            usedAt: this.#options.environment.clock.now(),
        });
        await this.#mutate([used]).catch((error: unknown) => {
            throw CallError.of(error)?.code === "CONFLICT"
                ? AccountError.of(
                      "ATTEMPT_CONFLICT",
                      "cannot check the answer: another one was accepted at the same time",
                  )
                : error;
        });
    }

    /** Spend a recovery code by deleting it. */
    async #recover(code: string): Promise<void> {
        // find the person's code
        const { database, environment } = this.#options;
        const digest = await Digest.of(code, environment.crypto);
        const { table } = recoveryCode;
        const [found] = await database
            .select()
            .from(table)
            .where(and(eq(table.scope, this.userId), eq(table.digest, digest)))
            .limit(1);

        // delete it, refusing one that another answer spent
        const isSpent =
            found === undefined ||
            (await this.#mutate([
                recoveryCode.call("delete", recoveryCode.target(Table.record(table, found))),
                this.#event("recovery-code-used"),
            ]).then(
                () => false,
                (error: unknown) => {
                    // pass on any other failure
                    if (CallError.of(error)?.code !== "NOT_FOUND") {
                        throw error;
                    }

                    return true;
                },
            ));
        if (isSpent) {
            throw AccountError.of(
                "CODE_UNAUTHENTICATED",
                "authentication required: the recovery code is wrong or used",
            );
        }
    }

    /** Count a tried code, refusing one past the person's rate. */
    async #count(): Promise<void> {
        // take one of the person's tries
        const { database, environment } = this.#options;
        const now = environment.clock.now();
        const retryAfter = await Limits.take(database, CODE_LIMIT, this.userId, CODE_RATE, now);

        // refuse a try past them
        if (retryAfter !== undefined) {
            throw AccountError.of(
                "FACTOR_EXHAUSTED",
                `person '${this.userId}' exceeds the limit of ${CODE_RATE.count} codes per 15 minutes`,
                { retryAfter },
            );
        }
    }

    /** Draw new recovery codes, with the calls that store them in place of the old ones. */
    async #issue(transaction: Transaction) {
        // draw the codes and digest them
        const { environment } = this.#options;
        const codes = Array.from({ length: RECOVERY_CODE_COUNT }, () =>
            drawCode(environment.random),
        );
        const digests = await Promise.all(codes.map((code) => Digest.of(code, environment.crypto)));

        // replace the old ones
        const old = await transaction
            .read(recoveryCode.table)
            .findMany({ where: { scope: this.userId } });
        const calls = [
            ...old.map((row) => recoveryCode.call("delete", recoveryCode.target(row))),
            ...digests.map((digest) =>
                recoveryCode.call("create", { ...recoveryCode.in(this.userId), digest }),
            ),
        ];

        return { codes, calls };
    }

    /** Record a change to the recovery codes, which the person has an email about. */
    #event(kind: SecurityEvent["kind"]): Call {
        return securityEvent.call("create", { ...securityEvent.in(this.userId), kind });
    }

    /** Write factors or recovery codes as the account, in a transaction if given. */
    async #mutate(calls: readonly Call[], transaction?: Transaction): Promise<void> {
        const { objects, environment } = this.#options;
        const mutation = { id: RequestId.create(environment), calls };
        await objects.mutate(
            objects.as(factor),
            mutation,
            transaction === undefined ? {} : { transaction },
        );
    }

    /** Label the person's sealed secrets. */
    #label() {
        return { label: FACTOR_LABEL, context: this.userId };
    }
}

/** A sign-in's pending second-factor step, stored as its token's digest. */
export const Challenge = {
    /** Issue a challenge's token, answering it with its digest and expiry. */
    async issue(
        environment: Pick<Environment, "clock" | "crypto" | "random">,
    ): Promise<{ readonly token: string; readonly digest: string; readonly expiresAt: number }> {
        const drawn = await Credential.create("challenge", environment);
        const expiresAt = environment.clock.now() + ANSWER_MILLISECONDS;

        return { token: drawn.secret, digest: drawn.digest, expiresAt };
    },

    /** Read a token's digest, as challenges are found by it. */
    digest(token: string, crypto: Environment["crypto"]): Promise<string> {
        return Digest.of(token, crypto);
    },

    /** Refuse a challenge that lapsed. */
    require(row: Pick<Select<typeof challenge.table>, "expiresAt">, now: number): void {
        if (row.expiresAt <= now) {
            throw AccountError.of(
                "CHALLENGE_UNAUTHENTICATED",
                "authentication required: the sign-in's second step expired",
            );
        }
    },
};

/** Draw a recovery code: two halves of base32 characters joined by a hyphen. */
function drawCode(random: Environment["random"]): string {
    // draw a byte per character, using its lowest five bits
    const half = () =>
        Array.from(random.bytes(RECOVERY_HALF), (byte) => BASE32.charAt(byte & 31)).join("");

    return `${half()}-${half()}`;
}

/** Encode bytes in RFC 4648 base32 without padding, as otpauth URIs carry secrets. */
function base32(bytes: Uint8Array): string {
    // read the bytes as one bit string, five bits per character
    const bits = Array.from(bytes, (byte) => byte.toString(2).padStart(8, "0")).join("");
    const length = Math.ceil(bits.length / BASE32_BITS);

    return Array.from({ length }, (_, index) => {
        const chunk = bits.slice(index * BASE32_BITS, (index + 1) * BASE32_BITS);

        return BASE32.charAt(Number.parseInt(chunk.padEnd(BASE32_BITS, "0"), 2));
    }).join("");
}
