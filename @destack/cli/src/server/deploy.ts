import { join } from "node:path";
import { type Environment, FileSystemError } from "@destack/environment";
import { SystemdService } from "@destack/machine/computer";
import { Install, Release, type StagedRelease, Updater } from "@destack/update";
import { CliError } from "../error/index.ts";
import { MachineConfiguration, UniverseConfiguration } from "./config.ts";

/** Default installation directory for signed Linux releases. */
const DEFAULT_INSTALL_DIRECTORY = "/opt/destack";

/** Environment variable naming the staged release directory during deploy handoff. */
const DEPLOY_HANDOFF_VARIABLE = "DESTACK_DEPLOY_HANDOFF";

/** Group owning `/etc/destack` configuration and CA files so `User=destack` can read them. */
const SERVICE_GROUP = "destack";

/** Mode for `/etc/destack` configuration and CA files: root writes, `destack` group reads. */
const CONFIGURATION_MODE = 0o640;

/** Options for installing a signed release into a system directory. */
interface InstallOptions {
    /** Local archive or directory carrying the downloaded release. */
    readonly source?: string;
}

/** Options for deploying a signed release and configuration to a Linux service. */
interface DeployOptions {
    /** Service role to deploy: `machine` or `universe`. */
    readonly role?: string;
    /** Optional configuration JSON path to validate and install. */
    readonly configuration?: string;
    /** Optional Cloudflare Authenticated Origin Pull CA file path to install. */
    readonly originPullCa?: string;
    /** Optional systemd service override for tests. */
    readonly service?: Pick<
        SystemdService,
        "path" | "install" | "restart" | "isRunning" | "waitReady" | "readUnit" | "restore"
    >;
    /** Optional staged-release handoff runner for tests. */
    readonly handoff?: (stagedDirectory: string, arguments_: readonly string[]) => Promise<void>;
}

/** Write a configuration or CA file atomically with `0640` and `root:destack` group ownership. */
async function writeManagedFile(
    path: string,
    content: string,
    environment: Environment<"files" | "process" | "host">,
): Promise<boolean> {
    // skip writing when the existing file already matches verbatim
    const { files, host, process } = environment;
    const existing = await files.readTextFile(path).catch(FileSystemError.absent);
    if (existing === content) {
        return false;
    }
    const temporary = `${path}.tmp`;
    await files.writeTextFile(temporary, content, { mode: CONFIGURATION_MODE });
    if (host.os === "linux") {
        // set root:destack ownership on Linux so User=destack can read 0640 files written by root
        const chown = process.spawn(["chgrp", SERVICE_GROUP, temporary], {
            stdin: "ignore",
            stdout: "pipe",
            stderr: "pipe",
        });
        const output = await chown.output();
        if (output.code !== 0) {
            await files.remove(temporary, { force: true }).catch(() => {});
            const detail = new TextDecoder().decode(output.stderr).trim();
            throw CliError.of(
                "INSTALLATION_BLOCKED",
                `cannot set group '${SERVICE_GROUP}' on '${path}': ${detail}`,
            );
        }
    }
    await files.rename(temporary, path);

    return true;
}

/** Validate a role's configuration JSON and format it for atomic installation. */
function serializeConfiguration(
    role: "machine" | "universe",
    raw: unknown,
): {
    readonly parsed: MachineConfiguration | UniverseConfiguration;
    readonly text: string;
} {
    // validate against the role's schema and enforce production rules before writing
    let parsed: MachineConfiguration | UniverseConfiguration;
    if (role === "machine") {
        const configuration = MachineConfiguration.parse(raw);
        if (configuration.bucket !== "none" && configuration.bucket.envelope.kind === "local") {
            throw CliError.of(
                "SETTING_INVALID",
                "setting 'bucket.envelope' is invalid: deployed machine must not use a 'local' keyring envelope",
            );
        }
        parsed = configuration;
    } else {
        const configuration = UniverseConfiguration.parse(raw);
        if (configuration.mail.kind === "log") {
            throw CliError.of(
                "SETTING_INVALID",
                "setting 'mail' is invalid: deployed universe must not use 'log' mail delivery",
            );
        }
        parsed = configuration;
    }

    return { parsed, text: `${JSON.stringify(parsed, null, 2)}\n` };
}

/** Installs and deploys signed Linux server releases using one resolved update feed. */
export class ServerUpdater {
    /** Host environment providing file, process, and platform access. */
    readonly #environment: Environment<"files" | "process" | "host">;
    /** Installation root directory, defaulting to `/opt/destack`. */
    readonly #directory: string;
    /** TUF release repository URL. */
    readonly #repository: URL;
    /** Embedded or overridden TUF root metadata JSON. */
    readonly #root: string;
    /** Platform release target identifier. */
    readonly #target: ReturnType<typeof Release.target>;

