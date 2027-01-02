import { user } from "@destack/account/object";
import { defineMount, definePackage } from "@destack/object";
import { ConnectionError } from "./error/error.ts";
import {
    authorizationRequest,
    connection,
    integration,
    loan,
    receiver,
    watch,
} from "./object/index.ts";
import { connectionVault } from "./stack/vault.ts";
import { t } from "@destack/locale";

/** The name connection installs under in every space, as other installations address it. */
export const CONNECTION_INSTALLATION = "connection";

/** The capability through which connections reach the services they sign in to. */
const LEND_CAPABILITY = "lend";

/** The handle spaces serve connections to external accounts through, and clients call them by. */
export default definePackage({
    title: t.context("title")`Connections`,
    description: t`Connect external accounts once, and call their APIs with credentials in a vault.`,
    icon: "plug",
    color: "blue",
    objects: [integration, connection, authorizationRequest, loan, receiver, watch],
    mounts: [defineMount({ name: "webhooks", path: "/webhooks" })],
    // the vault the connections keep their credentials in
    resources: [connectionVault],
    capabilities: [
        {
            name: LEND_CAPABILITY,
            reason: t`Use the services you connect for your apps`,
            on: "install",
            sandbox: { network: { connect: ["*"] } },
            // ask whether a person who lends an account is in the borrower's space
            grants: { space: { universe: [user.permission("contact")] } },
        },
    ],
    errors: ConnectionError,
});
