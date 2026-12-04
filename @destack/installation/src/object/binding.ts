import { installation } from "./installation.ts";
import type { Snapshot } from "@destack/db/database";
import { PackageId } from "@destack/package";
import { type Identifier, present, schema } from "@destack/schema";
import { Deployment, deployment } from "./deployment.ts";
import { type InstallationRevision, installationRevision } from "./revision.ts";
import type {} from "@destack/package/import-meta";
import { InstallationError } from "../error/index.ts";

/** One declaration of a revision bound to a target at the version it runs with. */
export const Binding = Object.assign(
    schema.object({
        /** The package declaring the need. */
        packageId: PackageId,
        /** The declaration name within the package. */
        name: schema.string().min(1),
        /** The bound object's id here, or the installation's name in the target space. */
        target: schema.string().min(1),
        /** The other space of the target installation, null for this space. */
        targetSpaceId: schema.identifier("space").nullable(),
        /** The target's version or generation the revision runs with, null in another space. */
        version: schema.number().int().positive().nullable(),
    }),
    {
        /** List the bindings of an installation's targeted revision, none before it targets one. */
        async targeted(
            reader: Pick<Snapshot, "read">,
            scope: Identifier<"space">,
            installationId: Identifier<"installation">,
        ): Promise<Binding[]> {
            const row = await reader
                .read(installation.table)
                .findFirst({ where: { scope, id: installationId } });
            const revision =
                row?.targetRevision === null || row === undefined
                    ? undefined
                    : await reader
                          .read(installationRevision.table)
                          .findFirst({ where: { id: row.targetRevision.id } });

            return revision === undefined ? [] : revision.bindings;
        },

        /** List the installations whose targeted revision binds a target of a space. */
        async binders(
            reader: Pick<Snapshot, "read">,
            scope: Identifier<"space">,
            id: string,
        ): Promise<Identifier<"installation">[]> {
            // read the space's targeted revisions of live installations, and take the ones binding the target here
            const ids = await targetedRevisions(reader, scope);
            const revisions = await reader
                .read(installationRevision.table)
                .findMany({ where: { id: { in: ids } } });

            return revisions
                .filter((revision) =>
                    revision.bindings.some(
                        (bound) => bound.targetSpaceId === null && bound.target === id,
                    ),
                )
                .map((revision) => revision.installation.id);
        },

        /** Refuse destroying a target's version while a live deployment's revision runs with it. */
        async requireReleased(
            reader: Pick<Snapshot, "read">,
            target: {
                readonly type: string;
                readonly scope: string;
                readonly id: string;
                readonly version: number;
            },
        ): Promise<void> {
            // leave a target outside spaces, which no revision binds
            const parsed = schema.identifier("space").safeParse(target.scope);
            if (!parsed.success) {
                return;
            }

            // refuse a version a live deployment's revision runs with
            const running = await liveRevision(reader, parsed.data, target.id, target.version);
            if (running !== undefined) {
                const name = await installationName(reader, running);
                throw InstallationError.of(
                    "BINDING_BLOCKED",
                    `cannot change ${target.type} version '${target.version}': bound by '${name}'`,
                );
            }
        },

        /** Refuse removing a target while a current revision binds it. */
        async requireUnbound(
            reader: Pick<Snapshot, "read">,
            target: { readonly scope: string; readonly id: string },
        ): Promise<void> {
            // leave a target outside spaces, which no installation binds
            const parsed = schema.identifier("space").safeParse(target.scope);
            if (!parsed.success) {
                return;
            }

            // refuse a target bound by a revision an installation targets or a live deployment runs
            const bound = await liveRevision(reader, parsed.data, target.id, undefined);
            if (bound !== undefined) {
                const name = await installationName(reader, bound);
                throw InstallationError.of(
                    "BINDING_BLOCKED",
                    `cannot remove '${target.id}': in use, bound by '${name}'`,
                );
            }
        },
    },
);
/** One declaration of a revision bound to a target at a version. */
export type Binding = schema.Infer<typeof Binding>;

/** Read the name of the installation a revision belongs to. */
async function installationName(
    reader: Pick<Snapshot, "read">,
    revision: Pick<InstallationRevision, "installation">,
): Promise<string> {
    const installed = await reader
        .read(installation.table)
        .findFirst({ where: { id: revision.installation.id } });

    return present(installed?.name, `the name of installation ${revision.installation.id}`);
}

/** Read a current revision of a space binding a target, at a version when given. */
async function liveRevision(
    reader: Pick<Snapshot, "read">,
    scope: Identifier<"space">,
    id: string,
    version: number | undefined,
): Promise<InstallationRevision | undefined> {
    // read the revisions live installations target and the live deployments run
    const targeted = await targetedRevisions(reader, scope);
    const live = await reader
        .read(deployment.table)
        .findMany({ where: { ...Deployment.live(), scope } });
    const current = [
        ...(version === undefined ? targeted : []),
        ...live.map((row) => row.installationRevision.id),
    ];
    const revisions = await reader
        .read(installationRevision.table)
        .findMany({ where: { id: { in: [...new Set(current)] } } });

    // take one binding the target at the version
    const binding = revisions.find((revision) =>
        revision.bindings.some(
            (bound) =>
                bound.targetSpaceId === null &&
                bound.target === id &&
                (version === undefined || bound.version === version),
        ),
    );

    return binding;
}

/** List the revisions a space's live installations target. */
async function targetedRevisions(
    reader: Pick<Snapshot, "read">,
    scope: Identifier<"space">,
): Promise<Identifier<"installation-revision">[]> {
    // read the revisions the live installations target
    const installed = await reader
        .read(installation.table)
        .findMany({ where: { scope, deletedAt: { isNull: true } } });

    return installed.flatMap((row) => (row.targetRevision === null ? [] : [row.targetRevision.id]));
}
