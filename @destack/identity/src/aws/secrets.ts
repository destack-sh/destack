import type { Environment } from "@destack/environment";
import { schema } from "@destack/schema";
import { type AwsCredentials, AwsSigner } from "./signature.ts";

/** Schema of the AWS Secrets Manager GetSecretValue JSON response. */
const SecretValueResponse = schema.looseObject({
    SecretString: schema.string().min(1),
});

/** Options for reading secrets from AWS Secrets Manager in one region. */
export interface AwsSecretsOptions {
    /** AWS region hosting Secrets Manager. */
    readonly region: string;
    /** Credential resolver signing GetSecretValue requests. */
    readonly credentials: () => Promise<AwsCredentials>;
    /** Host environment providing clock, crypto and network. */
    readonly environment: Environment;
}

/** Client reading JSON secrets from AWS Secrets Manager via SigV4. */
export class AwsSecrets {
    /** AWS region hosting Secrets Manager. */
    readonly #region: string;
    /** Credential resolver signing GetSecretValue requests. */
    readonly #credentials: () => Promise<AwsCredentials>;
    /** Host environment providing clock, crypto and network. */
    readonly #environment: Environment;

    /** Create an AWS Secrets Manager client for one region. */
    constructor(options: AwsSecretsOptions) {
        this.#region = options.region;
        this.#credentials = options.credentials;
        this.#environment = options.environment;
    }

    /** Fetch and JSON-parse a secret by ID without leaking secret bytes on error. */
    async read(secretId: string): Promise<unknown> {
        // sign and send GetSecretValue via AWS SigV4
        const credentials = await this.#credentials();
        const url = new URL(`https://secretsmanager.${this.#region}.amazonaws.com/`);
        const body = JSON.stringify({ SecretId: secretId });
        const now = new Date(this.#environment.clock.now());
        const payloadHash = await AwsSigner.payloadHash(body, this.#environment.crypto);
        const signer = new AwsSigner({
            region: this.#region,
            service: "secretsmanager",
            credentials,
            crypto: this.#environment.crypto,
        });
        const headers = await signer.authorize(
            {
                method: "POST",
                path: "/",
                query: [],
                headers: {
                    host: url.host,
                    "content-type": "application/x-amz-json-1.1",
                    "x-amz-target": "secretsmanager.GetSecretValue",
                },
                payloadHash,
            },
            now,
        );
        const response = await this.#environment.network.fetch(
            new Request(url.href, { method: "POST", headers, body }),
        );
        if (!response.ok) {
            throw new Error(
                `secrets manager GetSecretValue for '${secretId}' failed with HTTP ${response.status}`,
            );
        }

        // parse the HTTP response and secret payload without leaking any secret bytes on error
        try {
            const parsedResponse = SecretValueResponse.safeParse(await response.json());
            if (!parsedResponse.success) {
                throw new Error("missing SecretString");
            }

            return JSON.parse(parsedResponse.data.SecretString);
        } catch {
            throw new Error(`secret '${secretId}' is not a valid JSON object`);
        }
    }
}
