import { join } from "node:path";
import { afterAll, beforeAll, expect, onTestFinished, test } from "@destack/test";
import { testHost } from "@destack/test/host";
import { COMMIT, createRootKey, TestUpdate } from "@destack/update/test";
import { ReleaseRepository, type SigningKey } from "@destack/update/publish";
import { Release, Updater } from "@destack/update";
import {
    DEFAULT_SANDBOX_LIMITS,
    MachineConfiguration,
    type UniverseConfiguration,
} from "./config.ts";
import { ServerUpdater } from "./deploy.ts";
import { selfCommand } from "../device/self.ts";
import { CommandContext } from "../command/context.ts";

/** Offline signers shared across deploy tests. */
let rootKeys: SigningKey[];
/** Compiled release executable used by signed repository fixtures. */
let fixture: string;

beforeAll(async () => {
    rootKeys = await Promise.all(Array.from({ length: 3 }, () => createRootKey(testHost().crypto)));
    fixture = await TestUpdate.compile();
});

afterAll(async () => {
    await testHost().files.remove(fixture, { recursive: true });
});

/** Valid machine configuration fixture with a local keyring envelope. */
const LOCAL_ENVELOPE_MACHINE: MachineConfiguration = {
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
    mail: { kind: "ses", region: "eu-central-2", from: "Destack <notices@destack.app>" },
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

/** Valid universe configuration fixture with stderr log mail delivery. */
const LOG_MAIL_UNIVERSE: UniverseConfiguration = {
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

/** Publish one signed release version into a test update feed. */
async function publishRelease(
    feed: TestUpdate,
    version: string,
    sequence: number,
    formats: { readonly database: { readonly current: number; readonly oldest: number } },
): Promise<void> {
    const { environment, source, target } = feed;
    const command = Release.executable(Release.system(target));
    await environment.files.writeTextFile(
        join(source, "bin", command),
        `#!/bin/sh\nprintf '%s\\n' '${JSON.stringify({ version })}'\n`,
        { mode: 0o755 },
    );
    await environment.files.writeTextFile(join(source, "Destack/desktop"), version);
    await ReleaseRepository.create(
        feed.path,
        sequence,
        feed.root,
        feed.keys,
        [{ kind: "release", target, version, commit: COMMIT, directory: source, formats }],
        environment,
    );
}

/** Stage and deploy the latest release via `Updater.deploy`. */
async function deployLatest(
    feed: TestUpdate,
    configuration: {
        readonly isReady: () => boolean;
        readonly onRestart?: () => void;
        readonly onStderr?: (text: string) => void;
    },
) {
    const environment = {
        ...feed.environment,
        ...(configuration.onStderr === undefined
            ? {}
            : {
                  process: {
                      ...feed.environment.process,
                      stderr: {
                          ...feed.environment.process.stderr,
                          writeSync: (chunk: string | Uint8Array) => {
                              configuration.onStderr?.(
                                  typeof chunk === "string"
                                      ? chunk
                                      : new TextDecoder().decode(chunk),
                              );
                          },
                      },
                  },
              }),
    };
    await using updater = await Updater.open({ ...feed.options, environment });
    const update = await updater.check();
    if (update === undefined) {
        return { status: "current" as const, release: await updater.current(), warnings: [] };
    }
    const downloaded = await update.download();
    const staged = await updater.stage(downloaded);
    const deployed = await updater.deploy(staged, {
        restart: async () => {
            configuration.onRestart?.();
        },
        waitReady: async () => {
            if (!configuration.isReady()) {
                throw new Error("server at 'http://127.0.0.1/readyz' did not become ready");
            }
        },
    });

    return { status: "deployed" as const, ...deployed };
}

test("roll back an unready release via Updater.deploy", async () => {
    // open a signed release feed at 2026.9.1 and deploy it cleanly
    await using feed = await TestUpdate.open(fixture, rootKeys, "2026.9.1", TestUpdate.world());
    let restarts = 0;

    // first deploy activates 2026.9.1; second sees no newer release and does not restart
    const first = await deployLatest(feed, {
        isReady: () => true,
        onRestart: () => {
            restarts += 1;
        },
    });
    const second = await deployLatest(feed, {
        isReady: () => true,
        onRestart: () => {
            restarts += 1;
        },
    });

    // publish 2026.9.2 and fail readiness until rollback restarts 2026.9.1
    await publishRelease(feed, "2026.9.2", 2, { database: { current: 3, oldest: 3 } });
    const rollbackError = await errorOf(
        deployLatest(feed, {
            isReady: () => restarts >= 3,
            onRestart: () => {
                restarts += 1;
            },
        }),
    );
    await using updater = await Updater.open(feed.options);
    const active = (await updater.current())?.release.version;

    expect({
        first: [first.status, first.release?.release.version],
        second: [second.status, second.release?.release.version],
        restarts,
        rollbackError,
        active,
    }).toEqual({
        first: ["deployed", "2026.9.1"],
        second: ["current", "2026.9.1"],
        restarts: 3,
        rollbackError:
            "cannot deploy release '2026.9.2': failed readiness and rolled back to '2026.9.1'",
        active: "2026.9.1",
    });
});

test("refuse rollback after a raised format", async () => {
    // deploy 2026.9.1 with database format 3
    await using feed = await TestUpdate.open(fixture, rootKeys, "2026.9.1", TestUpdate.world());
    await publishRelease(feed, "2026.9.1", 2, { database: { current: 3, oldest: 3 } });
    await deployLatest(feed, { isReady: () => true });

    // publish 2026.9.2 raising database format to 4, and fail readiness
    await publishRelease(feed, "2026.9.2", 3, { database: { current: 4, oldest: 3 } });
    const notices: string[] = [];
    const refusalMessage = await errorOf(
        deployLatest(feed, {
            isReady: () => false,
            onStderr: (text) => notices.push(text),
        }),
    );
    await using updater = await Updater.open(feed.options);
    const active = (await updater.current())?.release.version;

    expect({ notices, refusalMessage, active }).toEqual({
        notices: ["release 2026.9.2 raises 'database' from 3 to 4: there is no way back\n"],
        refusalMessage:
            "cannot deploy release '2026.9.2': failed (server at 'http://127.0.0.1/readyz' did not become ready) and stays because it raised 'database (3 -> 4)'",
        active: "2026.9.2",
    });
});

test("refuse local envelope, log mail, and tls without probePort", async () => {
    const host = testHost();
    await using feed = await TestUpdate.open(fixture, rootKeys, "2026.9.1", TestUpdate.world());
    {
        await using installedUpdater = await Updater.open(feed.options);
        const available = await installedUpdater.check();
        if (available === undefined) {
            throw new Error("expected initial release");
        }
        await installedUpdater.activate(await installedUpdater.stage(await available.download()));
    }

    const temporary = await host.files.makeTemporaryDirectory("destack-refuse-config-");
    onTestFinished(() => host.files.remove(temporary, { recursive: true, force: true }));
    const sourceMachinePath = join(temporary, "source-machine.json");
    const sourceUniversePath = join(temporary, "source-universe.json");
    const targetMachinePath = join(temporary, "server.json");
    const targetUniversePath = join(temporary, "universe.json");
    await host.files.writeTextFile(sourceMachinePath, JSON.stringify(LOCAL_ENVELOPE_MACHINE));
    await host.files.writeTextFile(sourceUniversePath, JSON.stringify(LOG_MAIL_UNIVERSE));

    const feedVariables = {
        DESTACK_INSTALL_DIRECTORY: feed.options.directory,
        DESTACK_UPDATE_URL: feed.options.repository.href,
        DESTACK_UPDATE_ROOT: feed.options.root,
    };
    const localEnvelopeError = await errorOf(
        new ServerUpdater({
            ...host,
            ...feed.environment,
            process: {
                ...feed.environment.process,
                variables: { ...feedVariables, DESTACK_CONFIG_FILE: targetMachinePath },
            },
        }).deploy({ role: "machine", configuration: sourceMachinePath }),
    );
    const logMailError = await errorOf(
        new ServerUpdater({
            ...host,
            ...feed.environment,
            process: {
                ...feed.environment.process,
                variables: { ...feedVariables, DESTACK_CONFIG_FILE: targetUniversePath },
            },
        }).deploy({ role: "universe", configuration: sourceUniversePath }),
    );
    const tlsWithoutProbe = MachineConfiguration.safeParse({
        ...LOCAL_ENVELOPE_MACHINE,
        tls: { certificate: "/etc/destack/cert.pem", authority: "/etc/destack/ca.pem" },
    });

    expect({
        localEnvelopeError,
        logMailError,
        universeFileExists: await host.files.exists(targetUniversePath),
        tlsWithoutProbeSuccess: tlsWithoutProbe.success,
    }).toEqual({
        localEnvelopeError:
            "setting 'bucket.envelope' is invalid: deployed machine must not use a 'local' keyring envelope",
        logMailError:
            "setting 'mail' is invalid: deployed universe must not use 'log' mail delivery",
        universeFileExists: false,
        tlsWithoutProbeSuccess: false,
    });
});

test("start, skip unchanged, restart on config change, and roll back broken config via ServerUpdater", async () => {
    // generate real self-signed TLS cert and client CA for mTLS beside plain loopback probePort
    const host = testHost();
    const temporary = await host.files.makeTemporaryDirectory("destack-deploy-lifecycle-");
    onTestFinished(() => host.files.remove(temporary, { recursive: true, force: true }));
    const openssl = async (...arguments_: string[]) => {
        const child = host.process.spawn(["openssl", ...arguments_], {
            workingDirectory: temporary,
            stdout: "pipe",
            stderr: "pipe",
        });
        const output = await child.output();
        if (output.code !== 0) {
            throw new Error(new TextDecoder().decode(output.stderr));
        }
    };
    await openssl(
        "req",
        "-x509",
        "-newkey",
        "ec",
        "-pkeyopt",
        "ec_paramgen_curve:prime256v1",
        "-keyout",
        "server.key",
        "-out",
        "server.crt",
        "-days",
        "1",
        "-nodes",
        "-subj",
        "/CN=127.0.0.1",
    );
    await openssl(
        "req",
        "-x509",
        "-newkey",
        "ec",
        "-pkeyopt",
        "ec_paramgen_curve:prime256v1",
        "-keyout",
        "ca.key",
        "-out",
        "ca.crt",
        "-days",
        "1",
        "-nodes",
        "-subj",
        "/CN=origin-pull-ca",
    );
    const certPath = join(temporary, "server.crt");
    const caPath = join(temporary, "ca.crt");
    const [cert, key, ca] = await Promise.all([
        host.files.readTextFile(certPath),
        host.files.readTextFile(join(temporary, "server.key")),
        host.files.readTextFile(caPath),
    ]);
    const tlsListener = host.server.http({
        hostname: "127.0.0.1",
        port: 0,
        tls: { cert, key, ca },
        fetch: () => new Response("ok"),
    });
    onTestFinished(() => tlsListener.stop(true));
    let isReady = true;
    const probeListener = host.server.http({
        hostname: "127.0.0.1",
        port: 0,
        fetch: (request) =>
            new URL(request.url).pathname === "/readyz"
                ? new Response(isReady ? "ok" : "starting", { status: isReady ? 200 : 503 })
                : new Response(null, { status: 404 }),
    });
    onTestFinished(() => probeListener.stop(true));
    const mainPort = Number(tlsListener.url.port);
    const probePort = Number(probeListener.url.port);

    // install v1 into an empty directory via ServerUpdater.install (as install.sh does)
    await using feed = await TestUpdate.open(fixture, rootKeys, "2026.9.1", TestUpdate.world());
    const installedConfigurationPath = join(temporary, "etc-server.json");
    const installedCaPath = join(temporary, "etc-ca.pem");
    const unitPath = join(temporary, "destack-server.service");
    const deployEnvironment = {
        ...feed.environment,
        files: host.files,
        network: {
            ...feed.environment.network,
            fetch: (request: Request) =>
                request.url.startsWith(`http://127.0.0.1:${probePort}/`)
                    ? host.network.fetch(request)
                    : feed.environment.network.fetch(request),
        },
        process: {
            ...feed.environment.process,
            spawn: (
                command: readonly string[],
                options?: Parameters<typeof host.process.spawn>[1],
            ) =>
                command[0] === "chgrp"
                    ? host.process.spawn(["true"], options)
                    : feed.environment.process.spawn(command, options),
            stdout: { ...host.process.stdout, writeSync: () => {} },
            stderr: { ...host.process.stderr, writeSync: () => {} },
            variables: {
                DESTACK_INSTALL_DIRECTORY: feed.options.directory,
                DESTACK_UPDATE_URL: feed.options.repository.href,
                DESTACK_UPDATE_ROOT: feed.options.root,
                DESTACK_CONFIG_FILE: installedConfigurationPath,
                DESTACK_ORIGIN_PULL_CA_PATH: installedCaPath,
            },
        },
    };
    const installFeedEnvironment = {
        ...feed.environment,
        process: {
            ...feed.environment.process,
            stdout: { ...host.process.stdout, writeSync: () => {} },
            stderr: { ...host.process.stderr, writeSync: () => {} },
            variables: {
                DESTACK_INSTALL_DIRECTORY: feed.options.directory,
                DESTACK_UPDATE_URL: feed.options.repository.href,
                DESTACK_UPDATE_ROOT: feed.options.root,
            },
        },
    };
    await new ServerUpdater(installFeedEnvironment).install({ source: feed.source });

    // build a simulated systemd service tracking restarts and running state
    let isRunning = false;
    let restarts = 0;
    const fakeService = {
        path: unitPath,
        install: async (executable: string) => {
            await host.files.writeTextFile(unitPath, `ExecStart=${executable}\n`);
        },
        readUnit: async () => await host.files.readTextFile(unitPath).catch(() => undefined),
        restore: async (previousUnit: string | undefined) => {
            if (previousUnit === undefined) {
                await host.files.remove(unitPath, { force: true });
            } else {
                await host.files.writeTextFile(unitPath, previousUnit);
            }
        },
        isRunning: async () => isRunning,
        restart: async () => {
            restarts += 1;
            isRunning = true;
            // simulate readiness failing when configuration sets region to "broken"
            const activeConfiguration = MachineConfiguration.parse(
                JSON.parse(await host.files.readTextFile(installedConfigurationPath)),
            );
            isReady = activeConfiguration.region !== "broken";
        },
        waitReady: async (readyUrl: string) => {
            const response = await host.network.fetch(new Request(readyUrl));
            if (response.status !== 200) {
                throw new Error(`server at '${readyUrl}' returned ${response.status}`);
            }
        },
    };

    // 1. first deploy after install.sh: release is already active, service stopped -> MUST start
    const configurationV1: MachineConfiguration = {
        ...LOCAL_ENVELOPE_MACHINE,
        port: mainPort,
        tls: { certificate: certPath, authority: caPath, probePort },
        bucket: "none",
    };
    const sourceV1Path = join(temporary, "v1.json");
    await host.files.writeTextFile(sourceV1Path, JSON.stringify(configurationV1));
    await new ServerUpdater(deployEnvironment).deploy({
        role: "machine",
        configuration: sourceV1Path,
        originPullCa: caPath,
        service: fakeService,
    });
    const restartsAfterFirst = restarts;

    // 2. unchanged deploy while running -> MUST NOT restart
    await new ServerUpdater(deployEnvironment).deploy({
        role: "machine",
        configuration: sourceV1Path,
        originPullCa: caPath,
        service: fakeService,
    });
    const restartsAfterUnchanged = restarts;

    // 3. only configuration changed -> MUST restart
    const configurationV2: MachineConfiguration = { ...configurationV1, region: "us" };
    const sourceV2Path = join(temporary, "v2.json");
    await host.files.writeTextFile(sourceV2Path, JSON.stringify(configurationV2));
    await new ServerUpdater(deployEnvironment).deploy({
        role: "machine",
        configuration: sourceV2Path,
        service: fakeService,
    });
    const restartsAfterConfigurationChange = restarts;

    // 4. broken configuration -> MUST roll back configuration to v2 and restart cleanly
    const brokenConfiguration: MachineConfiguration = { ...configurationV2, region: "broken" };
    const brokenPath = join(temporary, "broken.json");
    await host.files.writeTextFile(brokenPath, JSON.stringify(brokenConfiguration));
    const brokenError = await errorOf(
        new ServerUpdater(deployEnvironment).deploy({
            role: "machine",
            configuration: brokenPath,
            service: fakeService,
        }),
    );
    const restoredRegion = MachineConfiguration.parse(
        JSON.parse(await host.files.readTextFile(installedConfigurationPath)),
    ).region;

    // 5. failed download with new configuration -> MUST leave files and unit untouched, then deploy via staged handoff
    await publishRelease(feed, "2026.9.2", 2, { database: { current: 3, oldest: 3 } });
    const configurationBeforeDownloadFailure = await host.files.readTextFile(
        installedConfigurationPath,
    );
    const caBeforeDownloadFailure = await host.files.readTextFile(installedCaPath);
    const unitBeforeDownloadFailure = await host.files.readTextFile(unitPath);
    const restartsBeforeDownloadFailure = restarts;
    const configurationV3: MachineConfiguration = {
        ...configurationV2,
        publishers: ["destack", "next"],
    };
    const sourceV3Path = join(temporary, "v3.json");
    const caV3Path = join(temporary, "ca-v3.crt");
    await host.files.writeTextFile(sourceV3Path, JSON.stringify(configurationV3));
    await host.files.writeTextFile(caV3Path, `${ca}\n# updated\n`);
    const failingDownloadEnvironment = {
        ...deployEnvironment,
        network: {
            ...deployEnvironment.network,
            fetch: (request: Request) =>
                !request.url.endsWith(".json") &&
                !request.url.startsWith(`http://127.0.0.1:${probePort}/`)
                    ? Promise.resolve(new Response("upstream error", { status: 503 }))
                    : deployEnvironment.network.fetch(request),
        },
    };
    const downloadError = await errorOf(
        new ServerUpdater(failingDownloadEnvironment).deploy({
            role: "machine",
            configuration: sourceV3Path,
            originPullCa: caV3Path,
            service: fakeService,
        }),
    );
    const isConfigurationUnchanged =
        (await host.files.readTextFile(installedConfigurationPath)) ===
        configurationBeforeDownloadFailure;
    const isCaUnchanged =
        (await host.files.readTextFile(installedCaPath)) === caBeforeDownloadFailure;
    const isUnitUnchanged = (await host.files.readTextFile(unitPath)) === unitBeforeDownloadFailure;
    const restartsAfterDownloadFailure = restarts;
    const newUnitText = "[Unit]\nDescription=Destack machine v2\n";
    const newReleaseService = {
        ...fakeService,
        install: async () => {
            await host.files.writeTextFile(unitPath, newUnitText);
        },
    };
    await new ServerUpdater(deployEnvironment).deploy({
        role: "machine",
        configuration: sourceV3Path,
        originPullCa: caV3Path,
        service: fakeService,
        handoff: async (stagedDirectory) => {
            await new ServerUpdater({
                ...deployEnvironment,
                process: {
                    ...deployEnvironment.process,
                    variables: {
                        ...deployEnvironment.process.variables,
                        DESTACK_DEPLOY_HANDOFF: stagedDirectory,
                    },
                },
            }).deploy({
                role: "machine",
                configuration: sourceV3Path,
                originPullCa: caV3Path,
                service: newReleaseService,
            });
        },
    });
    const deployedPublishers = MachineConfiguration.parse(
        JSON.parse(await host.files.readTextFile(installedConfigurationPath)),
    ).publishers;
    const isCaUpdated = (await host.files.readTextFile(installedCaPath)) === `${ca}\n# updated\n`;
    const unitAfterHandoff = await host.files.readTextFile(unitPath);
    const restartsAfterRetry = restarts;

    // 6. staged release with a different unit fails readiness -> MUST restore the previous unit on disk
    await publishRelease(feed, "2026.9.3", 3, { database: { current: 3, oldest: 3 } });
    const failingUnitText = "[Unit]\nDescription=Destack machine v3 broken\n";
    let isFirstV3Start = true;
    const failingV3Service = {
        ...fakeService,
        install: async () => {
            await host.files.writeTextFile(unitPath, failingUnitText);
        },
        restart: async () => {
            restarts += 1;
            isReady = !isFirstV3Start;
            isFirstV3Start = false;
        },
    };
    const handoffRollbackError = await errorOf(
        new ServerUpdater(deployEnvironment).deploy({
            role: "machine",
            service: fakeService,
            handoff: async (stagedDirectory) => {
                await new ServerUpdater({
                    ...deployEnvironment,
                    process: {
                        ...deployEnvironment.process,
                        variables: {
                            ...deployEnvironment.process.variables,
                            DESTACK_DEPLOY_HANDOFF: stagedDirectory,
                        },
                    },
                }).deploy({
                    role: "machine",
                    service: failingV3Service,
                });
            },
        }),
    );
    const unitAfterHandoffRollback = await host.files.readTextFile(unitPath);

    expect({
        restartsAfterFirst,
        restartsAfterUnchanged,
        restartsAfterConfigurationChange,
        brokenError,
        restoredRegion,
        serviceReadyAfterRollback: isReady,
        isDownloadFailed: downloadError !== "unexpected-success",
        isConfigurationUnchanged,
        isCaUnchanged,
        isUnitUnchanged,
        restartsDeltaOnDownloadFailure:
            restartsAfterDownloadFailure - restartsBeforeDownloadFailure,
        restartsDeltaOnRetry: restartsAfterRetry - restartsAfterDownloadFailure,
        deployedPublishers,
        isCaUpdated,
        unitAfterHandoff,
        handoffRollbackError,
        unitAfterHandoffRollback,
    }).toEqual({
        restartsAfterFirst: 1,
        restartsAfterUnchanged: 1,
        restartsAfterConfigurationChange: 2,
        brokenError: `cannot deploy: failed readiness (server at 'http://127.0.0.1:${probePort}/readyz' returned 503) and restored previous files`,
        restoredRegion: "us",
        serviceReadyAfterRollback: true,
        isDownloadFailed: true,
        isConfigurationUnchanged: true,
        isCaUnchanged: true,
        isUnitUnchanged: true,
        restartsDeltaOnDownloadFailure: 0,
        restartsDeltaOnRetry: 1,
        deployedPublishers: ["destack", "next"],
        isCaUpdated: true,
        unitAfterHandoff: newUnitText,
        handoffRollbackError:
            "cannot deploy release '2026.9.3': failed readiness and rolled back to '2026.9.2'",
        unitAfterHandoffRollback: newUnitText,
    });
});

test("install into DESTACK_INSTALL_DIRECTORY", async () => {
    // set up a signed feed and invoke self install with only DESTACK_INSTALL_DIRECTORY
    const host = testHost();
    await using feed = await TestUpdate.open(fixture, rootKeys, "2026.9.1", TestUpdate.world());
    const environment = {
        ...host,
        ...feed.environment,
        process: {
            ...feed.environment.process,
            stdout: { ...host.process.stdout, writeSync: () => {} },
            stderr: { ...host.process.stderr, writeSync: () => {} },
            variables: {
                DESTACK_INSTALL_DIRECTORY: feed.options.directory,
                DESTACK_UPDATE_URL: feed.options.repository.href,
                DESTACK_UPDATE_ROOT: feed.options.root,
            },
        },
    };
    const install = selfCommand.commands?.["install"];
    if (install === undefined || install.run === undefined) {
        throw new Error("expected self install subcommand");
    }
    await using context = new CommandContext(
        () => Promise.reject(new Error("install opens no device")),
        () => Promise.reject(new Error("install reads no device home")),
        undefined,
        environment,
    );
    await install.run(
        { arguments: {}, options: { source: feed.source }, rest: [], isJson: false },
        context,
    );

    // verify current symlink points at versions/<release.directory>
    const active = await host.files.readLink(join(feed.options.directory, "current"));
    expect(active).toBe(join("versions", new Release("2026.9.1", feed.target).directory));
});

test("deploy a machine from the command line", async () => {
    // invoke self deploy with a parsed role and verify it reaches configuration loading
    const host = testHost();
    const temporary = await host.files.makeTemporaryDirectory("destack-self-deploy-");
    onTestFinished(() => host.files.remove(temporary, { recursive: true, force: true }));
    const missingConfiguration = join(temporary, "missing.json");
    const environment = {
        ...host,
        process: {
            ...host.process,
            stdout: { ...host.process.stdout, writeSync: () => {} },
            stderr: { ...host.process.stderr, writeSync: () => {} },
            variables: { DESTACK_CONFIG_FILE: missingConfiguration },
        },
    };
    const deploy = selfCommand.commands?.["deploy"];
    if (deploy === undefined || deploy.run === undefined) {
        throw new Error("expected self deploy subcommand");
    }
    await using context = new CommandContext(
        () => Promise.reject(new Error("deploy opens no device")),
        () => Promise.reject(new Error("deploy reads no device home")),
        undefined,
        environment,
    );

    // role is accepted and fails with FILE_NOT_FOUND on the missing configuration file
    const caught = await errorOf(
        deploy.run(
            { arguments: { role: "machine" }, options: {}, rest: [], isJson: false },
            context,
        ),
    );
    expect(caught).toBe(`cannot read ${missingConfiguration}: ENOENT`);
});

test("restore previous config files when updater.deploy throws before activation", async () => {
    // stage a previously installed config and CA, then deploy against a broken update feed
    const host = testHost();
    const temporary = await host.files.makeTemporaryDirectory("destack-deploy-precheck-");
    onTestFinished(() => host.files.remove(temporary, { recursive: true, force: true }));
    await using feed = await TestUpdate.open(fixture, rootKeys, "2026.9.1", TestUpdate.world());
    const installedConfigurationPath = join(temporary, "etc-server.json");
    const installedCaPath = join(temporary, "etc-ca.pem");
    const sourceConfigurationPath = join(temporary, "new-server.json");
    const sourceCaPath = join(temporary, "new-ca.pem");
    const unitPath = join(temporary, "destack-server.service");
    const previousConfiguration = JSON.stringify({
        ...LOCAL_ENVELOPE_MACHINE,
        port: 8443,
        bucket: "none",
    });
    const nextConfiguration = JSON.stringify({
        ...LOCAL_ENVELOPE_MACHINE,
        port: 9443,
        bucket: "none",
    });
    await host.files.writeTextFile(installedConfigurationPath, previousConfiguration);
    await host.files.writeTextFile(installedCaPath, "PREVIOUS-CA");
    await host.files.writeTextFile(sourceConfigurationPath, nextConfiguration);
    await host.files.writeTextFile(sourceCaPath, "NEXT-CA");
    await host.files.writeTextFile(unitPath, "ExecStart=/previous\n");

    const deployEnvironment = {
        ...feed.environment,
        files: host.files,
        network: {
            ...feed.environment.network,
            fetch: () => Promise.reject(new Error("simulated feed outage")),
        },
        process: {
            ...feed.environment.process,
            spawn: (
                command: readonly string[],
                options?: Parameters<typeof host.process.spawn>[1],
            ) =>
                command[0] === "chgrp"
                    ? host.process.spawn(["true"], options)
                    : feed.environment.process.spawn(command, options),
            stdout: { ...host.process.stdout, writeSync: () => {} },
            stderr: { ...host.process.stderr, writeSync: () => {} },
            variables: {
                DESTACK_INSTALL_DIRECTORY: feed.options.directory,
                DESTACK_UPDATE_URL: feed.options.repository.href,
                DESTACK_UPDATE_ROOT: feed.options.root,
                DESTACK_CONFIG_FILE: installedConfigurationPath,
                DESTACK_ORIGIN_PULL_CA_PATH: installedCaPath,
            },
        },
    };
    const fakeService = {
        path: unitPath,
        install: async (executable: string) => {
            await host.files.writeTextFile(unitPath, `ExecStart=${executable}\n`);
        },
        readUnit: async () => await host.files.readTextFile(unitPath).catch(() => undefined),
        restore: async (previousUnit: string | undefined) => {
            if (previousUnit !== undefined) {
                await host.files.writeTextFile(unitPath, previousUnit);
            }
        },
        isRunning: async () => true,
        restart: async () => {},
        waitReady: async () => {},
    };

    // ServerUpdater.deploy fails during feed fetch and restores config, CA, and unit to their previous content
    await expect(
        new ServerUpdater(deployEnvironment).deploy({
            role: "machine",
            configuration: sourceConfigurationPath,
            originPullCa: sourceCaPath,
            service: fakeService,
        }),
    ).rejects.toThrow("simulated feed outage");

    expect({
        configuration: await host.files.readTextFile(installedConfigurationPath),
        ca: await host.files.readTextFile(installedCaPath),
        unit: await host.files.readTextFile(unitPath),
    }).toEqual({
        configuration: previousConfiguration,
        ca: "PREVIOUS-CA",
        unit: "ExecStart=/previous\n",
    });
});
