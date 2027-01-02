import { principal } from "@destack/access";
import { defineServer } from "@destack/object/server";
import { Scope } from "@destack/sync";
import { connectionVault } from "./stack/vault.ts";
import connectionPackage from "./package.ts";
import { connectionServer } from "./server/connection.ts";
import { integrationServer } from "./server/integration.ts";
import { loanServer } from "./server/loan.ts";
import { Connection } from "./object/connection.ts";
import { integration } from "./object/integration.ts";
import { receiverServer } from "./server/receiver.ts";
import { ConnectionCredential } from "./server/token.ts";
import { watchServer } from "./server/watch.ts";
import { IntegrationWebhookServer } from "./server/webhook.ts";

export * from "./server/index.ts";

/** The connection package's server: connections, integrations and other primaries' integrations. */
export default defineServer(connectionPackage, (context) => {
    // source tokens as the installation into its bound vault, through the host's network and egress
    const reports = new IntegrationWebhookServer(context);
    const tokens = new ConnectionCredential({
        space: principal.space.reference(Scope.universe.id, context.scope),
        consumer: principal.installation.reference(context.scope, context.installation),
        vault: context.resources.get(connectionVault).reference,
        fetch: (request) => context.fetch(request),
        connect: (address, packageId) => context.connect(address, packageId),
        reports,
        environment: context.environment,
    });

    return {
        mounts: { webhooks: reports.fetch },
        objects: {
            connection: connectionServer(tokens),
            integration: integrationServer(tokens),
            loan: loanServer(tokens),
            receiver: receiverServer(tokens),
            watch: watchServer(tokens),
        },
        follows: [integration],
        shapes: [Connection.shape()],
    };
});
