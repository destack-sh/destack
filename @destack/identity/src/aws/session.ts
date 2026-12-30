import type { Environment } from "@destack/environment";
import { schema } from "@destack/schema";
import type { AwsCredentials } from "./signature.ts";

/** EC2 Instance Metadata Service v2 base URL. */
const IMDS_ORIGIN = "http://169.254.169.254";

/** Lifetime in seconds requested for IMDSv2 session tokens. */
const IMDS_TOKEN_TTL_SECONDS = "21600";

/** Refresh cached IMDSv2 role credentials this many milliseconds before expiration. */
const REFRESH_MARGIN_MILLISECONDS = 300_000;

/** Timeout per EC2 IMDSv2 metadata hop (2 s, matching AWS SDK IMDS defaults). */
const IMDS_TIMEOUT_MILLISECONDS = 2_000;

/** Schema of the EC2 IMDSv2 IAM security-credentials JSON payload. */
const ImdsCredentials = schema.looseObject({
    AccessKeyId: schema.string().min(1),
    SecretAccessKey: schema.string().min(1),
    Token: schema.string().min(1),
    Expiration: schema.string().min(1),
});

/** Resolves AWS credentials from static environment variables or EC2 IMDSv2 instance roles. */
export class AwsSession {
    /** Host environment providing process variables, clock and network. */
    readonly #environment: Environment<"process">;
    /** IMDS base URL, overridable in tests. */
    readonly #imdsOrigin: string;
    /** Cached temporary role credentials and their expiration timestamp. */
    #cached: { readonly credentials: AwsCredentials; readonly expiresAt: number } | undefined;
    /** In-flight refresh shared across concurrent callers. */
    #refreshing: Promise<AwsCredentials> | undefined;

    /** Create an AWS credential session for a host environment. */
    constructor(environment: Environment<"process">, imdsOrigin: string = IMDS_ORIGIN) {
        this.#environment = environment;
        this.#imdsOrigin = imdsOrigin;
    }

    /** Resolve current AWS credentials, refreshing IMDSv2 role credentials before expiry. */
    async resolve(): Promise<AwsCredentials> {
        // prefer explicit static environment credentials when configured
        const { variables } = this.#environment.process;
        const accessKeyId = variables["AWS_ACCESS_KEY_ID"];
        const secretAccessKey = variables["AWS_SECRET_ACCESS_KEY"];
        if (
            accessKeyId !== undefined &&
            accessKeyId.trim() !== "" &&
            secretAccessKey !== undefined &&
            secretAccessKey.trim() !== ""
        ) {
            const sessionToken = variables["AWS_SESSION_TOKEN"];

            return {
                accessKeyId,
                secretAccessKey,
                ...(sessionToken === undefined || sessionToken.trim() === ""
                    ? {}
                    : { sessionToken }),
            };
        }

        // reuse cached IMDSv2 credentials until within the refresh margin
        const now = this.#environment.clock.now();
        if (
            this.#cached !== undefined &&
            now + REFRESH_MARGIN_MILLISECONDS < this.#cached.expiresAt
        ) {
            return this.#cached.credentials;
        }

        // deduplicate concurrent IMDSv2 refreshes, falling back to still-valid cached creds on error
        this.#refreshing ??= this.#fetchImds().finally(() => {
            this.#refreshing = undefined;
        });
        try {
            return await this.#refreshing;
        } catch (error) {
            if (this.#cached !== undefined && now < this.#cached.expiresAt) {
                return this.#cached.credentials;
            }
            throw error;
        }
    }

    /** Fetch temporary IAM role credentials from EC2 IMDSv2. */
    async #fetchImds(): Promise<AwsCredentials> {
        // obtain an IMDSv2 session token within the IMDS hop timeout
        const { clock, network } = this.#environment;
        const tokenResponse = await network.fetch(
            new Request(`${this.#imdsOrigin}/latest/api/token`, {
                method: "PUT",
                headers: { "x-aws-ec2-metadata-token-ttl-seconds": IMDS_TOKEN_TTL_SECONDS },
                signal: clock.timeout(IMDS_TIMEOUT_MILLISECONDS),
            }),
        );
        if (!tokenResponse.ok) {
            throw new Error(
                `AWS credentials are not configured and IMDSv2 token request failed with HTTP ${tokenResponse.status}`,
            );
        }
        const token = (await tokenResponse.text()).trim();
        const headers = { "x-aws-ec2-metadata-token": token };

        // read the attached IAM role name
        const roleResponse = await network.fetch(
            new Request(`${this.#imdsOrigin}/latest/meta-data/iam/security-credentials/`, {
                headers,
                signal: clock.timeout(IMDS_TIMEOUT_MILLISECONDS),
            }),
        );
        if (!roleResponse.ok) {
            throw new Error(`IMDSv2 IAM role lookup failed with HTTP ${roleResponse.status}`);
        }
        const role = (await roleResponse.text()).trim().split("\n")[0]?.trim();
        if (role === undefined || role === "") {
            throw new Error("IMDSv2 returned no IAM role attached to this instance");
        }

        // fetch and cache the temporary credentials for that role
        const credentialsResponse = await network.fetch(
            new Request(`${this.#imdsOrigin}/latest/meta-data/iam/security-credentials/${role}`, {
                headers,
                signal: clock.timeout(IMDS_TIMEOUT_MILLISECONDS),
            }),
        );
        if (!credentialsResponse.ok) {
            throw new Error(
                `IMDSv2 credentials lookup for role '${role}' failed with HTTP ${credentialsResponse.status}`,
            );
        }
        const parsed = ImdsCredentials.parse(await credentialsResponse.json());
        const credentials: AwsCredentials = {
            accessKeyId: parsed.AccessKeyId,
            secretAccessKey: parsed.SecretAccessKey,
            sessionToken: parsed.Token,
        };
        const expiresAt = Date.parse(parsed.Expiration);
        if (!Number.isFinite(expiresAt)) {
            throw new Error(`IMDSv2 returned invalid expiration timestamp '${parsed.Expiration}'`);
        }
        this.#cached = { credentials, expiresAt };

        return credentials;
    }
}
