import { defineServer } from "@destack/object/server";
import { vaultProvider } from "./provider/index.ts";
import vaultPackage from "./package.ts";
import { secretServer, secretVersionServer, secretBindingKind } from "./server/secret.ts";
import { vaultServer } from "./server/vault.ts";

export * from "./server/index.ts";

/** The vault package's server: vaults, secrets, their provider and their bindable. */
export default defineServer(vaultPackage, {
    objects: { vault: vaultServer, secret: secretServer, version: secretVersionServer },
    providers: [vaultProvider],
    bindingKinds: [secretBindingKind],
});
