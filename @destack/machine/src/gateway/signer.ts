import { Bearer } from "@destack/access/token";
import { AccountError } from "@destack/account/error";
import { BearerProtocol, Forwarded, HostAddress } from "@destack/environment";
import { IdentityError, Jwt, type JwtClaims } from "@destack/identity";
import { ObjectError } from "@destack/object";
import { LINK_SECRET_HEADER } from "@destack/object/server";
import { present, type schema } from "@destack/schema";
import { MachineError } from "../error/index.ts";
import { OriginCookie } from "./cookie.ts";
import type { Space } from "../space/space.ts";

/** The cookie with the secrets of the links a visitor opened the origin's views by. */
export const LINK_COOKIE = "destack-link";

/** The label the space's key deriver derives the key signing its pages' sessions under. */
const SESSION_LABEL = { label: "@destack/machine/page-session", context: "" } as const;

/** The label the key telling a space's anonymous visitors apart derives under. */
const VISITOR_LABEL = { label: "@destack/machine/visitor", context: "" } as const;

/** The bytes of an anonymous visitor's HMAC key prefix. */
const VISITOR_KEY_BYTES = 16;

/** The signer of a space's origin tokens. */
export class OriginSigner {
    /** The space whose keys sign and verify origin cookies. */
    readonly #space: Space;
    /** Cached derived HMAC session signing key for this space. */
    #sessionKey: Promise<Uint8Array<ArrayBuffer>> | undefined;
    /** Cached imported HMAC CryptoKey for anonymous visitor keying. */
    #visitorCryptoKey: Promise<CryptoKey> | undefined;

    /** Create the signer of a space's origins. */
    constructor(space: Space) {
        this.#space = space;
    }

    /** Sign a cookie's claims with the space's derived session key as a compact JWS. */
    async sign<Claims extends schema.Schema<JwtClaims>>(
        shape: Claims,
        claims: schema.Infer<Claims>,
    ): Promise<string> {
        const { crypto } = this.#space.machine.environment;

        return Jwt.sign(shape.parse(claims), { alg: "HS256" }, await this.#key(), crypto);
    }

    /** Read a cookie's claims, returning undefined for a cookie this space did not sign. */
    async read<Claims extends schema.Schema>(
        shape: Claims,
        cookie: string,
    ): Promise<schema.Infer<Claims> | undefined> {
        // map an unauthorized cookie to undefined
        try {
            return await this.verify(shape, cookie);
        } catch (error) {
            if (IdentityError.is(error) && error.code === "UNAUTHORIZED") {
                return undefined;
            }
            throw error;
        }
    }

    /** Verify a cookie's signature, expiry and claims. */
    async verify<Claims extends schema.Schema>(
        shape: Claims,
        cookie: string,
    ): Promise<schema.Infer<Claims>> {
        // verify it with the space's session key
        const { clock, crypto } = this.#space.machine.environment;
        const options = { algorithms: ["HS256"] as const, now: clock.now() };
        const verified = await Jwt.verify(cookie, await this.#key(), options, crypto);

        // refuse claims that are no such session
        const parsed = shape.safeParse(verified.claims);
        if (!parsed.success) {
            throw IdentityError.of(
                "CLAIM_UNAUTHENTICATED",
                "authentication required: the cookie's claims are invalid",
                { cause: parsed.error },
            );
        }

        return parsed.data;
    }

    /** Key an anonymous visitor by the HMAC of their first proxy's client network. */
    async visitorKey(request: Request): Promise<string | undefined> {
        // take the client address the request's first hop names
        const address = Forwarded.first(request).for;
        if (address === undefined) {
            return undefined;
        }

        // sign the client network with the cached visitor HMAC key
        const { crypto } = this.#space.machine.environment;
        const key = await this.#visitorHmacKey();
        const network = new TextEncoder().encode(HostAddress.network(address));
        const signed = await crypto.sign("HMAC", key, network);

        return new Uint8Array(signed).slice(0, VISITOR_KEY_BYTES).toHex();
    }

    /** Derive and cache the key this space signs its origin session cookies with. */
    #key(): Promise<Uint8Array<ArrayBuffer>> {
        this.#sessionKey ??= (async () => {
            const { database, id, keystore } = this.#space;
            const deriver = present(await keystore.deriver(database, id), `the keys of ${id}`);

            return deriver.derive(SESSION_LABEL);
        })().catch((error: unknown) => {
            this.#sessionKey = undefined;
            throw error;
        });

        return this.#sessionKey;
    }

    /** Derive and cache the HMAC CryptoKey used to key anonymous visitors. */
    #visitorHmacKey(): Promise<CryptoKey> {
        this.#visitorCryptoKey ??= (async () => {
            // derive the space's visitor secret and import it as an HMAC key
            const { crypto } = this.#space.machine.environment;
            const { database, id, keystore } = this.#space;
            const deriver = present(await keystore.deriver(database, id), `the keys of ${id}`);

            return crypto.importKey(
                "raw",
                await deriver.derive(VISITOR_LABEL),
                { name: "HMAC", hash: "SHA-256" },
                false,
                ["sign"],
            );
        })().catch((error: unknown) => {
            this.#visitorCryptoKey = undefined;
            throw error;
        });

        return this.#visitorCryptoKey;
    }

    /** Read the origin's session as a bearer from its header or WebSocket subprotocol. */
    static bearer(headers: Headers): string | undefined {
        return Bearer.token(headers.get("authorization")) ?? BearerProtocol.read(headers);
    }

    /** Copy call headers with the secrets of the links the visitor opened the page by. */
    static linked(given: Headers, secrets: readonly string[]): Headers {
        const headers = new Headers(given);
        if (secrets.length > 0) {
            headers.set(LINK_SECRET_HEADER, secrets.join(","));
        }

        return headers;
    }

    /** Read the link secrets stored in the origin's cookie. */
    static linkSecrets(request: Request, url: URL): string[] {
        const cookie = new OriginCookie(LINK_COOKIE, url).read(request);

        return cookie === undefined ? [] : cookie.split(".");
    }

    /** Report whether a proof failed for a client the person removed or never had. */
    static isGone(error: unknown): boolean {
        return (
            AccountError.is(error, "CREDENTIAL_BLOCKED") ||
            ObjectError.is(error, "OBJECT_NOT_FOUND")
        );
    }

    /** Parse a registration body, refusing one its schema rejects. */
    static registration<Shape extends schema.Schema>(
        shape: Shape,
        body: unknown,
    ): schema.Infer<Shape> {
        const parsed = shape.safeParse(body);
        if (!parsed.success) {
            throw MachineError.of(
                "REGISTRATION_INVALID",
                "registration is invalid: does not match its schema",
                { cause: parsed.error },
            );
        }

        return parsed.data;
    }

    /** Report whether a page of the origin sends a request, by its origin or fetch metadata. */
    static isSameOrigin(request: Request, url: URL): boolean {
        const origin = request.headers.get("origin");

        return origin === null
            ? request.headers.get("sec-fetch-site") === "same-origin"
            : origin === url.origin;
    }

    /** Refuse a cookie-authenticated call from any origin other than its own. */
    static requireSameOrigin(request: Request, url: URL): void {
        // allow bearer calls, which browsers never attach automatically
        if (OriginSigner.bearer(request.headers) !== undefined) {
            return;
        }

        // refuse a request of another origin
        if (!OriginSigner.isSameOrigin(request, url)) {
            throw MachineError.of(
                "ORIGIN_DENIED",
                "page origin is forbidden: can only be called from the page itself",
            );
        }
    }
}
