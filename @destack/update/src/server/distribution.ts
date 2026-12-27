import type { ObjectStore } from "@destack/object/server";
import { type ObjectReconciliation, type ObjectServer, SYNCED } from "@destack/object";
import { Failure } from "@destack/error";
import { type Identifier, present } from "@destack/schema";
import { TaskGroup } from "@destack/environment";
import { now } from "@destack/db";
import type { Install } from "../distribution/index.ts";
import { UpdateError } from "../error/index.ts";
import type { StagedRelease } from "../install/installer.ts";
import { distribution, STAGE_CONTROLLER, type StageProgress } from "../object/index.ts";
import { RequestId } from "@destack/sync";

/** How often the distribution stages the feed's latest release: daily, Sparkle's default. */
const STAGE_INTERVAL_MILLISECONDS = 24 * 60 * 60 * 1000;

/** How often a download writes its progress: once a second, as a person reads it. */
const PROGRESS_INTERVAL_MILLISECONDS = 1000;

/** The distribution a machine hosts: its installed releases and the restart into a staged one. */
export interface DistributionHost {
    /** The installed distribution. */
    readonly distribution: Install;
    /** Hand activation to a process that outlives the machine. */
    readonly activate: () => void;
}

/** The distributions machines host, recorded in their devices. */
export const DistributionHost = {
    /** Record a host's distribution in its device once, as the device. */
    async record(
        objects: Pick<ObjectStore, "database" | "mutate" | "clock" | "as" | "environment">,
        device: Identifier<"device">,
        host: DistributionHost,
    ): Promise<void> {
        // read the device's recorded distribution
        const [row] = await objects.database
            .select()
            .from(distribution.table)
            .where(distribution.inScope(device));
        const context = objects.as(distribution, objects.clock.now());

        // create it with the running release, keeping a recorded one
        if (row === undefined) {
            const call = distribution.call("create", {
                ...distribution.in(device),
                installed: host.distribution.options.running.version,
            });
            await objects.mutate(context, {
                id: RequestId.create(objects.environment),
                calls: [call],
            });
        }
    },
};

/** Stage releases through the installed distribution, and hand activation to the host. */
export function distributionServer(
    host: DistributionHost | undefined,
): ObjectServer<typeof distribution> {
    return {
        methods: {
            stage: {
                handle: (context) => {
                    // leave the work to the controller, which no caller's deadline ends
                    requireHost(host);

                    return context.update({ checkStartedAt: context.now, progress: null });
                },
            },
            activate: {
                prepare: async () => {
                    // require a staged release
                    const staged = await requireHost(host).distribution.staged();
                    if (staged === undefined) {
                        throw UpdateError.of(
                            "RELEASE_NOT_FOUND",
                            "staged Destack release not found",
                        );
                    }

                    return staged.release.version;
                },
                handle: (context) =>
                    context.update({ staged: context.prepared, status: "activating" }),
                // restart into it once the activation is recorded
                confirm: async () => {
                    requireHost(host).activate();
                },
            },
        },
        // run a check begun, and begin one never made or once the last is a day old
        controllers:
            host === undefined
                ? []
                : [
                      {
                          name: STAGE_CONTROLLER,
                          when: { checkStartedAt: { isNotNull: true } },
                          reconcile: (reconciliation) => stage(host, reconciliation),
                      },
                      {
                          name: "first",
                          when: {
                              checkedAt: { isNull: true },
                              checkStartedAt: { isNull: true },
                          },
                          reconcile: begin,
                      },
                      {
                          name: "daily",
                          when: {
                              checkStartedAt: { isNull: true },
                              checkedAt: {
                                  lte: now.minus({ milliseconds: STAGE_INTERVAL_MILLISECONDS }),
                              },
                          },
                          reconcile: begin,
                      },
                  ],
    };
}

/** Begin a check of each due distribution. */
async function begin(reconciliation: ObjectReconciliation<typeof distribution>): Promise<void> {
    await reconciliation.mutate(
        reconciliation.rows.map((row) => distribution.call("stage", distribution.target(row))),
    );
}

/** Stage the latest release, writing what arrived to the distribution's row. */
async function stage(
    host: DistributionHost,
    { rows, signal, store, observe }: ObjectReconciliation<typeof distribution>,
): Promise<void> {
    // observe the progress each second while the download runs, which wakes no further check
    const row = present(rows[0], "the distribution of a check");
    let progress: StageProgress | undefined;
    const reporting = new TaskGroup();
    reporting.run(async (stopping) => {
        let written: StageProgress | undefined;
        while (!stopping.aborted) {
            await store.clock.sleep(PROGRESS_INTERVAL_MILLISECONDS, stopping);
            if (progress !== undefined && progress !== written) {
                written = progress;
                await observe(distribution, row, { fields: { progress } });
            }
        }
    });

    // stage the release, recording why it failed for who waits, before the controller tries again
    let staged: StagedRelease | undefined;
    try {
        staged = await host.distribution.stage({
            signal,
            onProgress: (next) => {
                progress = next;
            },
        });
    } catch (error) {
        await reporting.close();
        if (!signal.aborted) {
            const message = error instanceof Error ? error.message : String(error);
            const decision = {
                status: "false",
                reason: Failure.of(error).reason,
                message,
            } as const;
            await observe(distribution, row, { decision });
        }
        throw error;
    }
    await reporting.close();

    // record what is installed and staged now
    const installed = await host.distribution.installed();
    await observe(distribution, row, {
        decision: { status: "true", reason: SYNCED, message: "" },
        fields: {
            installed: installed.version,
            staged: staged?.release.version ?? null,
            status: staged === undefined ? "current" : "staged",
            checkStartedAt: null,
            progress: null,
            checkedAt: store.clock.now(),
        },
    });
}

/** Read the host's distribution. */
function requireHost(host: DistributionHost | undefined): DistributionHost {
    if (host === undefined) {
        throw UpdateError.of(
            "DEVELOPMENT_BUILD_BLOCKED",
            "cannot update: development builds cannot take published updates",
        );
    }

    return host;
}
