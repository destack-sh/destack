import { join } from "node:path";
import { AwsSession } from "@destack/identity/aws";
import { expect, onTestFinished, test } from "@destack/test";
import { testSimulation } from "@destack/test/world";
import { DEFAULT_SANDBOX_LIMITS, MachineConfiguration, UniverseConfiguration } from "./config.ts";

/** Valid machine configuration fixture matching `MachineConfiguration`. */
const VALID_SERVER_CONFIGURATION: MachineConfiguration = {
    directory: "/var/lib/destack",
    universe: {
        origin: "https://universe.destack.app",
        home: "destack.app",
        space: "destack.space",
        machine: "destack.computer",
        site: "destack.sh",
    },
    hostname: "0.0.0.0",
    port: 7470,
    region: "eu",
    metrics: "none",
    tls: "none",
    mail: { kind: "log" },
    publishers: ["destack"],
    entitlements: "enforce",
    sandbox: DEFAULT_SANDBOX_LIMITS,
    secrets: "none",
    machine: "none",
    bucket: {
        endpoint: "https://s3.eu-central-1.amazonaws.com",
        name: "destack-eu",
        region: "eu-central-1",
        envelope: { kind: "local" },
    },
};

/** Valid universe configuration fixture matching `UniverseConfiguration`. */
const VALID_UNIVERSE_CONFIGURATION: UniverseConfiguration = {
    directory: "/var/lib/destack",
    universe: {
        origin: "https://universe.destack.app",
        home: "destack.app",
        space: "destack.space",
        machine: "destack.computer",
        site: "destack.sh",
    },
    hostname: "127.0.0.1",
    port: 4100,
    definition: "/etc/destack/definition.json",
    metrics: "none",
    tls: "none",
    bucket: "none",
    providers: "none",
    mail: { kind: "log" },
    secrets: "none",
};

/** Extract the error message from a rejected promise. */
async function errorOf(promise: Promise<unknown>): Promise<string> {
    return await promise.then(
        () => "unexpected-success",
        (error: unknown) => (error instanceof Error ? error.message : String(error)),
    );
}

test("resolve static AWS credentials from environment", async () => {
    await using simulation = testSimulation();
    const base = simulation.environment("host");
    const environment = {
        ...base,
        process: {
            ...base.process,
            variables: {
                AWS_ACCESS_KEY_ID: "AKIASTATIC",
                AWS_SECRET_ACCESS_KEY: "secret-static",
                AWS_SESSION_TOKEN: "token-static",
            },
        },
    };
    const credentials = await new AwsSession(environment).resolve();
    expect(credentials).toEqual({
        accessKeyId: "AKIASTATIC",
        secretAccessKey: "secret-static",
        sessionToken: "token-static",
    });
});

test("fetch, cache, and refresh IMDSv2 credentials", async () => {
    await using simulation = testSimulation();
    const base = simulation.environment("host");
    let calls = 0;
    const environment = {
        ...base,
        process: { ...base.process, variables: {} },
        network: {
            ...base.network,
            fetch: async (request: Request) => {
                const url = new URL(request.url);
                if (request.method === "PUT" && url.pathname === "/latest/api/token") {
                    return new Response("imds-token", { status: 200 });
                }
                if (request.headers.get("x-aws-ec2-metadata-token") !== "imds-token") {
                    return new Response("missing token", { status: 401 });
                }
                if (url.pathname === "/latest/meta-data/iam/security-credentials/") {
                    return new Response("destack-server-role\n", { status: 200 });
                }
                if (
                    url.pathname ===
                    "/latest/meta-data/iam/security-credentials/destack-server-role"
                ) {
                    calls += 1;

                    return Response.json({
                        AccessKeyId: `ASIA-${calls}`,
                        SecretAccessKey: `secret-${calls}`,
                        Token: `token-${calls}`,
                        Expiration: new Date(simulation.clock.now() + 3_600_000).toISOString(),
                    });
                }

                return new Response("not found", { status: 404 });
            },
        },
    };
    const provider = new AwsSession(environment, "http://imds.test");
    const first = await provider.resolve();
    const cached = await provider.resolve();

    // advance within the 5-minute refresh margin and confirm credentials refresh
    await simulation.jump(simulation.clock.now() + 3_400_000);
    const refreshed = await provider.resolve();
    expect({ first, cached, refreshed, calls }).toEqual({
        first: { accessKeyId: "ASIA-1", secretAccessKey: "secret-1", sessionToken: "token-1" },
        cached: { accessKeyId: "ASIA-1", secretAccessKey: "secret-1", sessionToken: "token-1" },
        refreshed: { accessKeyId: "ASIA-2", secretAccessKey: "secret-2", sessionToken: "token-2" },
        calls: 2,
    });
});

