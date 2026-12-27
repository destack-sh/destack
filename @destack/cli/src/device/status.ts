import type { MachineEnrollment } from "@destack/machine/device";
import { MachineHome } from "@destack/machine/process";
import type { HealthState } from "@destack/object/server";
import type { CommandBody } from "../command/command.ts";
import type { CommandContext } from "../command/context.ts";
import type { Terminal } from "../terminal/index.ts";
import { Setup } from "./setup.ts";

/** How long `destack status` waits for a running machine to answer its loopback probe. */
const PROBE_MILLISECONDS = 2000;

/** The health statuses a running machine reports. */
type RunningHealth = Exclude<HealthState["status"], "stopped">;

/** The status of this computer's Destack machine, identity, and active space. */
export interface StatusSnapshot {
    /** Whether the local machine is stopped or running with its health, tunnel, and enrollment. */
    readonly machine:
        | { readonly status: "stopped" }
        | {
              readonly status: RunningHealth;
              readonly id: string;
              readonly version: string | null;
              readonly tunnel: string;
              readonly enrollment: {
                  readonly kind: MachineEnrollment["kind"];
                  readonly accountId: string;
                  readonly status: MachineEnrollment["status"];
              } | null;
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
        const home = MachineHome.current(environment);
        const setup = await Setup.current(environment);
        const deadline = environment.clock.timeout(PROBE_MILLISECONDS);
        const version = await setup.version(deadline);

        // collect local machine, account, and space state when the machine answers
        const collected =
            version === undefined
                ? { machine: { status: "stopped" } as const, account: null, space: null }
                : await readRunning(setup, version, context);

        // print the status as JSON or labeled lines
        const snapshot: StatusSnapshot = {
            ...collected,
            universe: home.universe,
            directory: home.directory,
        };
        await context.terminal.print(
            json ? JSON.stringify(snapshot) : renderStatus(snapshot, context.terminal),
        );
    },
};

/** Read a running machine's local health, computer record, signed-in account, and active space. */
async function readRunning(
    setup: Setup,
    version: string | null,
    context: CommandContext,
): Promise<Pick<StatusSnapshot, "machine" | "account" | "space">> {
    // read local health, computer record, signed-in account and active space in parallel
    const device = await context.device();
    const [probed, computer, login, acting] = await Promise.all([
        setup.machine.loopback.probe(context.environment.clock.now() + PROBE_MILLISECONDS),
        device.computer(),
        context.login(),
        context.space(),
    ]);

    // assemble the running machine snapshot from local state
    const status: RunningHealth = probed.status === "stopped" ? "down" : probed.status;
    const enrollment =
        computer.enrollment === null
            ? null
            : {
                  kind: computer.enrollment.kind,
                  accountId: computer.enrollment.accountId,
                  status: computer.enrollment.status,
              };
    const machine: StatusSnapshot["machine"] = {
        status,
        id: computer.machine.id,
        version,
        tunnel: computer.tunnel,
        enrollment,
        ...(probed.reason === undefined ? {} : { reason: probed.reason }),
    };

    // resolve the active space address when signed in
    if (login === undefined) {
        return { machine, account: null, space: null };
    }
    const account = { name: login.name, user: login.subject.id, session: login.status };
    const space = acting === undefined ? null : await context.spaceAddress(acting);

    return { machine, account, space };
}

/** Render a status snapshot as aligned key-value lines. */
export function renderStatus(
    snapshot: StatusSnapshot,
    terminal: Pick<Terminal, "isTerminal" | "values" | "next">,
): string {
    // show a person what they are signed in to, with what to do next
    const { machine, account, space, universe, directory } = snapshot;
    const isStopped = machine.status === "stopped";
    if (terminal.isTerminal) {
        const next = isStopped
            ? "destack self start"
            : account === null
              ? "destack login"
              : undefined;
        const values = terminal.values([
            ...(account === null ? [] : [["account", account.name] as const]),
            ...(space === null ? [] : [["space", space] as const]),
            ["computer", computerText(machine, account !== null)],
            ["files", directory],
        ]);

        return next === undefined ? values : `${values}\n${terminal.next(next)}`;
    }

    // list every fact for a program
    const tunnel = !isStopped && machine.tunnel !== "none" ? machine.tunnel : undefined;

    return terminal.values([
        ["machine", formatMachine(machine)],
        ...(tunnel === undefined ? [] : [["tunnel", tunnel] as const]),
        ["universe", universe],
        ["home", directory],
        ["account", formatAccount(account, isStopped)],
        ["space", space ?? "-"],
    ]);
}

/** Say how the computer's Destack is, with its version. */
function computerText(machine: StatusSnapshot["machine"], isSignedIn: boolean): string {
    // say that it is stopped
    if (machine.status === "stopped") {
        return "Destack is not running";
    }
    // say that it runs, though it serves no space before a sign-in
    else if (machine.status === "up" || !isSignedIn) {
        return machine.version === undefined
            ? "Destack is running"
            : `Destack ${machine.version} is running`;
    }
    // say what keeps it from running
    else {
        return `Destack is not ready${machine.reason === undefined ? "" : `: ${machine.reason}`}`;
    }
}

/** Format the machine status line with its version, identifier, or start hint. */
function formatMachine(machine: StatusSnapshot["machine"]): string {
    // suggest starting when stopped
    if (machine.status === "stopped") {
        return "stopped (run `destack self start`)";
    }
    // show version and machine identifier when up
    else if (machine.status === "up") {
        return `up (${machine.version ?? "unknown"}) · ${machine.id}`;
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
