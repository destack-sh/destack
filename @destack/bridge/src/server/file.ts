import { abortable, type Clock, Deadline, HttpTransport, type Network } from "@destack/environment";
import { RequestBody } from "@destack/object";
import { ObjectError } from "@destack/object/error";
import { BridgeError } from "../error/error.ts";

/** The scheme of calendar links, which means https. */
const CALENDAR_SCHEME = /^webcal:/iu;

/** The maximum address length, as in common browsers and servers. */
const ADDRESS_LENGTH = 2048;

/** The maximum number of redirects. */
const MAX_REDIRECTS = 5;

/** The HTTP statuses of a redirect. */
const REDIRECT_STATUSES: ReadonlySet<number> = new Set([301, 302, 303, 307, 308]);

/** The HTTP status of an unchanged file. */
const NOT_MODIFIED = 304;

/** The HTTP status of a file. */
const OK = 200;

/** The maximum decoded file size: 10,000 events of about 800 bytes. */
const FILE_BYTES = 8 * 1024 * 1024;

/** The timeout of a file with its redirects: 8 MiB at 3 Mbit/s. */
const READ_MILLISECONDS = 30_000;

/** The request headers that a bridge may set. */
const REQUEST_HEADERS = ["accept", "if-none-match", "if-modified-since"];

/** The response headers that a bridge may read. */
const RESPONSE_HEADERS = ["content-type", "etag", "last-modified", "retry-after"];

/** Public files at https addresses. */
export const PublicFile = {
    /** Parse an address, refusing private ones. */
    address(text: string): string {
        // convert a calendar link to https
        const written = text.trim().replace(CALENDAR_SCHEME, "https:");
        const url = written.length > ADDRESS_LENGTH ? null : URL.parse(written);

        // require https on its own port, without a password
        const isAllowed =
            url !== null &&
            url.protocol === "https:" &&
            url.port === "" &&
            url.username === "" &&
            url.password === "";
        if (!isAllowed) {
            throw BridgeError.of(
                "ADDRESS_INVALID",
                "address is invalid: must be https at the default port, without a name and password",
            );
        }
        url.hash = "";

        return url.href;
    },

    /** Fetch a public file, unless the caller has the current version. */
    async fetch(
        address: string,
        request: Pick<Request, "headers" | "signal">,
        environment: { readonly network: Network; readonly clock: Clock },
    ): Promise<Response> {
        // send the caller's version, without a trace
        const { clock } = environment;
        const network = HttpTransport.sourceOf(environment.network);
        const headers = pick(request.headers, REQUEST_HEADERS);
        const deadline = Deadline.after(READ_MILLISECONDS, clock, request.signal);
        const { signal } = deadline;

        // follow redirects
        let url = PublicFile.address(address);
        const { hostname } = new URL(url);
        for (let hop = 0; hop <= MAX_REDIRECTS; hop += 1) {
            const sent = new Request(url, { headers, signal, redirect: "manual" });
            const response = await attempt(
                network.fetch(sent, { isPublicOnly: true }),
                signal,
                hostname,
            );

            // return any other answer
            const location = response.headers.get("location");
            if (!REDIRECT_STATUSES.has(response.status) || location === null) {
                return await answer(response, signal, hostname);
            }

            // validate the redirect address
            await response.body?.cancel();
            const next = URL.parse(location, url);
            if (next === null) {
                throw BridgeError.of(
                    "ADDRESS_INVALID",
                    "address is invalid: redirects to no address",
                );
            }
            url = PublicFile.address(next.href);
        }

        // refuse too many redirects
        throw BridgeError.of(
            "ADDRESS_INVALID",
            `address is invalid: more than ${MAX_REDIRECTS} redirects`,
        );
    },
};

/** Read a file up to the limit, or a status without its body. */
async function answer(
    response: Response,
    signal: AbortSignal,
    hostname: string,
): Promise<Response> {
    // return a status without its body
    const { status } = response;
    const headers = pick(response.headers, RESPONSE_HEADERS);
    if (status !== OK) {
        await response.body?.cancel();

        return new Response(null, { status: status < OK ? NOT_MODIFIED : status, headers });
    }

    // read the decoded file
    const bytes = await attempt(
        RequestBody.bytes(response, "the file at the address", FILE_BYTES),
        signal,
        hostname,
    );

    return new Response(bytes, { status, headers });
}

/**
 * Wait for a step until the deadline.
 *
 * All network errors look the same, so a bridge cannot probe the host's network.
 */
async function attempt<Result>(
    step: Promise<Result>,
    signal: AbortSignal,
    hostname: string,
): Promise<Result> {
    try {
        return await abortable(step, signal);
    } catch (error) {
        // refuse a file over the limit
        if (ObjectError.is(error, "BODY_INVALID")) {
            throw BridgeError.of(
                "FILE_SIZE_INVALID",
                `file at '${hostname}' is invalid: larger than ${FILE_BYTES} bytes`,
            );
        }

        throw BridgeError.of("FILE_UNAVAILABLE", `file at '${hostname}' is unavailable`);
    }
}

/** Pick some headers. */
function pick(headers: Headers, names: readonly string[]): Headers {
    return new Headers(
        names.flatMap((name): [string, string][] => {
            const value = headers.get(name);

            return value === null ? [] : [[name, value]];
        }),
    );
}
