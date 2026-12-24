import { defineServer } from "@destack/object/server";
import { present } from "@destack/schema";
import bridgePackage from "./package.ts";
import { sourceServer } from "./server/source.ts";

export * from "./server/index.ts";

/** The bridge package's server: the sources of a space, read through the bridges it runs. */
export default defineServer(bridgePackage, ({ environment, run }) => ({
    objects: {
        source: sourceServer({
            network: environment.network,
            clock: environment.clock,
            run: present(run, "the runs of a space's store"),
        }),
    },
}));
