import { Jwt, type JwtClaims } from "@destack/identity";
import { present } from "@destack/schema";
import { AuthenticationAssurance, type StepUp } from "../context/index.ts";

/** The milliseconds of a second, the unit of a JWT's times (RFC 7519 2). */
const SECOND_MILLISECONDS = 1000;

/** The share of a token's remaining life it is reused for. */
const REUSE_SHARE = 0.8;

/** The tokens exchanged for callers. */
export class TokenCache {
    /** The exchanged tokens by their exchange's key. */
    readonly #tokens = new Map<string, CachedToken>();

    /** Reuse a key's token for 80% of its life while it answers the step-up, else exchange anew. */
    token(
        key: string,
        now: number,
        exchange: () => Promise<string>,
        stepUp?: StepUp,
    ): Promise<string> {
        // reuse a token within its window, whose actual assurance answers the step-up
        const cached = this.#tokens.get(key);
        const isAnswering =
            stepUp === undefined ||
            (cached?.assurance !== undefined &&
                cached.assurance.level >= stepUp.assurance &&
                (stepUp.maxAge === undefined ||
                    now - cached.assurance.authenticatedAt <= stepUp.maxAge));
        if (cached !== undefined && now < cached.until && isAnswering) {
            return cached.exchanged;
        }

        // drop the tokens past their window
        for (const [entry, { until }] of this.#tokens) {
            if (until <= now) {
                this.#tokens.delete(entry);
            }
        }

        // exchange a new one, reading its expiry and actual assurance from the signed claims
        const exchanged = exchange();
        const entry: CachedToken = { exchanged, until: Infinity, assurance: undefined };
        this.#tokens.set(key, entry);
        exchanged.then(
            (token) => {
                // record the token's reuse window and actual assurance from its claims
                const claims = Jwt.claims(token);
                const expiresAt = present(claims.exp, "the token's expiry") * SECOND_MILLISECONDS;
                entry.until = now + (expiresAt - now) * REUSE_SHARE;
                entry.assurance = readAssurance(claims);
            },
            () => {
                if (this.#tokens.get(key) === entry) {
                    this.#tokens.delete(key);
                }
            },
        );

        return exchanged;
    }

    /** Forget every token, such as once the key that exchanged them changed. */
    clear(): void {
        this.#tokens.clear();
    }
}

/** Read the assurance an access token's caller credential carries, absent if none. */
function readAssurance(claims: JwtClaims): AuthenticationAssurance | undefined {
    // read the caller claim
    const caller = claims["caller"];
    if (typeof caller !== "object" || caller === null || !("credential" in caller)) {
        return undefined;
    }

    // read and parse the credential's assurance
    const credential = caller.credential;
    if (typeof credential !== "object" || credential === null || !("assurance" in credential)) {
        return undefined;
    }
    const parsed = AuthenticationAssurance.safeParse(credential.assurance);

    return parsed.success ? parsed.data : undefined;
}

/** A token the cache stores, with when it stops being reused and the assurance it carries. */
interface CachedToken {
    /** The exchanged access token. */
    readonly exchanged: Promise<string>;
    /** When the token stops being reused, in UTC epoch milliseconds, never while it exchanges. */
    until: number;
    /** The actual assurance carried by the issued token, absent until settled or unassured. */
    assurance: AuthenticationAssurance | undefined;
}