test("sign Secrets Manager requests and refuse broken payloads", async () => {
    await using simulation = testSimulation();
    const base = simulation.environment("host");
    const directory = await base.files.makeTemporaryDirectory("destack-secrets-");
    onTestFinished(() => base.files.remove(directory, { recursive: true, force: true }));
    const universeConfigurationPath = join(directory, "universe.json");
    const serverConfigurationPath = join(directory, "server.json");
    await base.files.writeTextFile(
        universeConfigurationPath,
        JSON.stringify({
            ...VALID_UNIVERSE_CONFIGURATION,
            secrets: {
                kind: "aws",
                id: "destack-prod-universe-secrets",
                region: "eu-central-1",
            },
        }),
    );
    await base.files.writeTextFile(
        serverConfigurationPath,
        JSON.stringify(VALID_SERVER_CONFIGURATION),
    );

    let capturedTarget: string | null = null;
    let capturedAuthPrefix = "";
    let capturedBody = "";
    let nextPayload = JSON.stringify({
        databaseUrl: "postgres://u:p@db/destack",
        rootKey: "sealed-root-key",
    });
    const credentialsProvider = {
        resolve: async () => ({
            accessKeyId: "AKIATEST",
            secretAccessKey: "test-secret",
        }),
    };
    const environment = {
        ...base,
        process: {
            ...base.process,
            variables: {
                DESTACK_CONFIG_FILE: universeConfigurationPath,
            },
        },
        network: {
            ...base.network,
            fetch: async (request: Request) => {
                capturedTarget = request.headers.get("x-amz-target");
                capturedAuthPrefix = (request.headers.get("authorization") ?? "").slice(0, 39);
                capturedBody = await request.text();

                return Response.json({ SecretString: nextPayload });
            },
        },
    };
    const loaded = (await UniverseConfiguration.read(environment, credentialsProvider)).secrets;

    // refuse malformed JSON without leaking any characters of the secret value
    nextPayload = "{BROKEN_SENSITIVE_TOKEN_12345";
    const brokenError = await errorOf(UniverseConfiguration.read(environment, credentialsProvider));

    // refuse missing required field without leaking other secret values
    nextPayload = JSON.stringify({ databaseUrl: "postgres://u:p@db/destack" });
    const missingFieldError = await errorOf(
        UniverseConfiguration.read(environment, credentialsProvider),
    );

    expect({
        capturedTarget,
        capturedAuthPrefix,
        capturedBody,
        loaded,
        brokenError,
        missingFieldError,
    }).toEqual({
        capturedTarget: "secretsmanager.GetSecretValue",
        capturedAuthPrefix: "AWS4-HMAC-SHA256 Credential=AKIATEST/20",
        capturedBody: JSON.stringify({ SecretId: "destack-prod-universe-secrets" }),
        loaded: {
            databaseUrl: "postgres://u:p@db/destack",
            rootKey: "sealed-root-key",
        },
        brokenError: "secret 'destack-prod-universe-secrets' is not a valid JSON object",
        missingFieldError:
            "secret 'destack-prod-universe-secrets' is invalid: field 'rootKey' must be valid",
    });
});