    /** Resolve the installation directory, release feed, root metadata, and platform target. */
    constructor(environment: Environment<"files" | "process" | "host">, directory?: string) {
        // resolve the directory, feed URL, root metadata, and platform target
        const { variables } = environment.process;
        this.#environment = environment;
        this.#directory =
            directory ?? variables["DESTACK_INSTALL_DIRECTORY"] ?? DEFAULT_INSTALL_DIRECTORY;
        this.#repository = new URL(variables["DESTACK_UPDATE_URL"] ?? Install.feed());
        this.#root = variables["DESTACK_UPDATE_ROOT"] ?? Install.root();
        this.#target = Release.target(environment.host.os, environment.host.architecture);
    }

    /** Open the underlying TUF updater for one install or deploy phase. */
    #open(): Promise<Updater> {
        return Updater.open({
            directory: this.#directory,
            repository: this.#repository,
            root: this.#root,
            target: this.#target,
            environment: this.#environment,
        });
    }

    /** Handle `destack self install --source <dir> [--directory <dir>]` invoked by `install.sh`. */
    async install(options: InstallOptions): Promise<void> {
        // require a release source
        const { source } = options;
        if (source === undefined || source.trim() === "") {
            throw CliError.of("SETTING_INVALID", "setting '--source' is invalid: must be set");
        }

        // verify downloaded files against TUF metadata, stage, and activate
        await using updater = await this.#open();
        const available = await updater.check();
        let installed = await updater.current();
        if (available !== undefined) {
            const downloaded = await available.download({ source });
            const staged = await updater.stage(downloaded);
            installed = await updater.activate(staged);
        } else if (installed === undefined) {
            throw CliError.of(
                "INSTALLATION_BLOCKED",
                "cannot install Destack: no signed release is available for this platform",
            );
        }
        this.#environment.process.stdout.writeSync(`installed ${installed.release.version}\n`);
    }

    /** Deploy a signed release and configuration to a Linux service. */
    async deploy(options: DeployOptions): Promise<void> {
        // validate the service role once
        const environment = this.#environment;
        const { role } = options;
        if (role !== "machine" && role !== "universe") {
            throw CliError.of(
                "SETTING_INVALID",
                "setting 'role' is invalid: must be 'machine' or 'universe'",
            );
        }
        const { variables } = environment.process;
        const configurationPath = variables["DESTACK_CONFIG_FILE"] ?? `/etc/destack/${role}.json`;
        const caPath =
            variables["DESTACK_ORIGIN_PULL_CA_PATH"] ??
            "/etc/destack/cloudflare-origin-pull-ca.pem";
        const rawConfigurationText = await environment.files.readTextFile(
            options.configuration ?? configurationPath,
        );
        const sourceCaPath = options.originPullCa;
        const nextCaText =
            sourceCaPath === undefined
                ? undefined
                : `${(await environment.files.readTextFile(sourceCaPath)).trim()}\n`;

        // check, download, and stage any newer release, then hand off so the new release describes its own service
        const handoffDirectory = variables[DEPLOY_HANDOFF_VARIABLE];
        if (handoffDirectory === undefined) {
            let stagedForHandoff: StagedRelease | undefined;
            {
                await using stagingUpdater = await this.#open();
                const available = await stagingUpdater.check();
                if (available !== undefined) {
                    stagedForHandoff = await stagingUpdater.stage(await available.download());
                }
            }
            if (stagedForHandoff !== undefined) {
                const handoffArguments = [
                    "self",
                    "deploy",
                    role,
                    ...(options.configuration === undefined
                        ? []
                        : ["--config", options.configuration]),
                    ...(options.originPullCa === undefined
                        ? []
                        : ["--origin-pull-ca", options.originPullCa]),
                ];
                if (options.handoff !== undefined) {
                    await options.handoff(stagedForHandoff.directory, handoffArguments);

                    return;
                }
                const executable = join(
                    stagedForHandoff.directory,
                    "bin",
                    Release.executable(Release.system(this.#target)),
                );
                const child = environment.process.spawn([executable, ...handoffArguments], {
                    stdin: "ignore",
                    stdout: "pipe",
                    stderr: "pipe",
                    variables: {
                        ...variables,
                        [DEPLOY_HANDOFF_VARIABLE]: stagedForHandoff.directory,
                    },
                });
                const output = await child.output();
                const stdoutText = new TextDecoder().decode(output.stdout);
                const stderrText = new TextDecoder().decode(output.stderr);
                if (stdoutText.length > 0) {
                    environment.process.stdout.writeSync(stdoutText);
                }
                if (stderrText.length > 0) {
                    environment.process.stderr.writeSync(stderrText);
                }
                if (output.code !== 0) {
                    const detail = stderrText.trim() || `exit ${output.code}`;
                    throw CliError.of(
                        "INSTALLATION_BLOCKED",
                        `cannot deploy release '${stagedForHandoff.release.version}': ${detail}`,
                    );
                }

                return;
            }
        }

        // validate incoming configuration with this release's schema before writing files
        let configuration: MachineConfiguration | UniverseConfiguration;
        let nextConfigurationText: string | undefined;
        const parsedConfiguration: unknown = JSON.parse(rawConfigurationText);
        if (options.configuration !== undefined) {
            const serialized = serializeConfiguration(role, parsedConfiguration);
            configuration = serialized.parsed;
            nextConfigurationText = serialized.text;
        } else {
            configuration =
                role === "machine"
                    ? MachineConfiguration.parse(parsedConfiguration)
                    : UniverseConfiguration.parse(parsedConfiguration);
        }

        // open updater and load the staged release handed off by the previous binary
        await using updater = await this.#open();
        let staged: StagedRelease | undefined;
        if (handoffDirectory !== undefined) {
            await updater.check();
            staged = await updater.staged();
            if (staged?.directory !== handoffDirectory) {
                throw CliError.of(
                    "INSTALLATION_BLOCKED",
                    `cannot deploy staged release '${handoffDirectory}': staged metadata does not match`,
                );
            }
        }

        // capture previous files, then write new configuration, CA, and systemd unit
        const previousConfiguration = await environment.files
            .readTextFile(configurationPath)
            .catch(FileSystemError.absent);
        const previousCa = await environment.files
            .readTextFile(caPath)
            .catch(FileSystemError.absent);
        const readyPort =
            configuration.tls === "none" ? configuration.port : configuration.tls.probePort;
        const readyUrl = variables["DESTACK_READY_URL"] ?? `http://127.0.0.1:${readyPort}/readyz`;
        const service =
            options?.service ??
            new SystemdService(`destack-${role}`, configuration.directory, environment, {
                process: role,
                environment: { DESTACK_CONFIG_FILE: configurationPath },
            });
        const previousUnit = await service.readUnit();
        let hasConfigurationChanged = false;
        let hasCaChanged = false;
        let hasUnitChanged = false;
        const restoreFiles = async () => {
            if (hasConfigurationChanged) {
                if (previousConfiguration === undefined) {
                    await environment.files.remove(configurationPath, { force: true });
                } else {
                    await writeManagedFile(configurationPath, previousConfiguration, environment);
                }
            }
            if (hasCaChanged) {
                if (previousCa === undefined) {
                    await environment.files.remove(caPath, { force: true });
                } else {
                    await writeManagedFile(caPath, previousCa, environment);
                }
            }
            if (hasUnitChanged) {
                await service.restore(previousUnit);
            }
        };
        try {
            if (nextConfigurationText !== undefined) {
                hasConfigurationChanged = await writeManagedFile(
                    configurationPath,
                    nextConfigurationText,
                    environment,
                );
            }
            if (nextCaText !== undefined) {
                hasCaChanged = await writeManagedFile(caPath, nextCaText, environment);
            }
            await service.install(
                join(this.#directory, "current/bin/destack"),
                `${service.path}.tmp`,
            );
            hasUnitChanged = previousUnit !== (await service.readUnit());
        } catch (writeError) {
            await restoreFiles();
            throw writeError;
        }

        // deploy staged release via Updater.deploy, or restart if files changed or service is stopped
        const waitReady = () => service.waitReady(readyUrl);
        if (staged !== undefined) {
            const deployed = await updater.deploy(staged, {
                restart: () => service.restart(),
                waitReady,
                restore: restoreFiles,
            });
            environment.process.stdout.writeSync(`deployed ${deployed.release.release.version}\n`);

            return;
        }
        const isRunning = await service.isRunning();
        const current = await updater.current();
        if (hasConfigurationChanged || hasCaChanged || hasUnitChanged || !isRunning) {
            try {
                await service.restart();
                await waitReady();
            } catch (restartError) {
                await restoreFiles();
                if (isRunning) {
                    await service.restart();
                    await waitReady();
                }
                const detail =
                    restartError instanceof Error ? restartError.message : String(restartError);
                throw CliError.of(
                    "INSTALLATION_BLOCKED",
                    `cannot deploy: failed readiness (${detail}) and restored previous files`,
                    { cause: restartError },
                );
            }
            environment.process.stdout.writeSync(
                `deployed ${current?.release.version ?? "none"}\n`,
            );

            return;
        }
        environment.process.stdout.writeSync(`current ${current?.release.version ?? "none"}\n`);
    }
}
