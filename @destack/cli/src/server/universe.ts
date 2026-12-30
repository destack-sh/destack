import { join } from "node:path";
import { UniverseOrigin } from "@destack/account/address";
import { S3Client } from "@destack/bucket/s3";
import { PrintTransport } from "@destack/email/print";
import { SesClient, SesTransport } from "@destack/email/ses";
import type { MailTransport } from "@destack/email/transport";
import type { Environment, HostCapability } from "@destack/environment";
import { AwsSession } from "@destack/identity/aws";
import { DISTRIBUTION_LAYER, DistributionManifest, DistributionPlatform } from "@destack/package";
import { BunDistribution } from "@destack/package/bun";
import { BuildLayer } from "@destack/package/manifest";
import { schema } from "@destack/schema";
import { TelemetryScope } from "@destack/telemetry";
import { Universe, UniverseDefinition } from "@destack/universe";
import { Mail } from "../email/index.ts";
import { Install } from "@destack/update";
import { CliError } from "../error/index.ts";
import { loadUniverseSettings, type MailConfiguration } from "./config.ts";
import { CloudWatchReporter } from "./metrics.ts";

/** Run a headless universe server, or replace a lost machine with `replace <from> <to>`. */
export async function runUniverse(
    environment: Environment<HostCapability>,
    arguments_: readonly string[] = [],
): Promise<void> {
    // dispatch `destack universe replace <from-machine-id> <to-machine-id>`
    if (arguments_[0] === "replace") {
        const [, rawFrom, rawTo, ...extra] = arguments_;
        if (rawFrom === undefined || rawTo === undefined || extra.length > 0) {
            throw CliError.of(
                "SETTING_INVALID",
                "setting 'replace' is invalid: usage is 'destack universe replace <from-machine-id> <to-machine-id>'",
            );
        }
        const machineSchema = schema.identifier("machine");
        const fromMachine = machineSchema.parse(rawFrom);
        const toMachine = machineSchema.parse(rawTo);
        const aws = new AwsSession(environment);
        const { secrets } = await loadUniverseSettings(environment, aws);
        const replaced = await Universe.replace({
            database: secrets.databaseUrl,
            fromMachine,
            toMachine,
            environment,
        });
        for (const item of replaced) {
            environment.process.stdout.writeSync(`${item.space} epoch=${item.epoch}\n`);
        }

        return;
    }

    // load and validate the universe configuration file, secrets, OAuth providers and TLS
    const { executable, runtime } = environment.process;
    const aws = new AwsSession(environment);
    const { configuration, secrets, providers, tls } = await loadUniverseSettings(environment, aws);
    const origin = new UniverseOrigin(configuration.universe.origin, {
        home: configuration.universe.home,
        space: configuration.universe.space,
        machine: configuration.universe.machine,
        site: configuration.universe.site,
    });
    const definition = UniverseDefinition.parse(
        JSON.parse(await environment.files.readTextFile(configuration.definition)),
    );

    // configure S3 blob storage when set, else fall back to local disk
    const bucket =
        configuration.bucket === "none"
            ? undefined
            : S3Client.of(
                  {
                      location: {
                          endpoint: new URL(configuration.bucket.endpoint),
                          bucket: configuration.bucket.name,
                          region: configuration.bucket.region,
                      },
                      credentials: () => aws.resolve(),
                  },
                  environment,
              );

    // open designed, localized account mail over SES or stderr print transport
    const transport = createMailTransport(configuration.mail, aws, environment);
    const mail = await Mail.open({ transport, origin: origin.origin, environment });
    const scope = TelemetryScope.of(import.meta.destack.package, environment.telemetry);

    // open the distribution layer shipped beside the release binary
    const resources =
        configuration.distribution ??
        (runtime.isStandalone ? Install.resources(executable) : undefined);
    if (resources === undefined) {
        throw CliError.of(
            "SETTING_INVALID",
            "setting 'distribution' is invalid: must be set outside a standalone release",
        );
    }
    const manifest = await BunDistribution.read(resources, environment.files);
    const target = DistributionPlatform.parse(
        `${environment.host.os}-${environment.host.architecture}`,
    );
    const layer = await BuildLayer.open(join(resources, DISTRIBUTION_LAYER), environment);

    // serve the universe over HTTP or HTTPS until SIGINT or SIGTERM, starting metrics once ready
    const { metrics } = configuration;
    let publisher: CloudWatchReporter | undefined;
    try {
        await Universe.run({
            environment,
            definition,
            origin,
            database: secrets.databaseUrl,
            rootKey: secrets.rootKey,
            providers,
            mail,
            directory: configuration.directory,
            ...(bucket === undefined ? {} : { bucket }),
            report: (error) => {
                scope.captureException(error, { isEscaped: true });
            },
            distribution: DistributionManifest.releases(manifest, target),
            layer,
            isPublicOnly: true,
            hostname: configuration.hostname,
            port: configuration.port,
            ...(configuration.tls === "none" ? {} : { probePort: configuration.tls.probePort }),
            ...(tls === undefined ? {} : { tls }),
            ...(metrics === "none"
                ? {}
                : {
                      ready: () => {
                          publisher = new CloudWatchReporter({
                              awsRegion: metrics.region,
                              dimensionRegion: "universe",
                              dataDirectory: configuration.directory,
                              credentials: aws,
                              environment,
                          });
                          publisher.start();
                      },
                  }),
        });
    } finally {
        publisher?.stop();
    }
}

/** Build a mail transport from configuration: AWS SES or stderr printing. */
export function createMailTransport(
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
}
