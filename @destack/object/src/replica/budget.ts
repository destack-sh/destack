import { principal } from "@destack/access";
import { canonicalize } from "@destack/schema";
import type { Subject } from "@destack/sync";
import { ObjectError } from "../error/error.ts";
import type { ObjectQueryInput } from "./replica.ts";

/**
 * The most terms of the queries one follower follows in a scope.
 *
 * A term costs about 20 ns to test on a row, so 2000 terms take 40 µs for each changed row.
 * A page follows about 200 terms, half of them shared by every page, so a dozen open pages fit.
 */
const FOLLOW_TERMS = 2000;

/** The terms a follower's queries in one scope may have, taken query by query. */
export class FollowBudget {
    /** The most terms, unlimited for the store of a space or a machine, which follows for many. */
    readonly #limit: number;
    /** The canonical form of each query taken. */
    readonly #queries = new Set<string>();
    /** The terms of the queries taken. */
    #terms = 0;

    /** Open the budget of a follower's principal. */
    constructor(subject: Subject) {
        const isStore = principal.space.is(subject) || principal.machine.is(subject);
        this.#limit = isStore ? Infinity : FOLLOW_TERMS;
    }

    /** Whether the budget has a limit. */
    get isLimited(): boolean {
        return this.#limit !== Infinity;
    }

    /** Take some queries together, each once, and report whether they fit. */
    take(queries: readonly ObjectQueryInput[]): boolean {
        // count the queries not taken yet
        const added = new Map(queries.map((query) => [canonicalize(query), query]));
        const entries = [...added].filter(([key]) => !this.#queries.has(key));
        const terms = entries.reduce((sum, [, query]) => sum + FollowBudget.#size(query), 0);
        if (this.#terms + terms > this.#limit) {
            return false;
        }

        // take them
        this.#terms += terms;
        for (const [key] of entries) {
            this.#queries.add(key);
        }

        return true;
    }

    /** Build the refusal of a query that does not fit. */
    refusal(object: string, scope: string): Error {
        return ObjectError.of(
            "FOLLOW_EXHAUSTED",
            `follow of '${object}' exceeds the limit of ${this.#limit} terms in scope '${scope}'`,
        );
    }

    /** Count a query's terms: itself and each value its conditions compare, in relations too. */
    static #size(query: ObjectQueryInput): number {
        const { where = {}, with: included = {} } = query;

        return 1 + FollowBudget.#values(where) + FollowBudget.#values(included);
    }

    /** Count the scalar values in a JSON value. */
    static #values(value: unknown): number {
        return typeof value === "object" && value !== null
            ? Object.values(value).reduce(
                  (sum: number, each) => sum + FollowBudget.#values(each),
                  0,
              )
            : 1;
    }
}
