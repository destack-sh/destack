import type { ObjectServer } from "@destack/object";
import { present } from "@destack/schema";
import { InstallationRevision, installationRevision } from "@destack/installation/object";

/** Serve revisions, reusing the revision of the same digest. */
export const installationRevisionServer: ObjectServer<typeof installationRevision> = {
    methods: {
        create: async (call, next) => {
            // identify the revision by its installation and digest, reusing it once recorded
            const { digest } = call.input;
            const installationId = call.input.installation.id;
            const id = await InstallationRevision.id(
                installationId,
                digest,
                call.environment.crypto,
            );
            const [existing] = await call
                .read(installationRevision.table)
                .findMany({ where: { id } });

            // record a new one
            if (existing === undefined) {
                return await next(call.identify(id));
            }

            // return the one of the same build
            if (existing.build.id === call.input.build.id) {
                return existing;
            }

            // point it to the latest build of its image
            const update = installationRevision.call("update", {
                ...installationRevision.target(existing),
                build: call.input.build,
            });
            await call.mutate(call.self, [update]);

            // read it again
            const [updated] = await call
                .read(installationRevision.table)
                .findMany({ where: { id } });

            return present(updated, "the updated revision");
        },
    },
};
