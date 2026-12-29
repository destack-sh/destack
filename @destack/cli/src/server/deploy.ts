import { join } from "node:path";
import { type Environment, FileSystemError } from "@destack/environment";
import { SystemdService } from "@destack/machine/computer";
import { Install, Release, Updater } from "@destack/update";
import { CliError } from "../error/index.ts";
import { MachineConfiguration, UniverseConfiguration } from "./config.ts";

/** Default installation directory for signed Linux releases. */
export const DEFAULT_INSTALL_DIRECTORY = "/opt/destack";

/** Group owning `/etc/destack` configuration and CA files so `User=destack` can read them. */
const SERVICE_GROUP = "destack";

/** Mode for `/etc/destack` configuration and CA files: root writes, `destack` group reads. */
const CONFIGURATION_MODE = 0o640;

/** Parse `--flag value` pairs from a command argument list. */
function parseFlags(
    arguments_: readonly string[],
    allowed: readonly string[],
    usage: string,
): Record<string, string> {
    const flags: Record<string, string> = {};
    for (let index = 0; index < arguments_.length; index += 1) {
        const flag = arguments_[index];
        const value = arguments_[index + 1];
        if (flag === undefined || !allowed.includes(flag) || value === undefined) {
            throw CliError.of(
                "SETTING_INVALID",
                `setting '${flag ?? ""}' is invalid: usage is '${usage}'`,
            );
        }
        flags[flag] = value;
        index += 1;
    }

    return flags;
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

/** Handle `destack self install --source <dir> [--directory <dir>]` invoked by `install.sh`. */
export async function runInstall(
    environment: Environment<"files" | "process" | "host">,
    arguments_: readonly string[],
): Promise<void> {
    // parse required --source and optional --directory flags
    const flags = parseFlags(
        arguments_,
        ["--source", "--directory"],
        "destack self install --source <dir> [--directory <dir>]",
    );
    const source = flags["--source"];
    if (source === undefined || source.trim() === "") {
        throw CliError.of("SETTING_INVALID", "setting '--source' is invalid: must be set");
    }
    const { variables } = environment.process;
    const directory =
        flags["--directory"] ?? variables["DESTACK_INSTALL_DIRECTORY"] ?? DEFAULT_INSTALL_DIRECTORY;
    const repository = new URL(variables["DESTACK_UPDATE_URL"] ?? Install.feed());
    const root = variables["DESTACK_UPDATE_ROOT"] ?? Install.root();
    const target = Release.target(environment.host.os, environment.host.architecture);

    // verify downloaded files against TUF metadata, stage, and activate
    await using updater = await Updater.open({
        directory,
        repository,
        root,
        target,
        environment,
    });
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
    environment.process.stdout.writeSync(`installed ${installed.release.version}\n`);
}

/** Handle `destack self deploy <machine|universe> [--config <path>] [--origin-pull-ca <path>]`. */
export async function runDeploy(
    environment: Environment<"files" | "process" | "host">,
    arguments_: readonly string[],
    options?: {
        readonly service?: Pick<
            SystemdService,
            "path" | "install" | "restart" | "isRunning" | "waitReady" | "readUnit" | "restore"
        >;
        readonly readyTimeoutMilliseconds?: number;
    },
): Promise<void> {
    // parse role and optional --config / --origin-pull-ca file paths
    const [role, ...rest] = arguments_;
    if (role !== "machine" && role !== "universe") {
        throw CliError.of(
            "SETTING_INVALID",
            "setting 'role' is invalid: must be 'machine' or 'universe'",
        );
    }
    const flags = parseFlags(
        rest,
        ["--config", "--origin-pull-ca"],
        "destack self deploy <machine|universe> [--config <path>] [--origin-pull-ca <path>]",
    );
    const { variables } = environment.process;
    const configurationPath = variables["DESTACK_CONFIG_FILE"] ?? `/etc/destack/${role}.json`;
    const caPath =
        variables["DESTACK_ORIGIN_PULL_CA_PATH"] ?? "/etc/destack/cloudflare-origin-pull-ca.pem";

    // validate incoming configuration and CA in memory before modifying any file on disk
    let configuration: MachineConfiguration | UniverseConfiguration;
    let nextConfigurationText: string | undefined;
    const sourceConfigurationPath = flags["--config"];
    if (sourceConfigurationPath !== undefined) {
        const raw: unknown = JSON.parse(
            await environment.files.readTextFile(sourceConfigurationPath),
        );
        const serialized = serializeConfiguration(role, raw);
        configuration = serialized.parsed;
        nextConfigurationText = serialized.text;
    } else {
        const raw: unknown = JSON.parse(await environment.files.readTextFile(configurationPath));
        configuration =
            role === "machine" ? MachineConfiguration.parse(raw) : UniverseConfiguration.parse(raw);
    }
    const sourceCaPath = flags["--origin-pull-ca"];
    const nextCaText =
        sourceCaPath === undefined
            ? undefined
            : `${(await environment.files.readTextFile(sourceCaPath)).trim()}\n`;

    // check, download, and stage any newer release before writing config, CA, or unit files
    const directory = variables["DESTACK_INSTALL_DIRECTORY"] ?? DEFAULT_INSTALL_DIRECTORY;
    const repository = new URL(variables["DESTACK_UPDATE_URL"] ?? Install.feed());
    const root = variables["DESTACK_UPDATE_ROOT"] ?? Install.root();
    const target = Release.target(environment.host.os, environment.host.architecture);
    await using updater = await Updater.open({
        directory,
        repository,
        root,
        target,
        environment,
    });
    const available = await updater.check();
    const staged =
        available === undefined ? undefined : await updater.stage(await available.download());

    // capture previous files, then write new configuration, CA, and systemd unit
    const previousConfiguration = await environment.files
        .readTextFile(configurationPath)
        .catch(FileSystemError.absent);
    const previousCa = await environment.files.readTextFile(caPath).catch(FileSystemError.absent);
    const readyPort =
        configuration.tls === "none" ? configuration.port : configuration.tls.probePort;
    const readyUrl = variables["DESTACK_READY_URL"] ?? `http://127.0.0.1:${readyPort}/readyz`;
    const service =
        options?.service ??
        new SystemdService(`destack-${role}`, configuration.directory, environment, {
            scope: "system",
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
        await service.install(join(directory, "current/bin/destack"), `${service.path}.tmp`);
        hasUnitChanged = previousUnit !== (await service.readUnit());
    } catch (writeError) {
        await restoreFiles();
        throw writeError;
    }

    // deploy staged release via Updater.deploy, or restart if files changed or service is stopped
    const waitReady = () => service.waitReady(readyUrl, options?.readyTimeoutMilliseconds);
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
        environment.process.stdout.writeSync(`deployed ${current?.release.version ?? "none"}\n`);

        return;
    }
    environment.process.stdout.writeSync(`current ${current?.release.version ?? "none"}\n`);
}
