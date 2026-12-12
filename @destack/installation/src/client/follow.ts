import { CallError, type InstanceOf, type ResultOf, type Standing } from "@destack/object";
import { type Identifier, present } from "@destack/schema";
import { InstallationError } from "../error/index.ts";
import { Installation, installation } from "../object/index.ts";
import type { StackClient } from "./client.ts";

/** Where a followed installation stands: its row, its resources and the plan awaiting approval. */
export interface InstallationFollowState {
    /** The installation. */
    readonly installation: InstanceOf<typeof installation>;
    /** The resources the installation manages, owns or binds. */
    readonly resources: ResultOf<typeof installation, "resources">;
    /** The plan awaiting approval, null unless the installation or a resource awaits it. */
    readonly plan: ResultOf<typeof installation, "plan"> | null;
}

/** One installation of a space as a person follows it, over its server watch stream. */
export class InstallationFollow {
    /** The installation. */
    readonly id: Identifier<"installation">;
    /** The space the installation is in. */
    readonly space: Identifier<"space">;
    /** The stack package's client in the space. */
    readonly #stack: StackClient;

    /** Follow an installation of a space through the stack package client. */
    constructor(id: Identifier<"installation">, spaceId: Identifier<"space">, stack: StackClient) {
        // set the fields
        this.id = id;
        this.space = spaceId;
        this.#stack = stack;
    }

    /** Follow the installation's state with its resources and the plan awaiting approval. */
    async *states(signal: AbortSignal): AsyncGenerator<InstallationFollowState> {
        // stream states from the space until removed or stopped, aborting on early return
        const { id, space: spaceId } = this;
        const watching = new AbortController();
        const stop = AbortSignal.any([signal, watching.signal]);
        const stream = await CallError.found(
            this.#stack.installation.watch({ scope: spaceId, id }, { signal: stop }),
        );
        if (stream === undefined) {
            throw InstallationError.of(
                "INSTALLATION_NOT_FOUND",
                `installation '${id}' of '${spaceId}' not found`,
            );
        }
        try {
            for await (const state of stream) {
                yield state;
            }
        } finally {
            watching.abort();
        }

        // refuse an installation removed while followed
        if (!signal.aborted) {
            throw InstallationError.of(
                "INSTALLATION_NOT_FOUND",
                `installation '${id}' of '${spaceId}' not found`,
            );
        }
    }

    /** Wait until the installation is current and served, refusing a failure or a pending plan. */
    async served(signal: AbortSignal): Promise<InstanceOf<typeof installation>> {
        // follow it and keep the latest state for the stop report
        let latest: InstallationFollowState | undefined;
        try {
            for await (const state of this.states(signal)) {
                // end once current and served
                latest = state;
                const { installation: installed, plan } = state;
                const progress = installation.progress(installed);
                if (progress === "current" && Installation.isServed(installed)) {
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
                // refuse a plan awaiting approval
                else if (plan !== null) {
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

    /** Describe the conditions the installation and its resources waited on. */
    static #standing(state: InstallationFollowState | undefined): string {
        // describe a follow that read nothing yet
        if (state === undefined) {
            return "before it read the installation";
        }

        // describe the installation's wait, then each resource's
        const { installation: installed, resources } = state;
        const cause = installation.cause(installed);
        const waited =
            cause === null
                ? `'${installed.name}' waited to be served`
                : InstallationFollow.#wait(installed.name, cause);
        const listed = resources.map(({ name, cause: standing }) =>
            standing === null ? `'${name}' current` : InstallationFollow.#wait(name, standing),
        );

        return `while ${waited}, with ${listed.length === 0 ? "no resources" : listed.join(", ")}`;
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
