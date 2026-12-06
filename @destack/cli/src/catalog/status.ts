import { Installation, installation, bucket, database } from "@destack/installation/object";
import { Subscription } from "@destack/object/client";
import { principal } from "@destack/access";
import { approval, type Progress, type Standing } from "@destack/object";
import { Plan, type Risk, type StepKind } from "@destack/resource";
import type { Identifier } from "@destack/schema";
import objectPackage from "@destack/object/package";
import { vault } from "@destack/vault/object";
import type { EventState, ListState, Terminal, Tone } from "../terminal/index.ts";
import type { CommandContext } from "../command/context.ts";
import installationPackage from "@destack/installation/package";
import type {} from "@destack/package/import-meta";
import { CliError } from "../error/index.ts";

/** The most resources status follows, of which a stack declares a few. */
const STATUS_RESOURCES = 100;

/** The widest step risk, backward-incompatible, a plan line pads to. */
const RISK_WIDTH = 21;

/** The word and state of the event for each progress of an installation. */
const PROGRESS_EVENTS: Readonly<Record<Progress, readonly [string, EventState]>> = {
    current: ["Ready", "done"],
    waiting: ["Pending", "running"],
    approval: ["Pending", "running"],
    failed: ["Failed", "failed"],
};

/** How a resource stands for each progress of its record. */
const RESOURCE_STATUSES: Readonly<Record<Progress, ListState>> = {
    current: "ready",
    waiting: "busy",
    approval: "busy",
    failed: "failed",
};

/** The sign, colour and totals phrase of each step action, coloured as a diff's lines. */
const ACTIONS = {
    create: { sign: "+", tone: "done", phrase: "to create" },
    update: { sign: "~", tone: "accent", phrase: "to update" },
    delete: { sign: "-", tone: "failed", phrase: "to delete" },
    replace: { sign: "±", tone: "failed", phrase: "to replace" },
    rename: { sign: "→", tone: "accent", phrase: "to rename" },
    convert: { sign: "~", tone: "accent", phrase: "to convert" },
    restore: { sign: "+", tone: "accent", phrase: "to restore" },
    grant: { sign: "!", tone: "accent", phrase: "to grant" },
} as const satisfies Record<
    StepKind,
    { readonly sign: string; readonly tone: Tone; readonly phrase: string }
>;

/** A plan an installation waits on, with its digest and the approval its change request asks. */
interface Waiting {
    /** The plan. */
    readonly plan: Plan;
    /** The plan's digest, which approving it names. */
    readonly digest: string;
    /** The approval the plan's change request asks of the space's managers. */
    readonly approval: Identifier<"approval">;
}

/** Where an installation stands: its progress, revisions, resources and the plan it waits on. */
export class InstallationStatus {
    /** The installation. */
    readonly installation: Pick<
        Installation,
        | "id"
        | "name"
        | "scope"
        | "generation"
        | "conditions"
        | "targetRevision"
        | "appliedRevision"
        | "servedRevision"
    >;
    /** The version the installation runs, in words. */
    readonly version: string;
    /** The resources the installation manages or owns, with what keeps each from current. */
    readonly resources: readonly { readonly name: string; readonly cause: Standing | null }[];
    /** The plan the installation waits on with its digest, absent unless it awaits approval. */
    readonly waiting: Waiting | undefined;

    /** Take an installation, its resources and waiting plan. */
    constructor(fields: {
        readonly installation: InstallationStatus["installation"];
        readonly version: string;
        readonly resources: InstallationStatus["resources"];
        readonly waiting?: Waiting;
    }) {
        // set the installation, its version, the resources and the waiting plan
        this.installation = fields.installation;
        this.version = fields.version;
        this.resources = fields.resources;
        this.waiting = fields.waiting;
    }

    /** Read how far the installation is with its latest change. */
    get progress(): Progress {
        return installation.progress(this.installation);
    }

