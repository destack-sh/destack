import { principal } from "@destack/access";
import { implementPackage } from "@destack/object/server";
import { authorizationRequest } from "./object/authorization-request.ts";
import { connectionVault } from "./stack/vault.ts";
import connectionPackage from "./package.ts";
import { implementConnection } from "./server/connection.ts";
import { implementIntegration } from "./server/integration.ts";
import { Connection } from "./object/connection.ts";
import { integration } from "./object/integration.ts";
import { ConnectionCredential } from "./server/token.ts";

export * from "./server/index.ts";

/** The connection package's server: connections, integrations and other primaries' integrations. */
export default implementPackage(connectionPackage, (context) => {
    // source tokens as the installation into its bound vault, through the host's network and egress
    const tokens = new ConnectionCredential({
        consumer: principal.installation.reference(context.scope, context.installation),
        vault: context.resources.get(connectionVault).reference,
        fetch: (request) => context.fetch(request),
        at: (address) => context.at(address),
        connect: (address, packageId) => context.connect(address, packageId),
        environment: context.environment,
    });

    return {
        objects: [implementConnection(tokens), implementIntegration(tokens), authorizationRequest],
        follows: [integration],
        shapes: [Connection.shape()],
    };
});
