import { defineServer } from "@destack/object/server";
import { present } from "@destack/schema";
import { SOURCE_KIND, SourceDescription } from "./declare/index.ts";
import recordHandler from "./object/record.handler.ts";
import sourceHandler from "./object/source.handler.ts";
import bridgePackage from "./package.ts";
import { controlSource } from "./server/control.ts";
import { Provider } from "./server/provider.ts";
import { SourceWebhook } from "./server/webhook.ts";
import { sourceServer } from "./server/source.ts";

export * from "./server/index.ts";

/** The server of the bridge package. */
export default defineServer(bridgePackage, (context) => {
    const { environment, run } = context;
    const webhook = new SourceWebhook(context);

    return {
        mounts: { webhooks: webhook.fetch },
        handlers: [recordHandler, sourceHandler],
        objects: {
            source: sourceServer({
                network: environment.network,
                clock: environment.clock,
                crypto: environment.crypto,
                telemetry: environment.telemetry,
                lease: async (...given) => await Provider.lease(...given),
                run: present(run, "the runs of a space's store"),
                webhook,
            }),
        },
        kinds: [
            {
                kind: SOURCE_KIND,
                controllers: (store, description) =>
                    controlSource(store, SourceDescription.parse(description)),
            },
        ],
    };
});
