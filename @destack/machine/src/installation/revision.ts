import { InstallationRevision, installationRevision } from "@destack/installation/object";

/** Implement revisions, reusing the revision of the same digest. */
export function implementInstallationRevision() {
    return installationRevision.implement({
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

                return existing ?? (await next(call.identify(id)));
            },
        },
    });
}
