import { ProviderId } from "@destack/account/authentication";
import type { ProviderClients } from "@destack/account/better-auth";
import { PrintTransport } from "@destack/email/print";
import { SesClient, SesTransport } from "@destack/email/ses";
import type { MailTransport } from "@destack/email/transport";
import {
    type Environment,
    FileSystemError,
    type HostCapability,
    type ServerTls,
} from "@destack/environment";
import { Failure } from "@destack/error";
import { AwsSecrets, type AwsSession, EnvelopeConfiguration } from "@destack/identity/aws";
import { SandboxLimits } from "@destack/sandbox";
import { schema } from "@destack/schema";
import { CliError } from "../error/index.ts";

/** Non-empty trimmed string field for configuration schemas. */
const nonEmpty = () => schema.string().trim().min(1);

/** Default cgroups v2 resource limits for sandboxed workloads on managed Linux hosts. */
export const DEFAULT_SANDBOX_LIMITS: SandboxLimits = {
    // 512 MiB: fits a Bun workload plus heap while capping a runaway app below 1/8 of a 4 GiB host
    memoryBytes: 512 * 1024 * 1024,
    // 100%: one vCPU so one app cannot starve sibling spaces on a multi-vCPU host
    cpuPercent: 100,
    // 256: covers bwrap, socat relays, and Bun GC/libuv threads on multi-vCPU hosts while blocking fork bombs
    maxTasks: 256,
};

/** Email delivery configuration shared by universe and regional machine processes. */
const mailConfiguration = schema.discriminatedUnion("kind", [
    schema
        .object({
            /** Deliver mail through AWS SES. */
            kind: schema.literal("ses"),
            /** The AWS SES region. */
            region: nonEmpty(),
            /** The verified sender address. */
            from: nonEmpty(),
            /** Custom SES endpoint URL for local testing. */
            endpoint: schema.url().exactOptional(),
            /** SES configuration set name. */
            configurationSet: nonEmpty().exactOptional(),
        })
        .strict(),
    schema
        .object({
            /** Print mail to stderr for local development. */
            kind: schema.literal("log"),
        })
        .strict(),
]);
/** Email delivery configuration shared by universe and regional machine processes. */
export type MailConfiguration = schema.Infer<typeof mailConfiguration>;
/** Email delivery configuration and transport builder shared by server processes. */
export const MailConfiguration = Object.assign(mailConfiguration, {
    /** Build a mail transport from configuration: AWS SES or stderr printing. */
    transport(
        mail: MailConfiguration,
        aws: Pick<AwsSession, "resolve">,
        environment: Environment<HostCapability>,
    ): MailTransport {
        if (mail.kind === "ses") {
            const endpoint = mail.endpoint ?? SesClient.endpoint(mail.region);
            const client = new SesClient({
                region: mail.region,
                endpoint,
                ...(mail.configurationSet === undefined
                    ? {}
                    : { configurationSet: mail.configurationSet }),
                credentials: () => aws.resolve(),
                environment,
            });

            return new SesTransport(client, { from: mail.from });
        }

        return new PrintTransport((text) => environment.process.stderr.writeSync(text));
    },
});

/** Common non-secret configuration fields shared by machine and universe roles. */
const COMMON_CONFIGURATION_FIELDS = {
    /** Data directory for local databases, blobs and runtime state. */
    directory: nonEmpty(),
    /** The universe's origin and its four serving domains. */
    universe: schema
        .object({
            /** The universe's origin URL. */
            origin: schema.url(),
            /** The domain Home's account pages serve under. */
            home: nonEmpty(),
            /** The domain spaces serve under. */
            space: nonEmpty(),
            /** The domain machines serve under. */
            machine: nonEmpty(),
            /** The domain sites serve under. */
            site: nonEmpty(),
        })
        .strict(),
    /** Interface address to listen on. */
    hostname: nonEmpty(),
    /** TCP port to listen on. */
    port: schema.number().int().positive().max(65_535),
    /** CloudWatch metrics target, or `"none"` to disable publishing. */
    metrics: schema.union([
        schema.literal("none"),
        schema
            .object({
                /** The AWS region CloudWatch metrics are published to. */
                region: nonEmpty(),
            })
            .strict(),
    ]),
    /** Path to the unpacked distribution layer, required outside a standalone release. */
    distribution: nonEmpty().exactOptional(),
    /** TLS certificate, optional client CA, and loopback readiness port, or `"none"`. */
    tls: schema.union([
        schema.literal("none"),
        schema
            .object({
                /** Path to the PEM certificate file. */
                certificate: nonEmpty(),
                /** Path to the client CA PEM file for mTLS. */
                authority: nonEmpty().exactOptional(),
                /** Loopback plain HTTP port for probes, local clients and workload egress. */
                probePort: schema.number().int().positive().max(65_535),
            })
            .strict(),
    ]),
    /** Email delivery configuration. */
    mail: MailConfiguration,
    /** Where runtime secrets are loaded from (`aws`, `file`, or `"none"`). */
    secrets: schema
        .union([
            schema.literal("none"),
            schema
                .object({
                    /** Read secrets JSON from AWS Secrets Manager. */
                    kind: schema.literal("aws"),
                    /** Secret ARN or name. */
                    id: nonEmpty(),
                    /** AWS region hosting the secret. */
                    region: nonEmpty(),
                })
                .strict(),
            schema
                .object({
                    /** Read secrets JSON from a local file. */
                    kind: schema.literal("file"),
                    /** Absolute path to the JSON secrets file. */
                    path: nonEmpty(),
                })
                .strict(),
        ])
        .default("none"),
};

