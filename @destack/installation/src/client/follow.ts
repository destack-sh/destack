import { AWAITING_APPROVAL, type InstanceOf, type ResultOf, type Standing } from "@destack/object";
import type { ObjectClient } from "@destack/object/client";
import { type Identifier, present } from "@destack/schema";
import { InstallationError } from "../error/index.ts";
import { Installation, installation } from "../object/index.ts";

/** A followed installation and its waiting plan. */
export interface InstallationFollowState {
    /** The installation. */
    readonly installation: InstanceOf<typeof installation>;
    /** The plan awaiting approval, null when none waits. */
    readonly plan: ResultOf<typeof installation, "plan"> | null;
}

/** An installation a person follows live. */
export class InstallationFollow {
    /** The installation. */
    readonly id: Identifier<"installation">;
    /** The space the installation is in. */
    readonly space: Identifier<"space">;
    /** The space's installations on a replica. */
    readonly #stack: ObjectClient<{ readonly installation: typeof installation }>;

    /** Follow an installation of a space through a replica of its installations. */
    constructor(
        id: Identifier<"installation">,
        spaceId: Identifier<"space">,
        stack: ObjectClient<{ readonly installation: typeof installation }>,
    ) {
        // set the fields
        this.id = id;
        this.space = spaceId;
        this.#stack = stack;
    }

    /** Follow the installation and its waiting plan until removed or stopped. */
    async *states(signal: AbortSignal): AsyncGenerator<InstallationFollowState> {
        // watch the installation's row
        const { id, space: scope } = this;
        const rows = this.#stack.installation.findMany({ scope, where: { id } }).watch(signal);
        let isFound = false;
        for await (const [installed] of rows) {
            // refuse a missing installation
            if (installed === undefined && !isFound) {
                throw InstallationError.of(
                    "INSTALLATION_NOT_FOUND",
                    `installation '${id}' of '${scope}' not found`,
                );
            }
            // end once removed
            else if (installed === undefined) {
                break;
            }
            // yield it with its waiting plan
            else {
                isFound = true;
                const isApproving =
                    installation.cause(installed)?.condition?.reason === AWAITING_APPROVAL;
                const plan = isApproving
                    ? await this.#stack.installation.plan({ scope, id })
                    : null;
                yield { installation: installed, plan };
            }
        }

        // refuse an installation removed while followed
        if (isFound && !signal.aborted) {
            throw InstallationError.of(
                "INSTALLATION_NOT_FOUND",
                `installation '${id}' of '${scope}' not found`,
            );
        }
    }

    /** Wait until the installation is current and served, refusing a failure or a pending plan. */
    async served(signal: AbortSignal): Promise<InstanceOf<typeof installation>> {
        // follow it and keep the latest state for the stop report
        let latest: InstallationFollowState | undefined;
        try {
            for await (const state of this.states(signal)) {
                // read the latest state and its progress
                latest = state;
                const { installation: installed, plan } = state;
                const progress = installation.progress(installed);

                // require the state the follower reads
                const { desired, current, conditions, generation } = installed;
                if (
                    desired === undefined ||
                    current === undefined ||
                    conditions === undefined ||
                    generation === undefined
                ) {
                    throw new TypeError(
                        "the installation's state is missing: its follower cannot read it",
                    );
                }
                const served = { desired, current, conditions, generation };

                // end once current and served
                if (progress === "current" && Installation.isServed(served)) {
                    return installed;
                }
                // refuse a failure
                else if (progress === "failed") {
                    const cause = present(installation.cause(installed), "a failed cause");
                    const condition = present(cause.condition, "a failed condition");
                    throw InstallationError.of(
                        "INSTALLATION_BLOCKED",
                        `cannot follow '${installed.name}': failed with ${condition.message}`,
                    );
                }
                // refuse a rejected plan
                else if (plan?.approval?.state === "rejected") {
                    throw InstallationError.of(
                        "PLAN_BLOCKED",
                        `cannot follow '${installed.name}': plan '${plan.digest}' was rejected`,
                    );
                }
                // refuse a plan awaiting approval, following an approved one until applied
                else if (plan !== null && plan.approval?.state !== "approved") {
                    throw InstallationError.of(
                        "PLAN_BLOCKED",
                        `cannot follow '${installed.name}': plan '${plan.digest}' awaits approval`,
                    );
                }
            }
        } catch (error) {
            // report where it stood once the signal stopped it, else pass the failure on
            if (!signal.aborted) {
                throw error;
            }
            throw InstallationFollow.#stopped(this.id, latest, error);
        }

        // report a stopped follow
        throw InstallationFollow.#stopped(this.id, latest, signal.reason);
    }

    /** Refuse a follow its signal stopped, describing where the installation stood. */
    static #stopped(
        id: Identifier<"installation">,
        latest: InstallationFollowState | undefined,
        cause: unknown,
    ): Error {
        return InstallationError.of(
            "FOLLOW_UNAVAILABLE",
            `'${id}' is unavailable: the follow stopped '${InstallationFollow.#standing(latest)}'`,
            { cause },
        );
    }

    /** Describe the condition the installation waited on. */
    static #standing(state: InstallationFollowState | undefined): string {
        // describe a follow that read nothing yet
        if (state === undefined) {
            return "before it read the installation";
        }

        // describe the installation's wait
        const { installation: installed } = state;
        const cause = installation.cause(installed);
        const waited =
            cause === null
                ? `'${installed.name}' waited to be served`
                : InstallationFollow.#wait(installed.name, cause);

        return `while ${waited}`;
    }

    /** Describe the condition one record waits on. */
    static #wait(name: string, cause: Standing): string {
        const decided =
            cause.condition === null
                ? ""
                : `: ${cause.condition.reason} ${cause.condition.message}`;

        return `'${name}' waited on '${cause.name}' (${cause.progress}${decided})`;
    }
}
