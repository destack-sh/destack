import { type ClientContext, createORPCClient, ErrorEvent, mapEventIterator } from "@orpc/client";
import { isAsyncIteratorObject } from "@orpc/shared";
import { CallError } from "../error/call.ts";
import { RetryAfter } from "../error/detail.ts";
import { markCaptured } from "@destack/telemetry";
import { OpenAPILink, type OpenAPILinkOptions } from "@orpc/openapi-client/fetch";
import { ClientRetryPlugin } from "@orpc/client/plugins";
import type { ProcedureClient, ProcedureRouter } from "../procedure/index.ts";
import { ProcedureMetadata } from "../procedure/procedure.ts";
import { EDITION_HEADER, VERSION_HEADER } from "../procedure/procedure.ts";
import { Edition } from "@destack/schema";
import { traceCalls } from "../procedure/telemetry.ts";
import { BOOKMARK_HEADER, Bookmark } from "../procedure/bookmark.ts";
import type { Environment } from "@destack/environment";
import type { ObjectType } from "../object/object.ts";

/** The longest a call waits for a starting server. */
export const STARTING_WAIT_MILLISECONDS = 10_000;

/** The options of a client. */
export type ClientOptions<Context extends ClientContext = Record<never, never>> =
    OpenAPILinkOptions<Context> & {
        /** The watermarks each request requires. */
        readonly bookmark?: Bookmark;
    };

/** What a client calls: a router of procedures, such as a package handle's. */
export interface ClientTarget<Definition extends ProcedureRouter> {
    /** The procedures, each with the package whose release its calls speak. */
    readonly router: Definition;
}

/** The object types a package's handle serves, by their literal route keys. */
export type ObjectsOf<Handle extends { readonly objects: object }> = {
    readonly [Key in keyof Handle["objects"] as string extends Key ? never : Key & string]: Extract<
        Handle["objects"][Key],
        ObjectType
    >;
};

/** Call a package's procedures over HTTP by path. */
export type ProcedureCall = (path: readonly string[], input: unknown) => Promise<unknown>;

/** Create a typed HTTP client of a package at an endpoint, sending and retrying in a world. */
export function createClient<
    Definition extends ProcedureRouter,
    Context extends ClientContext = Record<never, never>,
>(
    target: ClientTarget<Definition>,
    options: ClientOptions<Context>,
    environment: Environment,
): ProcedureClient<Definition, Context> {
    return createORPCClient<ProcedureClient<Definition, Context>>({
        call: linkCall(target, options, environment),
    });
}

/** Call a package's procedures over HTTP at an endpoint, sending and retrying in a world. */
export function procedureCall(
    target: ClientTarget<ProcedureRouter>,
    options: ClientOptions,
    environment: Environment,
): ProcedureCall {
    const call = linkCall(target, options, environment);

    return (path, input) => call(path, input, { context: {} });
}

/** Call a package's procedures through an OpenAPI link, traced, with each call's options. */
function linkCall<Context extends ClientContext>(
    target: ClientTarget<ProcedureRouter>,
    options: ClientOptions<Context>,
    environment: Environment,
): (
    path: readonly string[],
    input: unknown,
    callOptions: Parameters<OpenAPILink<Context>["call"]>[2],
) => Promise<unknown> {
    // create the client telemetry, and read each called procedure's release and edition once
    const traced = traceCalls("client", "orpc", environment);
    const headersOf = procedureHeaders(target.router);

    // create the HTTP transport, sending through the environment's network unless the endpoint fetches
    const link = new OpenAPILink<Context>(target.router, {
        fetch: (request) => environment.network.fetch(request),
        ...options,
        plugins: [new ClientRetryPlugin(), ...(options.plugins ?? [])],
        customErrorResponseBodyDecoder: answeredError,
        interceptors: [
            async (call) => {
                // read a streamed failure with its reason and domain, as an answered one reads
                const output: unknown = await call.next();

                return isAsyncIteratorObject(output)
                    ? mapEventIterator(output, {
                          value: async (value: unknown) => value,
                          error: async (error: unknown) => streamedError(error),
                      })
                    : output;
            },
            ...(options.interceptors ?? []),
        ],
        adapterInterceptors: [
            async (call) => {
                // send the release and the required watermarks, the transport sending the trace
                const headers = call.request.headers;
                for (const [name, value] of Object.entries(headersOf(call.path))) {
                    headers.set(name, value);
                }
                const bookmark = options.bookmark;
                if (bookmark !== undefined && bookmark.watermarks.length > 0) {
                    headers.set(BOOKMARK_HEADER, bookmark.format());
                }

                // send a clone of the request each time, retrying a starting server after its pause
                const { clock } = environment;
                const deadline = clock.now() + STARTING_WAIT_MILLISECONDS;
                const { url, method } = call.request;
                const body = call.request.body === null ? null : await call.request.arrayBuffer();
                const send = () =>
                    call.next({
                        ...call,
                        request: new Request(url, {
                            method,
                            headers: call.request.headers,
                            body,
                            signal: call.request.signal,
                        }),
                    });
                const response = await RetryAfter.wait(send, clock, deadline, call.signal);

                // observe the response's watermarks
                const observed = response.headers.get(BOOKMARK_HEADER);
                if (bookmark !== undefined && observed !== null && observed !== "") {
                    for (const watermark of Bookmark.parse(observed).watermarks) {
                        bookmark.observe(watermark);
                    }
                }

                return response;
            },
            ...(options.adapterInterceptors ?? []),
        ],
    });

    return (path, input, callOptions) =>
        traced(path, () => link.call(path, input, callOptions), { signal: callOptions.signal });
}

/** Read the release and edition headers a call to a router's procedure sends. */
export function procedureHeaders(
    router: ProcedureRouter,
): (path: readonly string[]) => Readonly<Record<string, string>> {
    const known = new Map<string, Readonly<Record<string, string>>>();

    return (path) => {
        // answer a path called before
        const key = path.join(".");
        const cached = known.get(key);
        if (cached !== undefined) {
            return cached;
        }

        // read its release and edition the first time it is called
        const metadata = ProcedureMetadata.at(router, path);
        const headers = {
            [VERSION_HEADER]: metadata.package.version,
            [EDITION_HEADER]: String(Edition.of(metadata.convert ?? {})),
        };
        known.set(key, headers);

        return headers;
    };
}

/** Read a stream's failure event as its call error. */
function streamedError(error: unknown): unknown {
    return error instanceof ErrorEvent ? (CallError.fromJson(error.data) ?? error) : error;
}

/** Read a server's answered failure, leaving a malformed answer to the link's failure. */
function answeredError(body: unknown) {
    // build the failure with its reason and domain
    const error = CallError.fromJson(body);
    if (error !== undefined && error.status >= 500) {
        markCaptured(error);
    }

    return error;
}
