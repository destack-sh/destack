import { abortable, type Clock, Deadline, HttpTransport, type Network } from "@destack/environment";
import { RequestBody } from "@destack/object";
import { ObjectError } from "@destack/object/error";
import { BridgeError } from "../error/error.ts";

/** The scheme calendar programs write for a file they follow, read over https. */
const CALENDAR_SCHEME = /^webcal:/iu;

/** The longest address, what browsers and servers commonly take. */
const ADDRESS_LENGTH = 2048;

/** The redirects a read follows at most: from a short address over a name to its server. */
const MAX_REDIRECTS = 5;

/** The HTTP statuses a read follows as redirects. */
const REDIRECT_STATUSES: ReadonlySet<number> = new Set([301, 302, 303, 307, 308]);

/** The status of a file as it was. */
const NOT_MODIFIED = 304;

/** The status of a file. */
const OK = 200;

/** The largest file once decoded: 10 000 events of about 800 bytes. */
const FILE_BYTES = 8 * 1024 * 1024;

/** The longest a read takes with its redirects and its file: 8 MiB at 3 Mbit/s. */
const READ_MILLISECONDS = 30_000;

/** The request headers a read sends of its caller's: the types it reads, and the file it has. */
const REQUEST_HEADERS = ["accept", "if-none-match", "if-modified-since"];

/** The response headers a caller reads: the file's type and version, and when to ask again. */
const RESPONSE_HEADERS = ["content-type", "etag", "last-modified", "retry-after"];

/** Files that anyone can read at an https address. */
export const PublicFile = {
    /** Read an address as a person writes it, refusing one no public file has. */
    address(text: string): string {
        // read a calendar program's scheme as https
        const written = text.trim().replace(CALENDAR_SCHEME, "https:");
        const url = written.length > ADDRESS_LENGTH ? null : URL.parse(written);

        // require https at its own port, without a name and password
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

    /** Read the file at an address on the public network, unless the caller has that version. */
    async fetch(
        address: string,
        request: Pick<Request, "headers" | "signal">,
        environment: { readonly network: Network; readonly clock: Clock },
    ): Promise<Response> {
        // send the caller's version of the file, without this host's trace
        const { clock } = environment;
        const network = HttpTransport.sourceOf(environment.network);
        const headers = pick(request.headers, REQUEST_HEADERS);
        const deadline = Deadline.after(READ_MILLISECONDS, clock, request.signal);
        const { signal } = deadline;

        // follow each redirect as an address of its own
        let url = PublicFile.address(address);
        const { hostname } = new URL(url);
        for (let hop = 0; hop <= MAX_REDIRECTS; hop += 1) {
            const sent = new Request(url, { headers, signal, redirect: "manual" });
            const response = await attempt(
                network.fetch(sent, { isPublicOnly: true }),
                signal,
                hostname,
            );

            // answer anything but a redirect
            const location = response.headers.get("location");
            if (!REDIRECT_STATUSES.has(response.status) || location === null) {
                return await answer(response, signal, hostname);
            }

            // read the address it leads to by the same rules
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

        // refuse an address that only leads on
        throw BridgeError.of(
            "ADDRESS_INVALID",
            `address is invalid: more than ${MAX_REDIRECTS} redirects`,
        );
    },
};

/** Answer a file whole within the limit, or another status without its body. */
async function answer(
    response: Response,
    signal: AbortSignal,
    hostname: string,
): Promise<Response> {
    // leave out the body of a refusal, and of a file as it was
    const { status } = response;
    const headers = pick(response.headers, RESPONSE_HEADERS);
    if (status !== OK) {
        await response.body?.cancel();

        return new Response(null, { status: status < OK ? NOT_MODIFIED : status, headers });
    }

    // read the decoded file up to the limit
    const bytes = await attempt(
        RequestBody.bytes(response, "the file at the address", FILE_BYTES),
        signal,
        hostname,
    );

    return new Response(bytes, { status, headers });
}

/**
 * Wait for a step of a read until its deadline.
 *
 * A private host, an unknown name and a silent server fail alike.
 * Different failures would reveal the names and addresses of this host's own network.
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

/** Pick some headers of a message. */
function pick(headers: Headers, names: readonly string[]): Headers {
    return new Headers(
        names.flatMap((name): [string, string][] => {
            const value = headers.get(name);

            return value === null ? [] : [[name, value]];
        }),
    );
}
