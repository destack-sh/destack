import { UniverseHome } from "@destack/machine/process";
import type { CommandBody } from "../command/command.ts";
import type { Terminal } from "../terminal/index.ts";
import { Setup } from "./setup.ts";

/** How long `destack status` waits for a running machine to answer its loopback probe. */
const PROBE_MILLISECONDS = 2000;

/** Snapshot of this computer's Destack machine, identity, and active space. */
export interface StatusSnapshot {
    /** Whether the local machine is stopped or answering with its health and version. */
    readonly machine:
        | { readonly status: "stopped" }
        | {
              readonly status: "up" | "starting" | "draining" | "stopped" | "down";
              readonly version: string | null;
              readonly reason?: string;
          };
    /** The universe origin this machine signs in at. */
    readonly universe: string;
    /** The local state directory of this machine. */
    readonly directory: string;
    /** The signed-in person on this machine, absent when stopped or signed out. */
    readonly account: {
        readonly name: string;
        readonly user: string;
        readonly session: string;
    } | null;
    /** The active space address, absent when none is selected or machine is stopped. */
    readonly space: string | null;
}

/** Show this computer's machine status, signed-in account, and active space without starting it. */
export const statusCommand: CommandBody = {
    isJson: true,
    async run({ isJson: json }, context) {
        // read the local home and probe the running machine without starting it
        const { environment } = context;
        const home = UniverseHome.current(environment);
        const setup = await Setup.current(environment);
        const deadline = environment.clock.timeout(PROBE_MILLISECONDS);
        const version = await setup.version(deadline);

        // collect machine health, account, and space when the machine answers
        let machine: StatusSnapshot["machine"] = { status: "stopped" };
        let account: StatusSnapshot["account"] = null;
        let space: string | null = null;
        if (version !== undefined) {
            const probed = await setup.machine.loopback.probe(
                environment.clock.now() + PROBE_MILLISECONDS,
            );
            machine = {
                status: probed.status,
                version,
                ...(probed.reason === undefined ? {} : { reason: probed.reason }),
            };
            const login = await context.login();
            if (login !== undefined) {
                account = {
                    name: login.name,
                    user: login.subject.id,
                    session: login.status,
                };
                const acting = await context.space();
                space = acting === undefined ? null : await context.spaceAddress(acting);
            }
        }

        // print the status as JSON or labeled lines
        const snapshot: StatusSnapshot = {
            machine,
            universe: home.universe,
            directory: home.directory,
            account,
            space,
        };
        await context.terminal.print(
            json ? JSON.stringify(snapshot) : renderStatus(snapshot, context.terminal),
        );
    },
};

/** Render a status snapshot as aligned key-value lines. */
export function renderStatus(
    snapshot: StatusSnapshot,
    terminal: Pick<Terminal, "style" | "isTerminal">,
): string {
    // format the machine and account lines
    const { machine, account, space, universe, directory } = snapshot;
    const machineLine = formatMachine(machine);
    const accountLine = formatAccount(account, machine.status === "stopped");

    // write each fact under its label
    const margin = terminal.isTerminal ? "  " : "";
    const facts = [
        ["machine", machineLine],
        ["universe", universe],
        ["home", directory],
        ["account", accountLine],
        ["space", space ?? "-"],
    ] as const;

    return facts
        .map(([label, value]) => `${margin}${terminal.style("dim", label.padEnd(8))}  ${value}`)
        .join("\n");
}

/** Format the machine status line with its version or start hint. */
function formatMachine(machine: StatusSnapshot["machine"]): string {
    // suggest starting when stopped
    if (machine.status === "stopped") {
        return "stopped (run `destack self start`)";
    }
    // show version when up
    else if (machine.status === "up") {
        return `up (${machine.version ?? "unknown"})`;
    }
    // show status and reason otherwise
    else {
        return `${machine.status}${machine.reason === undefined ? "" : `: ${machine.reason}`}`;
    }
}

/** Format the account status line with session state or sign-in hint. */
function formatAccount(account: StatusSnapshot["account"], isStopped: boolean): string {
    // show name and session when signed in
    if (account !== null) {
        return `${account.name} (${account.session})`;
    }
    // omit sign-in hint while the machine is stopped
    else if (isStopped) {
        return "-";
    }
    // suggest signing in when running and signed out
    else {
        return "signed out (run `destack login`)";
    }
}
