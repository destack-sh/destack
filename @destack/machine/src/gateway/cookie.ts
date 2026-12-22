import { HostAddress } from "@destack/environment";

/** The prefix binding a cookie to its HTTPS origin and root path (RFC 6265bis `__Host-`). */
const HOST_PREFIX = "__Host-";

/** The bytes of value per cookie: the 4096 of name, value and attributes (RFC 6265), less 96. */
const CHUNK_BYTES = 4000;

/** A `Set-Cookie` header, as a response's header entry. */
export type SetCookie = ["set-cookie", string];

/** A cookie of an installation's origin, `__Host-` and Secure except on this computer. */
export class OriginCookie {
    /** The cookie's name at its origin. */
    readonly name: string;
    /** Whether the origin is secure: any but this computer's loopback. */
    readonly isSecure: boolean;

    /**
     * Bind a cookie's name to an origin.
     *
     * Browsers share a host's cookies across its ports, so a name on this computer has the port.
     */
    constructor(name: string, url: URL) {
        this.isSecure = !HostAddress.isLoopbackName(url.hostname);
        this.name = this.isSecure ? `${HOST_PREFIX}${name}` : `${name}-${url.port}`;
    }

    /** Read the cookie's value from a request, its chunks joined in order, absent without it. */
    read(request: Request): string | undefined {
        // index the request's cookies by name
        const entries = new Map(
            (request.headers.get("cookie") ?? "").split(";").map((entry) => {
                const trimmed = entry.trim();
                const split = trimmed.indexOf("=");

                return [trimmed.slice(0, split), trimmed.slice(split + 1)] as const;
            }),
        );

        // join the chunks up to the first missing one
        let value = entries.get(this.#chunk(0));
        for (let index = 1; value !== undefined; index += 1) {
            const chunk = entries.get(this.#chunk(index));
            if (chunk === undefined) {
                break;
            }
            value += chunk;
        }

        return value;
    }

    /** Write the cookie's `Set-Cookie` headers for some seconds, else the browser's session. */
    write(value: string, seconds?: number): SetCookie[] {
        // split the value into chunks a browser keeps
        const count = Math.max(1, Math.ceil(value.length / CHUNK_BYTES));
        const chunks = Array.from({ length: count }, (_, index) =>
            value.slice(index * CHUNK_BYTES, (index + 1) * CHUNK_BYTES),
        );

        // write each chunk, then clear the next one an earlier, longer value left
        return [
            ...chunks.map((chunk, index) => this.#header(this.#chunk(index), chunk, seconds)),
            this.#header(this.#chunk(count), "", 0),
        ];
    }

    /** Write the `Set-Cookie` headers clearing the cookie. */
    clear(): SetCookie[] {
        return this.write("", 0);
    }

    /** Name a chunk: the cookie's name for the first, then suffixed by its index. */
    #chunk(index: number): string {
        return index === 0 ? this.name : `${this.name}.${index}`;
    }

    /** Write one chunk's `Set-Cookie` header. */
    #header(name: string, value: string, seconds: number | undefined): SetCookie {
        const lifetime = seconds === undefined ? "" : `; Max-Age=${seconds}`;
        const secure = this.isSecure ? "; Secure" : "";

        return [
            "set-cookie",
            `${name}=${value}; Path=/; HttpOnly; SameSite=Lax${secure}${lifetime}`,
        ];
    }
}
