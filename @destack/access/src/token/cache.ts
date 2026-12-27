import { Failure } from "@destack/error";
import { Jwt, type JwtClaims } from "@destack/identity";
import { present } from "@destack/schema";
import { AuthenticationAssurance, type StepUp } from "../context/index.ts";

/** The milliseconds of a second, the unit of a JWT's times (RFC 7519 2). */
const SECOND_MILLISECONDS = 1000;

/** The share of a token's remaining life it is reused for. */
const REUSE_SHARE = 0.8;

/** The share of a token's remaining life after which a use renews it in the background. */
const RENEWAL_SHARE = 0.5;

/** The tokens exchanged for callers. */
export class TokenCache {
    /** The exchanges in flight by their key. */
    readonly #pending = new Map<string, Promise<string>>();
    /** The exchanged tokens by their exchange's key. */
    readonly #tokens = new Map<string, TokenCacheEntry>();

    /**
     * Reuse a key's token for 80% of its life while it answers the step-up, else exchange anew.
     *
     * A use after half its life renews the token in the background.
     */
    async token(
        key: string,
        now: number,
        exchange: () => Promise<string>,
        stepUp?: StepUp,
    ): Promise<string> {
        // reuse a token within its window, whose actual assurance answers the step-up
        const pending = this.#pending.get(key);
        const cached = this.#tokens.get(key);
        const isAnswering =
            stepUp === undefined ||
            (cached?.assurance !== undefined &&
                cached.assurance.level >= stepUp.assurance &&
                (stepUp.maxAge === undefined ||
                    now - cached.assurance.authenticatedAt <= stepUp.maxAge));
        if (cached !== undefined && now < cached.until && isAnswering) {
            // renew it once at a time
            if (now >= cached.renewal && pending === undefined && stepUp === undefined) {
                this.#exchange(key, now, exchange).catch((error: unknown) =>
                    this.#drop(key, cached, error),
                );
            }

            return cached.token;
        }

        // share an exchange in flight
        if (pending !== undefined && stepUp === undefined) {
            return await pending;
        }
        // wait for it before a step-up, as its token may answer it
        else if (pending !== undefined) {
            await Promise.allSettled([pending]);

            return await this.token(key, now, exchange, stepUp);
        }

        // drop the tokens past their window
        for (const [entry, { until }] of this.#tokens) {
            if (until <= now) {
                this.#tokens.delete(entry);
            }
        }

        return await this.#exchange(key, now, exchange);
    }

    /** Forget every token and exchange in flight, such as once the exchanging key changed. */
    clear(): void {
        this.#pending.clear();
        this.#tokens.clear();
    }

    /** Drop a token the issuer refused to renew, leaving it to its window on any other failure. */
    #drop(key: string, cached: TokenCacheEntry, error: unknown): void {
        if (Failure.isRefusal(error) && this.#tokens.get(key) === cached) {
            this.#tokens.delete(key);
        }
    }

    /** Exchange a key's token, shared by the calls in flight. */
    async #exchange(key: string, now: number, exchange: () => Promise<string>): Promise<string> {
        // start the exchange
        const exchanged = exchange();
        this.#pending.set(key, exchanged);
        try {
            // keep it unless the cache was cleared meanwhile
            const token = await exchanged;
            if (this.#pending.get(key) === exchanged) {
                this.#tokens.set(key, TokenCache.#read(token, now));
            }

            return token;
        } finally {
            if (this.#pending.get(key) === exchanged) {
                this.#pending.delete(key);
            }
        }
    }

    /** Read a token's reuse window and actual assurance from its claims. */
    static #read(token: string, now: number): TokenCacheEntry {
        const claims = Jwt.claims(token);
        const expiresAt = present(claims.exp, "the token's expiry") * SECOND_MILLISECONDS;

        return {
            token,
            renewal: now + (expiresAt - now) * RENEWAL_SHARE,
            until: now + (expiresAt - now) * REUSE_SHARE,
            assurance: readAssurance(claims),
        };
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
interface TokenCacheEntry {
    /** The exchanged access token. */
    readonly token: string;
    /** When a use renews the token, in UTC epoch milliseconds. */
    readonly renewal: number;
    /** When the token stops being reused, in UTC epoch milliseconds. */
    readonly until: number;
    /** The actual assurance carried by the issued token, absent if unassured. */
    readonly assurance: AuthenticationAssurance | undefined;
}
