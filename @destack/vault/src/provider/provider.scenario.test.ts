import { Binding, installation } from "@destack/installation/object";
import { ids } from "@destack/machine/test";
import { expect, refusal, single, test } from "@destack/test";
import { vault } from "../object/index.ts";
import { CONSUMER, CREDENTIAL, CREDENTIALS, TestVault } from "../test/index.ts";
import { defineVault, VAULT_PROVIDER } from "../declare/index.ts";
import { VAULT_REFERENCE, vaultProvider } from "./provider.ts";

test("provide vaults to their applications", async () => {
    // install an application declaring its credentials vault, which the provider provisions
    const fixture = await TestVault.open();
    const provisioned = single(
        await fixture.space.database
            .select({ provider: vault.table.provider, reference: vault.table.reference })
            .from(vault.table),
    );

    // add a secret to its vault, and install another application with its own vault
    await fixture.createSecret(fixture.installed(fixture.installation));
    const built = await TestVault.build(
        CONSUMER,
        [defineVault({ name: CREDENTIALS }, { package: CONSUMER })],
        [],
        fixture.environment.crypto,
    );
    const otherInstallation = await fixture.space.install(built);
    const bindingOf = async (installationId: typeof otherInstallation) =>
        single(
            await Binding.targeted(
                fixture.space.database.snapshot(),
                fixture.space.id,
                installationId,
            ),
        );
    const strayBinding = await bindingOf(otherInstallation);

    // connect the application to its own vault and to the other application's, as its server in process
    const store = fixture.space.store();
    const row = single(
        await fixture.space.database
            .snapshot()
            .read(installation.table)
            .findMany({ where: { id: fixture.installation } }),
    );
    const own = await vaultProvider.connect(store, row, await bindingOf(fixture.installation));
    const stray = await vaultProvider.connect(store, row, strayBinding);
    const read = await own.read("first");

    expect({
        provisioned,
        reference: own.reference,
        read: [read.version, read.value],
        refused: await refusal(stray.read("first")),
    }).toEqual({
        provisioned: { provider: VAULT_PROVIDER, reference: VAULT_REFERENCE },
        // read the secret of its own vault, and find no vault of the other's, which it may not see
        reference: vault.reference(ids.space, await fixture.vault()),
        read: [1, CREDENTIAL],
        refused: ["NOT_FOUND", "OBJECT_NOT_FOUND", `vault '${strayBinding.target}' not found`],
    });
});