/** Non-secret configuration file for a regional machine host. */
const machineConfiguration = schema
    .object({
        ...COMMON_CONFIGURATION_FIELDS,
        /** Destack region code (for example `"eu"` or `"us"`). */
        region: nonEmpty(),
        /** Public endpoint URL advertised to the universe. */
        endpoint: schema.url().exactOptional(),
        /** Regional S3 bucket and envelope, or `"none"` to run without archives locally. */
        bucket: schema.union([
            schema.literal("none"),
            schema
                .object({
                    /** The S3-compatible endpoint URL. */
                    endpoint: schema.url(),
                    /** The bucket name. */
                    name: nonEmpty(),
                    /** The AWS signing region for the bucket. */
                    region: nonEmpty(),
                    /** The envelope protecting the regional keyring (`aws-kms` or `local`). */
                    envelope: EnvelopeConfiguration,
                })
                .strict(),
        ]),
        /** Managed regional machine identity declared by the universe, or `"none"` locally. */
        machine: schema.union([
            schema.literal("none"),
            schema
                .object({
                    /** The machine's identifier. */
                    id: schema.identifier("machine"),
                    /** The platform account owning the machine. */
                    account: schema.identifier("account"),
                })
                .strict(),
        ]),
        /** Platform publisher handles whose releases are trusted on this machine. */
        publishers: schema.array(nonEmpty()),
        /** Entitlement policy for spaces hosted on this machine (`"enforce"` or `"ignore"`). */
        entitlements: schema.enum(["enforce", "ignore"]),
        /** Per-workload cgroups v2 limits on Linux, defaulting to `DEFAULT_SANDBOX_LIMITS`. */
        sandbox: SandboxLimits.default(DEFAULT_SANDBOX_LIMITS),
    })
    .strict();
/** Non-secret configuration file for a regional machine host. */
export type MachineConfiguration = schema.Infer<typeof machineConfiguration>;
/** Non-secret configuration file and reader for a regional machine host. */
export const MachineConfiguration = Object.assign(machineConfiguration, {
    read: readMachineConfiguration,
});

/** Non-secret configuration file for `--process=universe`. */
const universeConfiguration = schema
    .object({
        ...COMMON_CONFIGURATION_FIELDS,
        /** Path to the universe definition JSON file. */
        definition: nonEmpty(),
        /** S3 bucket storing the universe's blobs under `blobs/`, or `"none"` for local disk. */
        bucket: schema.union([
            schema.literal("none"),
            schema
                .object({
                    /** The S3-compatible endpoint URL. */
                    endpoint: schema.url(),
                    /** The bucket name. */
                    name: nonEmpty(),
                    /** The AWS signing region for the bucket. */
                    region: nonEmpty(),
                })
                .strict(),
        ]),
        /** Sign-in OAuth provider client IDs paired with `UniverseSecret`, or `"none"` locally. */
        providers: schema.union([
            schema.literal("none"),
            schema.partialRecord(
                ProviderId,
                schema
                    .object({
                        /** OAuth application client identifier. */
                        clientId: nonEmpty(),
                    })
                    .strict(),
            ),
        ]),
    })
    .strict();
