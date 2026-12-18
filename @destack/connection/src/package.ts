import { definePackage } from "@destack/object";
import { ConnectionError } from "./error/error.ts";
import { authorizationRequest, connection, integration } from "./object/index.ts";
import { connectionVault } from "./stack/vault.ts";
import { t } from "@destack/locale";

/** The name connection installs under in every space, as other installations address it. */
export const CONNECTION_INSTALLATION = "connection";

/** The capability through which connections reach the services they sign in to. */
const LEND_CAPABILITY = "lend";

/** The handle spaces serve connections to external accounts through, and clients call them by. */
export default definePackage({
    title: t.context("title")`Connections`,
    description: t`Connect external accounts once, and call their APIs with credentials kept in a vault.`,
    icon: "app/connection",
    color: "cyan",
    objects: [integration, connection, authorizationRequest],
    // the vault the connections keep their credentials in
    resources: [connectionVault],
    capabilities: [
        {
            name: LEND_CAPABILITY,
            reason: t`Sign in to the services you connect and call them for your installations`,
            on: "install",
            sandbox: { network: { connect: ["*"] } },
        },
    ],
    errors: ConnectionError,
});