test("validate paired server, TLS, and provider settings", async () => {
    await using simulation = testSimulation();
    const base = simulation.environment("host");
    const directory = await base.files.makeTemporaryDirectory("destack-config-");
    onTestFinished(() => base.files.remove(directory, { recursive: true, force: true }));
    const credentialsProvider = {
        resolve: async () => ({ accessKeyId: "AKIATEST", secretAccessKey: "test-secret" }),
    };

    // write a certificate, its authority and an authority without text
    const certificate = join(directory, "origin.pem");
    const authority = join(directory, "ca.pem");
    const emptyAuthority = join(directory, "empty-ca.pem");
    const missingAuthority = join(directory, "missing-ca.pem");
    await base.files.writeTextFile(certificate, "CERT-PEM");
    await base.files.writeTextFile(authority, "CA-PEM");
    await base.files.writeTextFile(emptyAuthority, "   \n");

    /** Read a configuration of a kind from a file, with the secrets beside it. */
    const read = async <Read>(
        kind: {
            read: (from: typeof base, credentials: typeof credentialsProvider) => Promise<Read>;
        },
        configuration: object,
        secrets?: object,
    ) => {
        const path = join(directory, "configuration.json");
        const secretsPath = join(directory, "secrets.json");
        const from = secrets === undefined ? {} : { secrets: { kind: "file", path: secretsPath } };
        await base.files.writeTextFile(path, JSON.stringify({ ...configuration, ...from }));
        await base.files.writeTextFile(secretsPath, JSON.stringify(secrets ?? {}));
        const variables = { DESTACK_CONFIG_FILE: path };

        return await kind.read(
            { ...base, process: { ...base.process, variables } },
            credentialsProvider,
        );
    };

    // refuse missing DESTACK_CONFIG_FILE
    const missingConfigurationFile = await errorOf(
        MachineConfiguration.read(
            { ...base, process: { ...base.process, variables: {} } },
            credentialsProvider,
        ),
    );

    // load valid server settings with TLS and paired machine identity
    const paired = {
        ...VALID_SERVER_CONFIGURATION,
        tls: { certificate, authority, probePort: 7479 },
        machine: {
            id: "machine-01996ab0-0000-7000-8000-000000000001",
            account: "account-01996ab0-0000-7000-8000-000000000002",
        },
    };
    const machineSecrets = { machineKey: "sealed-machine-key", tlsKey: "KEY-PEM" };
    const fullServer = await read(MachineConfiguration, paired, machineSecrets);
    const missingMachineKey = await errorOf(read(MachineConfiguration, paired));
    const missingMachineConfiguration = await errorOf(
        read(MachineConfiguration, VALID_SERVER_CONFIGURATION, machineSecrets),
    );

    // refuse a missing and an empty authority
    const authorityErrors = [];
    for (const path of [missingAuthority, emptyAuthority]) {
        const tls = { certificate, authority: path, probePort: 7479 };
        const server = { ...VALID_SERVER_CONFIGURATION, tls };
        authorityErrors.push(
            await errorOf(read(MachineConfiguration, server, { tlsKey: "KEY-PEM" })),
        );
    }

    // pair OAuth providers between universe configuration and secrets, refusing mismatches
    const universe = {
        ...VALID_UNIVERSE_CONFIGURATION,
        providers: { github: { clientId: "gh-id" } },
    };
    const secrets = { databaseUrl: "postgresql://u:p@127.0.0.1/destack", rootKey: "root-key" };
    const pairedUniverse = await read(UniverseConfiguration, universe, {
        ...secrets,
        providers: { github: "gh-secret" },
    });
    const missingProviderSecret = await errorOf(read(UniverseConfiguration, universe, secrets));
    const extraProviderSecret = await errorOf(
        read(UniverseConfiguration, universe, {
            ...secrets,
            providers: { github: "gh-secret", google: "google-secret" },
        }),
    );

    expect({
        missingConfigurationFile,
        serverRegion: fullServer.configuration.region,
        serverTls: fullServer.tls,
        missingMachineKey,
        missingMachineConfiguration,
        authorityErrors,
        universeProviders: pairedUniverse.providers,
        missingProviderSecret,
        extraProviderSecret,
    }).toEqual({
        missingConfigurationFile: "setting 'DESTACK_CONFIG_FILE' is invalid: must be set",
        serverRegion: "eu",
        serverTls: { cert: "CERT-PEM", key: "KEY-PEM", ca: "CA-PEM" },
        missingMachineKey:
            "setting 'machineKey' is invalid: must be set when configuration has 'machine'",
        missingMachineConfiguration:
            "setting 'machineKey' is invalid: must be omitted when configuration sets 'machine' to 'none'",
        authorityErrors: [
            `setting 'tls.authority' is invalid: file '${missingAuthority}' is missing`,
            "setting 'tls.authority' is invalid: file is empty",
        ],
        universeProviders: { github: { clientId: "gh-id", clientSecret: "gh-secret" } },
        missingProviderSecret:
            "provider 'github' is invalid: secret 'providers.github' must be set",
        extraProviderSecret:
            "provider 'google' is invalid: configuration must declare provider 'google'",
    });
});
