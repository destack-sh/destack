import { Release, type ReleaseProcess } from "@destack/update/release";
import { FileSystemError } from "@destack/environment";
import { Health } from "@destack/object/server";
import { dirname, join } from "node:path";
import type { AutostartRegistration } from "./autostart.ts";
import { Command, type CommandHost, SERVICE_MILLISECONDS } from "../process/command.ts";
import { MachineError } from "../../error/index.ts";

/** The permissions of a user unit file: the person's alone. */
const REGISTRATION_MODE = 0o600;

/** The permissions of a system unit file: root writes, systemd reads. */
const SYSTEM_UNIT_MODE = 0o644;

/** The sysctl drop-in allowing the unprivileged service user to bind HTTPS port 443. */
const SYSTEM_PORT_SYSCTL_PATH = "/etc/sysctl.d/99-destack-port.conf";

/** The sysctl rule allowing port 443 binding without ambient capabilities. */
const SYSTEM_PORT_SYSCTL_CONTENT = "net.ipv4.ip_unprivileged_port_start=443\n";

/** The file descriptor limit for a headless server hosting many SQLite spaces (3 FDs/WAL DB). */
const SYSTEM_NOFILE_LIMIT = 65_536;

/** Seconds systemd waits on SIGTERM: 10 s drain plus parallel space close and checkpoint. */
const SYSTEM_STOP_SECONDS = 30;

/** Maximum wait while a restarted service starts before deploy rolls back. */
const READY_TIMEOUT_MILLISECONDS = 600_000;

/** Options shaping a system-level systemd unit for a headless Destack server or universe. */
export interface SystemdServiceOptions {
    /** System scope: unit in /etc/systemd/system managed via `systemctl`. */
    readonly scope: "system";
    /** The process role started by the release executable (`machine` or `universe`). */
    readonly process: Extract<ReleaseProcess, "machine" | "universe">;
    /** Extra environment variables written to the unit. */
    readonly environment?: Readonly<Record<string, string>>;
}

/** A systemd service running a Destack process in the foreground (user or system scope). */
export class SystemdService implements AutostartRegistration {
    /** The unit name without its suffix. */
    readonly name: string;
    /** The machine state directory. */
    readonly directory: string;
    /** The unit file in the user or system systemd configuration directory. */
    readonly path: string;
    /** Whether systemd supervises the running process: it does. */
    readonly isSupervised = true;
    /** Whether this service runs under `systemctl --user` or system `systemctl`. */
    readonly scope: "user" | "system";
    /** The host systemd runs on. */
    readonly #environment: CommandHost;
    /** System-unit configuration when `scope === "system"`. */
    readonly #system: SystemdServiceOptions | undefined;

    /** Locate the service of a unit name and state directory on a host. */
    constructor(
        name: string,
        directory: string,
        environment: CommandHost,
        system?: SystemdServiceOptions,
    ) {
        // set the unit, directory, scope and unit file path
        this.name = name;
        this.directory = directory;
        this.scope = system?.scope ?? "user";
        this.#environment = environment;
        this.#system = system;
        if (this.scope === "system") {
            this.path = join("/etc/systemd/system", `${name}.service`);
        } else {
            const configuration =
                environment.process.variables["XDG_CONFIG_HOME"] ??
                join(environment.host.home, ".config");
            this.path = join(configuration, "systemd/user", `${name}.service`);
        }
    }

