import { defineServer } from "@destack/object/server";
import { present } from "@destack/schema";
import { SOURCE_KIND, SourceDescription } from "./declare/index.ts";
import bridgePackage from "./package.ts";
import { controlSource, sourceRecordServer } from "./server/record.ts";
import { leaseAccount, sourceServer } from "./server/source.ts";

export * from "./server/index.ts";

/** The bridge package's server: the sources of a space, read through the bridges it runs. */
export default defineServer(bridgePackage, ({ environment, run }) => ({
    objects: {
        source: sourceServer({
            network: environment.network,
            clock: environment.clock,
            crypto: environment.crypto,
            lease: leaseAccount,
            run: present(run, "the runs of a space's store"),
        }),
        sourceRecord: sourceRecordServer,
    },
    kinds: [
        {
            kind: SOURCE_KIND,
            controllers: (store, description) =>
                controlSource(store, SourceDescription.parse(description)),
        },
    ],
}));