    /** Render the installation's progress, its resources' readiness and the plan it waits on. */
    render(terminal: Terminal): string {
        // say where the installation stands, its version, and its failure or wait
        const { resources, waiting, installation: installed, progress } = this;
        const cause = installation.cause(installed)?.condition ?? null;
        const [word, state] = PROGRESS_EVENTS[progress];
        const named = `installation '${installed.name ?? installed.scope}'`;
        const said = cause === null || cause.message === "" ? named : `${named}: ${cause.message}`;
        const lines = [
            terminal.event(word, state, said, cause?.reason),
            `  ${terminal.style("dim", "version ")}  ${this.version}`,
            `  ${terminal.style("dim", "revision")}  ${this.installation.appliedRevision?.id ?? "-"}`,
        ];

        // list each resource with its dot, what it reports, and the reason's code dim for searching
        if (resources.length > 0) {
            const width = Math.max(...resources.map((resource) => resource.name.length));
            lines.push("");
            for (const resource of resources) {
                const status = RESOURCE_STATUSES[resource.cause?.progress ?? "current"];
                const condition = resource.cause?.condition ?? null;
                const facts =
                    condition === null
                        ? []
                        : [
                              ...(condition.message === "" ? [] : [condition.message]),
                              terminal.style("dim", condition.reason),
                          ];
                const name = facts.length === 0 ? resource.name : resource.name.padEnd(width);
                lines.push(`  ${terminal.dot(status)} ${[name, ...facts].join("  ")}`);
            }
        }

        // show the plan waiting for approval and how to approve it
        if (waiting !== undefined && waiting.plan.steps.length > 0) {
            lines.push(
                "",
                ...InstallationStatus.renderPlan(waiting.plan, waiting.digest, terminal),
                terminal.hint("next", InstallationStatus.approval(installed, waiting.digest)),
            );
        }

        return lines.join("\n");
    }

    /** Write the command approving an installation's plan. */
    static approval(installed: Pick<Installation, "name">, digest: string): string {
        return `destack approve ${installed.name} --plan ${digest}`;
    }

    /** Render a plan: each step with its risk and changed fields, then its totals. */
    static renderPlan(plan: Plan, digest: string, terminal: Terminal): string[] {
        // list each step under its address, its sign coloured as a diff's
        const lines: string[] = [];
        const width = Math.max(0, ...plan.steps.map((step) => step.target.length));
        for (const step of plan.steps) {
            const action = ACTIONS[step.action];
            const sign = terminal.tone(action.tone, action.sign);
            const padding = " ".repeat(RISK_WIDTH - step.risk.length);
            const risk = `${InstallationStatus.#risk(step.risk, terminal)}${padding}`;
            lines.push(`  ${sign} ${step.target.padEnd(width)}  ${risk} ${step.detail}`);
            for (const [field, { before, after }] of Object.entries(step.fields ?? {})) {
                const was = terminal.style("dim", `${InstallationStatus.#value(before)} →`);
                lines.push(`      ${field}: ${was} ${InstallationStatus.#value(after)}`);
            }
        }

        // total the steps by action and show the risk, the digest and the deferral
        const risk = Plan.classify(plan);
        const totals = Object.entries(ACTIONS).flatMap(([name, action]) => {
            const count = plan.steps.filter((step) => step.action === name).length;

            return count === 0 ? [] : [`${count} ${action.phrase}`];
        });
        lines.push(
            plan.steps.length === 0
                ? terminal.style("dim", "  no changes")
                : `  ${terminal.style("dim", `${totals.join(", ")},`)} ${InstallationStatus.#risk(risk, terminal)}${terminal.style("dim", `, plan ${digest}`)}`,
            ...(plan.deferred === undefined ? [] : [terminal.hint("deferred", plan.deferred)]),
        );

        return lines;
    }

    /** Show the status as JSON or rendered text. */
    show(json: boolean, context: CommandContext): string {
        return json ? JSON.stringify(this) : this.render(context.terminal);
    }