    /** Prefix arguments for `systemctl` based on unit scope. */
    #systemctl(arguments_: readonly string[]): string[] {
        return this.scope === "user"
            ? ["systemctl", "--user", ...arguments_]
            : ["systemctl", ...arguments_];
    }

    /** Publish the complete unit atomically through a temporary file, and enable it. */
    async install(executable: string, temporary: string): Promise<void> {
        // allow binding port 443 without ambient capabilities on system services
        const { files } = this.#environment;
        if (this.scope === "system") {
            const sysctlTemporary = `${SYSTEM_PORT_SYSCTL_PATH}.tmp`;
            await files.mkdir(dirname(SYSTEM_PORT_SYSCTL_PATH), { recursive: true });
            await files.writeTextFile(sysctlTemporary, SYSTEM_PORT_SYSCTL_CONTENT, {
                mode: SYSTEM_UNIT_MODE,
            });
            await files.rename(sysctlTemporary, SYSTEM_PORT_SYSCTL_PATH);
            await Command.run(this.#environment, ["sysctl", "-p", SYSTEM_PORT_SYSCTL_PATH], {
                timeout: SERVICE_MILLISECONDS,
            });
        }

        // publish, load and enable the unit
        const mode = this.scope === "system" ? SYSTEM_UNIT_MODE : REGISTRATION_MODE;
        await files.writeTextFile(temporary, this.describe(executable), {
            createNew: true,
            mode,
        });
        await files.rename(temporary, this.path);
        await Command.run(this.#environment, this.#systemctl(["daemon-reload"]), {
            timeout: SERVICE_MILLISECONDS,
        });
        await Command.run(this.#environment, this.#systemctl(["enable", `${this.name}.service`]), {
            timeout: SERVICE_MILLISECONDS,
        });
    }

    /** Report whether this unit is currently active in systemd. */
    async isRunning(): Promise<boolean> {
        // query systemd unit active state without printing
        const child = this.#environment.process.spawn(
            this.#systemctl(["is-active", "--quiet", `${this.name}.service`]),
            { stdin: "ignore", stdout: "ignore", stderr: "ignore" },
        );

        return (await child.exited) === 0;
    }

    /** Read how many times systemd automatically restarted this service. */
    async #restarts(): Promise<number> {
        // query systemd's restart counter for this unit
        const { output } = await Command.run(
            this.#environment,
            this.#systemctl(["show", "-p", "NRestarts", "--value", `${this.name}.service`]),
            { timeout: SERVICE_MILLISECONDS },
        );
        const trimmed = output.trim();
        if (!/^\d+$/u.test(trimmed)) {
            throw MachineError.of(
                "SERVER_BROKEN",
                `invalid restart count for '${this.name}': '${trimmed}'`,
            );
        }

        return Number.parseInt(trimmed, 10);
    }

    /** Poll `readyUrl` until ready, failing at once on down or a systemd restart. */
    async waitReady(readyUrl: string): Promise<void> {
        // poll until up, stopping at once if systemd restarted the service
        const { clock, network } = this.#environment;
        const initialRestarts = await this.#restarts();
        const deadline = clock.now() + READY_TIMEOUT_MILLISECONDS;
        const state = await Health.poll(
            async () => {
                const restarts = await this.#restarts();
                if (restarts > initialRestarts) {
                    throw MachineError.of(
                        "SERVER_BROKEN",
                        `service '${this.name}' restarted during startup: '${restarts}'`,
                    );
                }

                return await network.fetch(new Request(readyUrl));
            },
            clock,
            deadline,
        );
        if (state.status !== "up") {
            throw MachineError.of(
                "SERVER_BROKEN",
                `server at '${readyUrl}' is '${state.status}': '${state.reason}'`,
            );
        }
    }

    /** Read the current unit file contents on disk, absent when not yet installed. */
    async readUnit(): Promise<string | undefined> {
        return await this.#environment.files.readTextFile(this.path).catch(FileSystemError.absent);
    }

    /** Restore a previous unit file (or remove a newly created one) and reload systemd. */
    async restore(previousUnit: string | undefined): Promise<void> {
        // restore or remove the unit file atomically, then reload systemd
        const { files } = this.#environment;
        const mode = this.scope === "system" ? SYSTEM_UNIT_MODE : REGISTRATION_MODE;
        if (previousUnit === undefined) {
            await files.remove(this.path, { force: true });
        } else {
            const temporary = `${this.path}.tmp`;
            await files.writeTextFile(temporary, previousUnit, { mode });
            await files.rename(temporary, this.path);
        }
        await Command.run(this.#environment, this.#systemctl(["daemon-reload"]), {
            timeout: SERVICE_MILLISECONDS,
        });
    }

    /** Let systemd retain and supervise the foreground process. */
    async start(): Promise<void> {
        await Command.run(this.#environment, this.#systemctl(["start", `${this.name}.service`]), {
            timeout: SERVICE_MILLISECONDS,
        });
    }

    /** Restart the supervised service after switching the active release. */
    async restart(): Promise<void> {
        const timeout = (SYSTEM_STOP_SECONDS + 10) * 1000;
        await Command.run(this.#environment, this.#systemctl(["restart", `${this.name}.service`]), {
            timeout,
        });
    }

    /** Stop the service before replacing the selected release. */
    async stop(): Promise<void> {
        await Command.run(this.#environment, this.#systemctl(["stop", `${this.name}.service`]), {
            timeout: SERVICE_MILLISECONDS,
        });
    }

    /** Disable and remove the stopped service's unit. */
    async uninstall(): Promise<void> {
        // disable the unit, remove its files, and reload systemd
        await Command.run(this.#environment, this.#systemctl(["disable", `${this.name}.service`]), {
            timeout: SERVICE_MILLISECONDS,
        });
        await this.#environment.files.remove(this.path);
        if (this.scope === "system") {
            await this.#environment.files.remove(SYSTEM_PORT_SYSCTL_PATH, { force: true });
        }
        await Command.run(this.#environment, this.#systemctl(["daemon-reload"]), {
            timeout: SERVICE_MILLISECONDS,
        });
    }

    /** Report whether the registered unit runs an executable. */
    async matches(executable: string): Promise<boolean> {
        return (
            (await this.#environment.files.readTextFile(this.path)) === this.describe(executable)
        );
    }

    /** Describe the foreground process as a systemd unit. */
    describe(executable: string): string {
        // quote the program and its process argument, escaping systemd's specifiers
        const role: ReleaseProcess = this.#system?.process ?? "machine";
        const program = [executable, ...Release.arguments(role)]
            .map((each) => JSON.stringify(each.replaceAll("%", "%%")))
            .join(" ");
        const environment = JSON.stringify(
            `DESTACK_DIRECTORY=${this.directory}`.replaceAll("%", "%%"),
        );

        // render a system unit for headless servers with file-descriptor and drain limits
        if (this.#system !== undefined) {
            const extraEnvironment = Object.entries(this.#system.environment ?? {}).map(
                ([key, value]) =>
                    `Environment=${JSON.stringify(`${key}=${value}`.replaceAll("%", "%%"))}`,
            );
            const lines = [
                "[Unit]",
                `Description=Destack ${role}`,
                "After=network-online.target local-fs.target",
                "Wants=network-online.target",
                `RequiresMountsFor=${this.directory}`,
                "StartLimitIntervalSec=0",
                "",
                "[Service]",
                "Type=exec",
                "User=destack",
                "Group=destack",
                `WorkingDirectory=${this.directory}`,
                `ExecStart=:${program}`,
                `Environment=${environment}`,
                ...extraEnvironment,
                "Restart=always",
                "RestartSec=5",
                `TimeoutStopSec=${SYSTEM_STOP_SECONDS}`,
                `LimitNOFILE=${SYSTEM_NOFILE_LIMIT}`,
                // harden filesystem access; omit NoNewPrivileges on server so bubblewrap can enter user namespaces
                "ProtectSystem=strict",
                "ProtectHome=yes",
                "PrivateTmp=yes",
                `ReadWritePaths=${this.directory}`,
                // delegate cgroups v2 on machine; trust system CA bundle (including AWS RDS) on universe
                ...(role === "machine"
                    ? ["Delegate=memory cpu pids", "DelegateSubgroup=server"]
                    : [
                          'Environment="NODE_EXTRA_CA_CERTS=/etc/ssl/certs/ca-certificates.crt"',
                          "NoNewPrivileges=yes",
                      ]),
                "",
                "[Install]",
                "WantedBy=multi-user.target",
                "",
            ];

            return lines.join("\n");
        }

        return `[Unit]\nDescription=Destack machine\n\n[Service]\nType=exec\nExecStart=:${program}\nEnvironment=${environment}\nRestart=on-failure\nRestartSec=2\nTimeoutStopSec=20\n\n[Install]\nWantedBy=default.target\n`;
    }
}
