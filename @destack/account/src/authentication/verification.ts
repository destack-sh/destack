import { eq } from "@destack/db";
import type { DatabaseConnection } from "@destack/db/database";
import type { Environment } from "@destack/environment";
import { Identifier } from "@destack/schema";
import { AccountError } from "../error/error.ts";
import { type Verification, verification } from "./table.ts";

/** The milliseconds a person has to answer: ten minutes, as a sign-in's second step. */
export const ANSWER_MILLISECONDS = 10 * 60_000;

/** The values answers are checked against, stored under a key until they arrive. */
export class VerificationStore {
    /** The account database with the values. */
    readonly #database: DatabaseConnection;
    /** The clock values lapse on and the randomness of their identifiers. */
    readonly #environment: Pick<Environment, "clock" | "random">;

    /** Open the stored values. */
    constructor(database: DatabaseConnection, environment: Pick<Environment, "clock" | "random">) {
        this.#database = database;
        this.#environment = environment;
    }

    /** Store a value under a key in place of an earlier one. */
    async store(key: string, value: string): Promise<void> {
        const now = this.#environment.clock.now();
        await this.#database.transaction(async (transaction) => {
            await transaction.delete(verification).where(eq(verification.identifier, key));
            await transaction.insert(verification).values({
                id: Identifier.create("verification", this.#environment),
                identifier: key,
                value,
                expiresAt: now + ANSWER_MILLISECONDS,
                createdAt: now,
                updatedAt: now,
            });
        });
    }

    /** Read a value, refusing a missing or lapsed one. */
    async read(key: string): Promise<string> {
        const [found] = await this.#database
            .select()
            .from(verification)
            .where(eq(verification.identifier, key))
            .limit(1);

        return this.#require(found);
    }

    /** Use up a challenge once, refusing a used one. */
    async spend(challenge: string): Promise<void> {
        const now = this.#environment.clock.now();
        const [spent] = await this.#database
            .insert(verification)
            .values({
                id: `spent-${challenge}`,
                identifier: `spent-${challenge}`,
                value: "",
                expiresAt: now + ANSWER_MILLISECONDS,
                createdAt: now,
                updatedAt: now,
            })
            .onConflictDoNothing()
            .returning();
        if (spent === undefined) {
            throw late();
        }
    }

    /** Take a value once, refusing a missing, taken or lapsed one. */
    async take(key: string): Promise<string> {
        const [taken] = await this.#database.transaction(
            async (transaction) =>
                await transaction
                    .delete(verification)
                    .where(eq(verification.identifier, key))
                    .returning(),
        );

        return this.#require(taken);
    }

    /** Require a found value that has not lapsed. */
    #require(found: Verification | undefined): string {
        if (found === undefined || found.expiresAt <= this.#environment.clock.now()) {
            throw late();
        }

        return found.value;
    }
}

/** Refuse an answer whose request lapsed or has one. */
export function late(): Error {
    return AccountError.of(
        "CHALLENGE_UNAUTHENTICATED",
        "authentication required: the answer came too late",
    );
}
