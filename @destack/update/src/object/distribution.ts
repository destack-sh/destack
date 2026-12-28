import type { SelectRecord } from "@destack/db";
import { contained, principal } from "@destack/access";
import { argument, plural, t } from "@destack/locale";
import { controlled, defineAction, defineObject, device, field, selected } from "@destack/object";
import { schema, Version } from "@destack/schema";

/** Whether the last check staged what the feed has. */
export const STAGED_CONDITION = "staged";

/** The machine's controller checking the feed and staging its release. */
export const STAGE_CONTROLLER = "stage";

/** How much of a release arrived. */
export const StageProgress = schema.object({
    /** The bytes that arrived. */
    received: schema.number().int().nonnegative(),
    /** The bytes of the release's files. */
    total: schema.number().int().nonnegative(),
});
/** How much of a release arrived. */
export type StageProgress = schema.Infer<typeof StageProgress>;

/** This computer's Destack distribution: its installed release and the one staged. */
export const distribution = defineObject(
    {
        name: "distribution",
        plural: "distributions",
        title: t`${plural(argument("count"), { one: "distribution", other: "distributions" })}`,
        scope: device,
        fields: {
            /** The installed release's version. */
            installed: field.string(Version),
            /** The version of the release staged for activation, absent while none newer is. */
            staged: field.string(Version).optional(),
            /** Whether the release is current, a newer one is staged, or the restart runs. */
            status: field.enum(["current", "staged", "activating"]).default("current"),
            /** When the running check of the feed was asked for, absent while none runs. */
            checkStartedAt: field.time().optional(),
            /** How much of the running check's release arrived, absent before its download. */
            progress: field.json(StageProgress).optional(),
            /** When the feed was last checked. */
            checkedAt: field.time().optional(),
        },
        access: {
            permissions: {
                read: contained(principal.device),
                write: contained(principal.device),
            },
        },
        traits: [
            controlled({
                conditions: {
                    [STAGED_CONDITION]: {
                        controller: STAGE_CONTROLLER,
                        title: t.context("label")`Update`,
                        reasons: {
                            REPOSITORY_UNREACHABLE: t`Cannot reach the update server.`,
                            VERIFICATION_BROKEN: t`The update could not be verified.`,
                        },
                    },
                },
            }),
        ],
    },
    (method) => ({
        create: method.create({ visibility: "package" }),
        /** Begin to download and verify the feed's latest release, which the machine does. */
        stage: method.mutation({
            title: t.context("action")`Stage`,
            isHidden: true,
            success: t`Checking for updates`,
            failure: t`Could not check for updates`,
            permission: "write",
        }),
        /** Restart the distribution into the staged release. */
        activate: method.mutation({
            title: t.context("action")`Activate`,
            isHidden: true,
            success: t.context("label")`Update installed`,
            failure: t`Could not install the update`,
            permission: "write",
            prepared: Version,
        }),
    }),
);

/** The action staging the newest release of a current distribution, when one is newer. */
export const checkForUpdates = defineAction({
    name: "distribution.checkForUpdates",
    title: t`Check for Updates…`,
    icon: "refresh-cw",
    input: { distributions: selected(distribution, { status: "current" }) },
    call: ({ distributions }) => distributions.prepare("stage", {}),
});

/** The action restarting a distribution into the release it staged. */
export const restartToUpdate = defineAction({
    name: "distribution.restartToUpdate",
    title: t`Restart to Update`,
    icon: "rotate-cw",
    input: { distributions: selected(distribution, { status: "staged" }) },
    call: ({ distributions }) => distributions.prepare("activate", {}),
});

/** A distribution as its table stores it. */
export type DistributionRow = SelectRecord<typeof distribution.table>;

/** The checks of a distribution. */
export const Distribution = {
    /** Read why the last try of a running check failed, absent before one did. */
    failure(
        row: Pick<DistributionRow, "checkStartedAt" | "generation" | "conditions">,
    ): string | undefined {
        const decided = row.conditions[STAGED_CONDITION];
        const isFailed =
            row.checkStartedAt !== null &&
            decided?.status === "false" &&
            decided.observedGeneration === row.generation;

        return isFailed ? decided.message : undefined;
    },
};
