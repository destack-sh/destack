import { UniverseOrigin } from "@destack/account/address";
import { S3Client } from "@destack/bucket/s3";
import { mailConnector } from "@destack/email/transport";
import type { Environment, HostCapability } from "@destack/environment";
import { AwsSession, Envelope } from "@destack/identity/aws";
import { RegionKeyring } from "@destack/machine";
import { Computer } from "@destack/machine/computer";
import { TelemetryScope } from "@destack/telemetry";
import { Install } from "@destack/update";
import { CliError } from "../error/index.ts";
import { MachineConfiguration, MailConfiguration } from "./config.ts";
import { CloudWatchReporter } from "./metrics.ts";

/** Run a headless Linux space machine from `DESTACK_CONFIG_FILE`. */
async function runServer(environment: Environment<HostCapability>): Promise<void> {
    // log headless mode and load the machine configuration file and secrets
    TelemetryScope.of(import.meta.destack.package, environment.telemetry).log.info(
        "destack.machine.mode",
        { "destack.machine.mode": "headless" },
    );
    const aws = new AwsSession(environment);
    const { configuration, secrets, tls } = await MachineConfiguration.read(environment, aws);

    // configure S3 copy bucket and region keyring when present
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
    let keyring: Awaited<ReturnType<typeof RegionKeyring.open>> | undefined;
    if (bucket !== undefined && configuration.bucket !== "none") {
        const { envelope: envelopeConfiguration } = configuration.bucket;
        const credentials =
            envelopeConfiguration.kind === "aws-kms" ? await aws.resolve() : undefined;
        const envelope = new Envelope(
            envelopeConfiguration,
            Envelope.region(configuration.region),
            credentials,
            environment,
        );
        keyring = await RegionKeyring.open({ bucket, envelope, environment });
    }

    // locate the distribution layer shipped beside the release binary
    const { executable, runtime } = environment.process;
    const resources =
        configuration.distribution ??
        (runtime.isStandalone ? Install.resources(executable) : undefined);
    if (resources === undefined) {
        throw CliError.of(
            "SETTING_INVALID",
            "setting 'distribution' is invalid: must be set outside a standalone release",
        );
    }

    // bundle managed machine identity, enrollment and signing key when configured
    const machine =
        configuration.machine !== "none" && secrets.machineKey !== undefined
            ? {
                  id: configuration.machine.id,
                  key: secrets.machineKey,
                  enrollment: {
                      kind: "managed" as const,
                      accountId: configuration.machine.account,
                      universe: new UniverseOrigin(configuration.universe.origin, {
                          home: configuration.universe.home,
                          space: configuration.universe.space,
                          machine: configuration.universe.machine,
                          site: configuration.universe.site,
                      }).toJSON(),
                      status: "enrolled" as const,
                  },
              }
            : undefined;

    // build the mail connector for spaces hosted on this server
    const mailTransport = MailConfiguration.transport(configuration.mail, aws, environment);
    const mail = mailConnector(configuration.mail.kind === "ses" ? "ses" : "print", mailTransport);

    // start the server until SIGINT or SIGTERM, restricting workload egress to public addresses
    const { metrics } = configuration;
    await Computer.run(
        {
            localObjects: {},
            ...(bucket === undefined ? {} : { bucket }),
            ...(keyring === undefined ? {} : { keyring }),
        },
        environment,
        {
            directory: configuration.directory,
            universe: configuration.universe.origin,
            port: configuration.port,
            ...(configuration.tls === "none" ? {} : { probePort: configuration.tls.probePort }),
            ...(configuration.endpoint === undefined ? {} : { endpoint: configuration.endpoint }),
            resources,
            hostname: configuration.hostname,
            isPublicOnly: true,
            sandboxLimits: configuration.sandbox,
            mail,
            publishers: configuration.publishers,
            entitlements: configuration.entitlements,
            domain: configuration.universe.space,
            ...(machine === undefined ? {} : { machine }),
            ...(tls === undefined ? {} : { tls }),
            ...(metrics === "none"
                ? {}
                : {
                      onReady: (computer) => {
                          const publisher = new CloudWatchReporter({
                              awsRegion: metrics.region,
                              dimensionRegion: configuration.region,
                              dataDirectory: configuration.directory,
                              credentials: aws,
                              environment,
                              oldestArchiveAgeSeconds: () =>
                                  computer.machine.oldestArchiveAgeSeconds(),
                          });
                          publisher.start();

                          return () => {
                              publisher.stop();
                          };
                      },
                  }),
        },
    );
}

/** Headless Linux space machine runner. */
export const MachineServer = {
    run: runServer,
};
