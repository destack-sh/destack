import { approval, type ObjectType, type Standing } from "@destack/object";
import { type ObjectReplica, Subscription } from "@destack/object/client";
import type { Plan } from "@destack/resource";
import { type Identifier, present } from "@destack/schema";
import { InstallationError } from "../error/index.ts";
import { Installation, installation } from "../object/index.ts";
import type { StackClient } from "./client.ts";

/** The most resources a follow reads, of which an installation declares a few. */
const FOLLOW_RESOURCES = 100;

/** A plan an installation waits on, with its digest and the approval its change request asks. */
export interface InstallationWaiting {
    /** The plan. */
    readonly plan: Plan;
    /** The plan's digest, which approving it names. */
    readonly digest: string;
    /** The approval the plan's change request asks of the space's managers, null until it opens. */
    readonly approval: Identifier<"approval"> | null;
}

/** A resource an installation manages, owns or binds, with what keeps it from current. */
export interface InstallationResource {
    /** The resource's name. */
    readonly name: string;
    /** The condition keeping it from current, null once current. */
    readonly cause: Standing | null;
}

/** The fields of an installation a follow reads. */
export type FollowedInstallation = Pick<
    Installation,
    | "id"
    | "name"
    | "scope"
    | "source"
    | "version"
    | "generation"
    | "conditions"
    | "targetRevision"
    | "appliedRevision"
    | "servedRevision"
>;

/** Where a followed installation stands: its row, its resources and the plan it waits on. */
export interface InstallationState {
    /** The installation. */
    readonly installation: FollowedInstallation;
    /** The resources the installation manages, owns or binds. */
    readonly resources: readonly InstallationResource[];
    /** The plan the installation waits on, absent unless it awaits approval. */
    readonly waiting: InstallationWaiting | undefined;
}

/** One installation of a space as a person follows it, through a replica of the space. */
export class InstallationFollow {
    /** The installation. */
    readonly id: Identifier<"installation">;
    /** The space the installation is in. */
    readonly space: Identifier<"space">;
    /** The replica of the space with its installations, approvals and resources. */
    readonly #replica: Pick<ObjectReplica, "$collection">;
    /** The stack package's client in the space, which plans the installation. */
    readonly #stack: StackClient;
    /** The object types of the resources the installation manages, owns or binds. */
    readonly #resources: readonly ObjectType[];

    /** Follow an installation of a space through a replica, reading the resources of some types. */
    constructor(
        id: Identifier<"installation">,
        spaceId: Identifier<"space">,
        replica: Pick<ObjectReplica, "$collection">,
        stack: StackClient,
        resources: readonly ObjectType[],
    ) {
        // set the installation, its space, the replica, the stack and the resource types
        this.id = id;
        this.space = spaceId;
        this.#replica = replica;
        this.#stack = stack;
        this.#resources = resources;
    }

    /** Follow the installation's state with its resources, and the plan it waits on. */
    async *states(signal: AbortSignal): AsyncGenerator<InstallationState> {
        // wake at each change of the installation, an asked approval or a resource of the space
        const { id, space: spaceId } = this;
        const replica = this.#replica;
        const changes = Object.fromEntries(
            this.#resources.map((type) => [
                type.name,
                replica.$collection(type).findMany({ limit: FOLLOW_RESOURCES + 1 }),
            ]),
        );
        const followed = Subscription.latest(
            {
                installed: replica.$collection(installation).findFirst({ where: { id } }),
                asked: replica.$collection(approval).findMany({ where: { state: "requested" } }),
                resources: {
                    watch: (watching: AbortSignal) => Subscription.latest(changes, watching),
                },
            },
            signal,
        );
        for await (const { installed } of followed) {
            // refuse an installation gone
            if (installed === undefined) {
                throw InstallationError.of(
                    "INSTALLATION_NOT_FOUND",
                    `installation '${id}' of '${spaceId}' not found`,
                );
            }

            // read the resources it manages, owns or binds, refusing more than a follow reads
            const found = await this.#stack.installation.resources({ scope: spaceId, id });
            const resources = found.map((row) => ({
                name: row.name,
                cause: this.#type(row.type).cause(row),
            }));
            if (resources.length > FOLLOW_RESOURCES) {
                throw InstallationError.of(
                    "RESOURCES_INVALID",
                    `installation '${id}' is invalid: has more than ${FOLLOW_RESOURCES} resources`,
                );
            }

            // read the plan and the approval it asks while the installation or a resource awaits approval
            const isAwaiting =
                installation.progress(installed) === "approval" ||
                resources.some((resource) => resource.cause?.progress === "approval");
            const waiting = isAwaiting
                ? await this.#stack.installation.plan({ scope: spaceId, id })
                : undefined;

            yield { installation: installed, resources, waiting };
        }
    }

    /** Wait until the installation is current and served, refusing a failure and a waiting plan. */
    async served(signal: AbortSignal): Promise<FollowedInstallation> {
        // follow it, keeping the latest state, which a stopped follow reports
        let latest: InstallationState | undefined;
        try {
            for await (const state of this.states(signal)) {
                // end once current and served
                latest = state;
                const { installation: installed, waiting } = state;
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
                // refuse a plan waiting on approval, which a follow never approves
                else if (waiting !== undefined) {
                    throw InstallationError.of(
                        "PLAN_BLOCKED",
                        `cannot follow '${installed.name}': waits on plan '${waiting.digest}', which a person approves`,
                    );
                }
            }
        } catch (error) {
            // report where it stood once the signal stopped it, passing on any other failure
            if (!signal.aborted) {
                throw error;
            }
            throw InstallationFollow.#stopped(this.id, latest, error);
        }

        // report a follow the signal stopped, else refuse one whose replica closed before it was served
        if (signal.aborted) {
            throw InstallationFollow.#stopped(this.id, latest, signal.reason);
        }
        throw InstallationError.of(
            "REPLICA_BLOCKED",
            `cannot follow '${this.id}': the replica closed before it was served`,
        );
    }

    /** Find a resource type the follow reads by name, refusing one it does not read. */
    #type(name: string): ObjectType {
        // find the type, refusing one outside the follow's types
        const found = this.#resources.find((type) => type.name === name);
        if (found === undefined) {
            throw InstallationError.of(
                "RESOURCES_INVALID",
                `installation '${this.id}' is invalid: has a resource of type '${name}', which the follow does not read`,
            );
        }

        return found;
    }

    /** Refuse a follow its signal stopped, describing where the installation stood. */
    static #stopped(
        id: Identifier<"installation">,
        latest: InstallationState | undefined,
        cause: unknown,
    ): Error {
        return InstallationError.of(
            "FOLLOW_UNAVAILABLE",
            `'${id}' is unavailable: the follow stopped '${InstallationFollow.#standing(latest)}'`,
            { cause },
        );
    }

    /** Describe where a followed installation stood: the condition it and its resources wait on. */
    static #standing(state: InstallationState | undefined): string {
        // describe a follow that read nothing yet
        if (state === undefined) {
            return "before it read the installation";
        }

        // describe the installation's wait, then each resource's, a current one as current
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

    /** Describe what one record waits on: the condition, with its decision once decided. */
    static #wait(name: string, cause: Standing): string {
        const decided =
            cause.condition === null
                ? ""
                : `: ${cause.condition.reason} ${cause.condition.message}`;

        return `'${name}' waited on '${cause.name}' (${cause.progress}${decided})`;
    }
}