/** Non-secret configuration file for `--process=universe`. */
export type UniverseConfiguration = schema.Infer<typeof universeConfiguration>;
/** Non-secret configuration file and reader for `--process=universe`. */
export const UniverseConfiguration = Object.assign(universeConfiguration, {
    read: readUniverseConfiguration,
});

/** Secret payload for a regional machine host, from Secrets Manager or file. */
const MachineSecret = schema
    .object({
        /** Managed machine signing key, required when `machine` is configured. */
        machineKey: nonEmpty().exactOptional(),
        /** TLS private key PEM, required when `tls` is configured. */
        tlsKey: nonEmpty().exactOptional(),
    })
    .strict();
/** Secret payload for a regional machine host. */
type MachineSecret = schema.Infer<typeof MachineSecret>;

/** Secret payload for `--process=universe`, loaded from Secrets Manager or file. */
const UniverseSecret = schema
    .object({
        /** PostgreSQL connection URL for the universe account database. */
        databaseUrl: nonEmpty(),
        /** Universe root keyring secret. */
        rootKey: nonEmpty(),
        /** TLS private key PEM, required when `tls` is configured. */
        tlsKey: nonEmpty().exactOptional(),
        /** OAuth provider client secrets, paired 1:1 with `UniverseConfiguration.providers`. */
        providers: schema.partialRecord(ProviderId, nonEmpty()).exactOptional(),
    })
    .strict();
/** Secret payload for `--process=universe`. */
type UniverseSecret = schema.Infer<typeof UniverseSecret>;

/** Load and validate configuration, secrets, and TLS materials for a regional machine. */
async function readMachineConfiguration(
    environment: Environment<"files" | "process">,
    credentials: Pick<AwsSession, "resolve">,
): Promise<{
    readonly configuration: MachineConfiguration;
    readonly secrets: MachineSecret;
    readonly tls: ServerTls | undefined;
}> {
    // load configuration and secrets
    const configuration = await readConfiguration(environment, MachineConfiguration);
    const secrets = await readSecrets(
        environment,
        credentials,
        MachineSecret,
        configuration.secrets,
    );

    // enforce paired machine identity and signing key
    if (configuration.machine !== "none" && secrets.machineKey === undefined) {
        throw CliError.of(
            "SETTING_INVALID",
            "setting 'machineKey' is invalid: must be set when configuration has 'machine'",
        );
    }
    if (configuration.machine === "none" && secrets.machineKey !== undefined) {
        throw CliError.of(
            "SETTING_INVALID",
            "setting 'machineKey' is invalid: must be omitted when configuration sets 'machine' to 'none'",
        );
    }
    const tls = await readTls(environment, configuration.tls, secrets.tlsKey);

    return { configuration, secrets, tls };
}

/** Load and validate configuration, secrets, providers, and TLS for `--process=universe`. */
async function readUniverseConfiguration(
    environment: Environment<"files" | "process">,
    credentials: Pick<AwsSession, "resolve">,
): Promise<{
    readonly configuration: UniverseConfiguration;
    readonly secrets: UniverseSecret;
    readonly providers: ProviderClients;
    readonly tls: ServerTls | undefined;
}> {
    // load configuration, secrets, OAuth providers, and TLS materials
    const configuration = await readConfiguration(
        environment,
        UniverseConfiguration,
        "/etc/destack/universe.json",
    );
    const secrets = await readSecrets(
        environment,
        credentials,
        UniverseSecret,
        configuration.secrets,
    );
    const providers = pairProviders(configuration.providers, secrets.providers);
    const tls = await readTls(environment, configuration.tls, secrets.tlsKey);

    return { configuration, secrets, providers, tls };
}

/** Pair OAuth provider client IDs with their secrets, refusing any provider present in only one. */
function pairProviders(
    configured: UniverseConfiguration["providers"],
    secretValues: UniverseSecret["providers"],
): ProviderClients {
    const entries: [ProviderId, { readonly clientId: string; readonly clientSecret: string }][] =
        [];
    for (const id of ProviderId.options) {
        const client = configured === "none" ? undefined : configured[id];
        const clientSecret = secretValues?.[id];
        if (client !== undefined && clientSecret === undefined) {
            throw CliError.of(
                "SETTING_INVALID",
                `provider '${id}' is invalid: secret 'providers.${id}' must be set`,
            );
        }
        if (client === undefined && clientSecret !== undefined) {
            throw CliError.of(
                "SETTING_INVALID",
                `provider '${id}' is invalid: configuration must declare provider '${id}'`,
            );
        }
        if (client !== undefined && clientSecret !== undefined) {
            entries.push([id, { clientId: client.clientId, clientSecret }]);
        }
    }

    return Object.fromEntries(entries);
}

