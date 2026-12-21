import { t } from "@destack/locale";
import { definePackage } from "@destack/object";
import { VaultError } from "./error/error.ts";
import { secret, secretVersion, vault } from "./object/index.ts";

/** The vault package, which machines serve and clients call. */
export default definePackage({
    title: t.context("title")`Vault`,
    description: t`Store secrets as encrypted versions and rotate them without redeploying.`,
    icon: "app/passwords",
    color: "gray",
    objects: [vault, secret, secretVersion],
    errors: VaultError,
    capabilities: [
        {
            name: "main",
            reason: t`Set up vaults for this space`,
            on: "install",
            grants: {
                space: {
                    // provision the space's vaults as their provider, observing each one ready
                    space: [vault.permission("control")],
                },
            },
        },
    ],
});
