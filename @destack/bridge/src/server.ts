import { defineServer } from "@destack/object/server";
import { present } from "@destack/schema";
import { SOURCE_KIND, SourceDescription } from "./declare/index.ts";
import bridgePackage from "./package.ts";
import { controlSource } from "./server/control.ts";
import { recordServer } from "./server/record.ts";
import { Provider } from "./server/provider.ts";
import { sourceServer } from "./server/source.ts";

export * from "./server/index.ts";

/** The server of the bridge package. */
export default defineServer(bridgePackage, ({ environment, run }) => ({
    objects: {
        source: sourceServer({
            network: environment.network,
            clock: environment.clock,
            crypto: environment.crypto,
            telemetry: environment.telemetry,
            lease: async (...given) => await Provider.lease(...given),
            run: present(run, "the runs of a space's store"),
        }),
        record: recordServer,
    },
    kinds: [
        {
            kind: SOURCE_KIND,
            controllers: (store, description) =>
                controlSource(store, SourceDescription.parse(description)),
        },
    ],
}));