/** Read and validate a role's JSON configuration file from `DESTACK_CONFIG_FILE`. */
async function readConfiguration<Value>(
    environment: Environment<"files" | "process">,
    configurationSchema: schema.Schema<Value>,
    fallbackPath?: string,
): Promise<Value> {
    // read the JSON configuration file named by DESTACK_CONFIG_FILE or the role's default path
    const configured = environment.process.variables["DESTACK_CONFIG_FILE"]?.trim();
    const path =
        configured !== undefined && configured !== ""
            ? configured
            : fallbackPath !== undefined && (await environment.files.exists(fallbackPath))
              ? fallbackPath
              : undefined;
    if (path === undefined) {
        throw CliError.of(
            "SETTING_INVALID",
            "setting 'DESTACK_CONFIG_FILE' is invalid: must be set",
        );
    }
    const text = await environment.files.readTextFile(path);

    return configurationSchema.parse(JSON.parse(text));
}

/** Load and validate a role's secrets from the source configured in its JSON file. */
async function readSecrets<Value>(
    environment: Environment<"files" | "process">,
    credentials: Pick<AwsSession, "resolve">,
    secretsSchema: schema.Schema<Value>,
    configured: MachineConfiguration["secrets"],
): Promise<Value> {
    // read raw secret payload from a local file, AWS Secrets Manager, or empty object
    let raw: unknown;
    let source: string;
    if (configured === "none") {
        source = "empty secrets";
        raw = {};
    } else if (configured.kind === "file") {
        source = configured.path;
        try {
            raw = JSON.parse(await environment.files.readTextFile(configured.path));
        } catch {
            throw CliError.of(
                "SETTING_INVALID",
                `secrets file '${configured.path}' is invalid: must contain valid JSON`,
            );
        }
    } else {
        source = configured.id;
        const secrets = new AwsSecrets({
            region: configured.region,
            credentials: () => credentials.resolve(),
            environment,
        });
        raw = await secrets.read(configured.id);
    }

    // validate without leaking any secret bytes in error messages
    const parsed = secretsSchema.safeParse(raw);
    if (!parsed.success) {
        const issue = parsed.error.issues[0];
        const field =
            issue !== undefined && issue.path.length > 0 ? String(issue.path[0]) : undefined;
        throw CliError.of(
            "SETTING_INVALID",
            field === undefined
                ? `secret '${source}' is invalid: payload must match schema`
                : `secret '${source}' is invalid: field '${field}' must be valid`,
        );
    }

    return parsed.data;
}

/** Load TLS certificate and client CA paired with the secret private key PEM. */
async function readTls(
    environment: Environment<"files">,
    tls: MachineConfiguration["tls"],
    keyPem: string | undefined,
): Promise<ServerTls | undefined> {
    if (tls === "none" && keyPem === undefined) {
        return undefined;
    }
    if (tls === "none") {
        throw CliError.of(
            "SETTING_INVALID",
            "setting 'tlsKey' is invalid: must be omitted when configuration sets 'tls' to 'none'",
        );
    }
    if (keyPem === undefined) {
        throw CliError.of(
            "SETTING_INVALID",
            "setting 'tlsKey' is invalid: must be set when configuration has 'tls'",
        );
    }
    const [cert, ca] = await Promise.all([
        environment.files.readTextFile(tls.certificate),
        tls.authority === undefined
            ? undefined
            : environment.files.readTextFile(tls.authority).catch((error: unknown) => {
                  const detail = FileSystemError.is(error, "FILE_NOT_FOUND")
                      ? `file '${tls.authority}' is missing`
                      : `file '${tls.authority}' cannot be read: ${Failure.of(error).message}`;
                  throw CliError.of(
                      "SETTING_INVALID",
                      `setting 'tls.authority' is invalid: ${detail}`,
                      {
                          cause: error,
                      },
                  );
              }),
    ]);
    if (ca !== undefined && ca.trim() === "") {
        throw CliError.of("SETTING_INVALID", "setting 'tls.authority' is invalid: file is empty");
    }

    return {
        cert,
        key: keyPem,
        ...(ca === undefined ? {} : { ca }),
    };
}