    /** Write a risk: a safe one dim, one that removes or grants in the accent, any other plain. */
    static #risk(risk: Risk, terminal: Terminal): string {
        // dim what needs no look, and mark what a person must read before approving
        if (risk === "safe") {
            return terminal.style("dim", risk);
        } else if (risk === "destructive" || risk === "privileged") {
            return terminal.tone("accent", risk);
        } else {
            return risk;
        }
    }

    /** Show a field value compactly. */
    static #value(value: unknown): string {
        return value === undefined ? "absent" : JSON.stringify(value);
    }
}

/** One installation of a space as the person watches it: its statuses, until current or removed. */
export class InstallationWatch {
    /** The installation. */
    readonly id: Identifier<"installation">;
    /** The space the installation is in. */
    readonly space: Identifier<"space">;
    /** The command the watch runs in. */
    readonly context: CommandContext;

    /** Take the installation, its space and the command. */
    constructor(
        id: Identifier<"installation">,
        space: Identifier<"space">,
        context: CommandContext,
    ) {
        // set the installation, its space and the command
        this.id = id;
        this.space = space;
        this.context = context;
    }

    /** Follow the installation's status with its resources, and the plan it waits on. */
    async *statuses(signal?: AbortSignal): AsyncGenerator<InstallationStatus> {
        // open the space's installations and resources as the person until the follow ends
        const { id, space, context } = this;
        const session = await context.session();
        const device = await context.device();
        const stack = await context.package(installationPackage, await device.locate(space));
        await using opened = new AsyncDisposableStack();
        const objects = await device.open(
            session,
            { space },
            { installation, database, bucket, vault, approval },
            opened,
        );
        const watching = new AbortController();
        opened.defer(() => watching.abort());

        // follow the installation with the resources it manages or owns
        const owned = {
            where: {
                OR: [
                    { managerInstallationId: id },
                    { owner: principal.installation.reference(space, id) },
                ],
            },
            orderBy: { name: "asc" },
            limit: STATUS_RESOURCES + 1,
        } as const;
        const status = Subscription.latest(
            {
                installed: objects.installation.findFirst({ where: { id } }),
                // wake once a plan's change request asks its approval
                asked: objects.approval.findMany({ where: { state: "requested" } }),
                databases: objects.database.findMany(owned),
                buckets: objects.bucket.findMany(owned),
                vaults: objects.vault.findMany(owned),
            },
            signal === undefined ? watching.signal : AbortSignal.any([watching.signal, signal]),
        );
        let described: { readonly id: string | null; readonly version: string } | undefined;
        for await (const { installed, databases, buckets, vaults } of status) {
            // refuse more resources than the status shows, and an installation gone
            const resources = [
                ...databases.map((row) => ({ name: row.name, cause: database.cause(row) })),
                ...buckets.map((row) => ({ name: row.name, cause: bucket.cause(row) })),
                ...vaults.map((row) => ({ name: row.name, cause: vault.cause(row) })),
            ];
            if (resources.length > STATUS_RESOURCES) {
                throw CliError.of(
                    "RESOURCE_LIMIT_INVALID",
                    `installation '${id}' is invalid: has more than ${STATUS_RESOURCES} resources`,
                );
            } else if (installed === undefined) {
                throw CliError.of(
                    "INSTALLATION_NOT_FOUND",
                    `installation '${id}' of '${space}' not found`,
                );
            }

            // read the plan, its digest and the approval it asks while the installation awaits approval
            const planned =
                installation.progress(installed) === "approval"
                    ? await stack.installation.plan({ scope: space, id })
                    : undefined;
            const waiting =
                planned === undefined || planned.approval === null
                    ? undefined
                    : { ...planned, approval: planned.approval };
            // describe its version once per version row
            const versionId = installed.version?.id ?? null;
            if (described?.id !== versionId) {
                described = {
                    id: versionId,
                    version: describeVersion(installed),
                };
            }
            yield new InstallationStatus({
                installation: installed,
                version: described.version,
                resources,
                ...(waiting === undefined ? {} : { waiting }),
            });
        }
    }

