import type { Environment } from "@destack/environment";
import { schema } from "@destack/schema";

/** How long one Cloudflare API request may take, in milliseconds. */
const REQUEST_MILLISECONDS = 30_000;

/** A Cloudflare API answer. */
const CloudflareAnswer = schema
    .object({
        success: schema.boolean(),
        errors: schema.array(schema.object({ message: schema.string() }).strip()),
        result: schema.unknown(),
    })
    .strip();

/** The Cloudflare API of one account, called with one token. */
export class CloudflareApi {
    /** The account the requests act on. */
    readonly account: string;
    /** The API token the requests send. */
    readonly token: string;
    /** The environment sending the requests. */
    readonly environment: Environment;

    /** Create the API of an account over a token. */
    constructor(account: string, token: string, environment: Environment) {
        this.account = account;
        this.token = token;
        this.environment = environment;
    }

    /** Send a request on the account's path, refusing a failed answer, and answer its result. */
    async request(
        method: string,
        path: string,
        body?: unknown,
        headers: Readonly<Record<string, string>> = {},
    ): Promise<unknown> {
        // send the request with the token
        const { network, clock } = this.environment;
        const response = await network.fetch(
            new Request(`https://api.cloudflare.com/client/v4/accounts/${this.account}/${path}`, {
                method,
                headers: {
                    ...headers,
                    Authorization: `Bearer ${this.token}`,
                    "Content-Type": "application/json",
                },
                body: body === undefined ? undefined : JSON.stringify(body),
                signal: clock.timeout(REQUEST_MILLISECONDS),
            }),
        );

        // refuse a failed answer with Cloudflare's errors
        const answer = CloudflareAnswer.parse(await response.json());
        if (!response.ok || !answer.success) {
            const errors = answer.errors.map((error) => error.message).join("; ");
            throw new Error(
                `cloudflare refused '${method}' '${path}' with '${response.status}': '${errors}'`,
            );
        }

        return answer.result;
    }
}
