import { JsonValue, type JsonObject, schema } from "@destack/schema";
import type { Busy, ProviderRequest, ProviderResponse } from "./collection.ts";

/** The HTTP status of too many requests (RFC 6585). */
const TOO_MANY = 429;

/** The HTTP statuses of a missing or deleted resource. */
const ABSENT: readonly number[] = [404, 410];

/** The query of a request, without its absent values. */
export type ProviderQuery = Readonly<Record<string, string | undefined>>;

/** The error of a request over a limit of the provider. */
export class BusyError extends Error {
    /** The milliseconds to wait, undefined for unknown. */
    readonly wait: number | undefined;

    /** Create the error of a response. */
    constructor(response: ProviderResponse) {
        super(`provider is busy: status ${response.status}`);
        const seconds = Number(response.headers["retry-after"]);
        this.wait = seconds > 0 ? Math.ceil(seconds * 1000) : undefined;
    }

    /** Run a method, and answer "busy" for a request over a limit. */
    static async catch<Answer>(run: () => Promise<Answer>): Promise<Answer | Busy> {
        try {
            return await run();
        } catch (error) {
            if (error instanceof BusyError) {
                const { wait } = error;

                return { kind: "busy", ...(wait === undefined ? {} : { wait }) };
            }
            throw error;
        }
    }
}

/** The provider for one method of a collection, with the account's credential. */
export class ProviderClient {
    /** The base URL. */
    readonly #resource: string;
    /** Report whether a response means a limit, besides the status 429. */
    readonly #isBusy: (response: ProviderResponse) => boolean;
    /** Send a request. */
    readonly #send: (request: ProviderRequest) => Promise<ProviderResponse>;

    /** Reach a provider at the base URL of an account, or at a public address. */
    constructor(
        resource: string,
        isBusy: (response: ProviderResponse) => boolean,
        send: (request: ProviderRequest) => Promise<ProviderResponse>,
    ) {
        this.#resource = resource;
        this.#isBusy = isBusy;
        this.#send = send;
    }

    /** Send a request to a path below the base URL, throwing at a limit. */
    async fetch(
        path: string,
        request: {
            /** The HTTP method, GET by default. */
            readonly method?: NonNullable<ProviderRequest["method"]>;
            /** The query. */
            readonly query?: ProviderQuery;
            /** The headers. */
            readonly headers?: Readonly<Record<string, string>>;
            /** The version to replace, null for any. */
            readonly version?: string | null;
            /** The body as JSON. */
            readonly body?: JsonObject;
        } = {},
    ): Promise<ProviderResponse> {
        // build the URL and the headers
        const { method, query = {}, version = null, body } = request;
        const given = Object.entries(query).filter(
            (each): each is [string, string] => each[1] !== undefined,
        );
        const search = new URLSearchParams(given).toString();
        const headers = {
            ...(body === undefined ? {} : { "content-type": "application/json" }),
            ...(version === null ? {} : { "if-match": version }),
            ...request.headers,
        };

        return await this.#request({
            url: `${this.#resource}${path}${search === "" ? "" : `?${search}`}`,
            headers,
            ...(method === undefined ? {} : { method }),
            ...(body === undefined ? {} : { body: JSON.stringify(JsonValue.of(body)) }),
        });
    }

    /** Send texts and files to a path at the origin of the API, throwing at a limit. */
    async upload(
        path: string,
        request: {
            /** The headers. */
            readonly headers: Readonly<Record<string, string>>;
            /** The texts, and references to files of the change. */
            readonly body: Exclude<ProviderRequest["body"], string | undefined>;
        },
    ): Promise<ProviderResponse> {
        const { headers, body } = request;

        return await this.#request({
            url: new URL(path, this.#resource).href,
            method: "POST",
            headers: { ...headers },
            body: [...body],
        });
    }

    /** Send a request, and end the method at a limit. */
    async #request(request: ProviderRequest): Promise<ProviderResponse> {
        const response = await this.#send(request);
        if (response.status === TOO_MANY || this.#isBusy(response)) {
            throw new BusyError(response);
        }

        return response;
    }

    /** Read a JSON object, undefined for the statuses of an absent one, 404 and 410 by default. */
    async get(
        path: string,
        query: ProviderQuery = {},
        absent: readonly number[] = ABSENT,
    ): Promise<JsonObject | undefined> {
        const response = await this.fetch(path, { query });
        if (absent.includes(response.status)) {
            return undefined;
        }

        return schema.jsonObject().parse(JSON.parse(this.require(path, response).body));
    }

    /** Require a success of a request to a path. */
    require(path: string, response: ProviderResponse): ProviderResponse {
        if (response.status < 200 || response.status >= 300) {
            throw new TypeError(`answer of '${path}' is invalid: status ${response.status}`);
        }

        return response;
    }
}