    /** Wait until the installation's controller removed it. */
    async removed(json: boolean): Promise<void> {
        // open the space's installations as the person until the follow ends
        const { id, space, context } = this;
        const session = await context.session();
        await using opened = new AsyncDisposableStack();
        const device = await context.device();
        const objects = await device.open(session, { space }, { installation }, opened);
        const watching = new AbortController();
        opened.defer(() => watching.abort());

        // follow the installation until it is gone
        const live = context.terminal.live(json);
        const removal = Subscription.latest(
            { installed: objects.installation.findFirst({ where: { id } }) },
            watching.signal,
        );
        for await (const { installed } of removal) {
            // end once it is gone
            if (installed === undefined) {
                return;
            }

            // show the installation and the wait it reports, as render does
            const cause = installation.cause(installed)?.condition ?? null;
            if (!json && cause !== null) {
                const named = `installation '${installed.name ?? installed.scope}'`;
                const said = cause.message === "" ? named : `${named}: ${cause.message}`;
                await live.show(context.terminal.event("Removing", "running", said, cause.reason));
            }
        }

        // stop following once interrupted
        throw CliError.of(
            "FOLLOW_UNAVAILABLE",
            `'${id}' is unavailable: following stopped before it was removed`,
        );
    }

    /** Follow the installation until current, approving each plan it waits on. */
    async current(isApproving: boolean, json: boolean): Promise<InstallationStatus> {
        // show each state live until the installation is current and its space serves it
        const { id, space, context } = this;
        const live = context.terminal.live(json);
        let approved: string | undefined;
        for await (const status of this.statuses()) {
            await live.show(status.show(json, context));
            const { progress, waiting } = status;
            const { name } = status.installation;
            // end once current and served
            if (progress === "current" && Installation.isServed(status.installation)) {
                return status;
            }
            // refuse a failure
            else if (progress === "failed") {
                throw CliError.of(
                    "INSTALLATION_BLOCKED",
                    `cannot follow '${name}': failed with ${installation.cause(status.installation)?.condition?.message ?? ""}`,
                );
            }
            // approve a waiting plan once, when approving or once the person types yes on a terminal
            else if (waiting !== undefined && waiting.digest !== approved) {
                live.release();
                if (!(await context.isConfirmed(isApproving, "Approve this plan?"))) {
                    throw CliError.of(
                        "APPROVAL_BLOCKED",
                        `cannot install '${name}': waits on plan '${waiting.digest}', so approve it with --yes or run '${InstallationStatus.approval(status.installation, waiting.digest)}'`,
                    );
                }
                const device = await context.device();
                const objects = await context.package(objectPackage, await device.locate(space));
                await objects.approval.approve({
                    scope: space,
                    id: waiting.approval,
                });
                approved = waiting.digest;
            }
        }

        // stop following once interrupted
        throw CliError.of(
            "FOLLOW_UNAVAILABLE",
            `'${id}' is unavailable: following stopped before it was current`,
        );
    }
}

/** Describe what an installation runs: a build, a checkout, or a release by who moves it. */
function describeVersion(installed: Pick<Installation, "source">): string {
    const { source } = installed;
    // describe a build or a checkout
    if (source.kind === "build") {
        return `build ${source.build} · pinned`;
    } else if (source.kind === "checkout") {
        return `checkout ${source.checkout} · live as it changes`;
    }
    // describe a release by who moves it
    else if (source.kind === "distribution") {
        return "shipped with Destack · updates with it";
    } else if (source.kind === "channel") {
        return `${source.channel} · updates automatically`;
    }

    return `${source.version} · pinned`;
}
