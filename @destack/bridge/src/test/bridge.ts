import type { Crypto } from "@destack/environment";
import { defineServer } from "@destack/object/server";
import { testBuild } from "@destack/object/test";
import { PackageVersion } from "@destack/package";
import { type BuildReader, MemoryBuild } from "@destack/package/manifest";
import { nth } from "@destack/schema";
import {
    COLLECTION_KIND,
    type CollectionRecord,
    type CollectionType,
    defineCollection,
    SOURCE_KIND,
    SourceDescription,
} from "../declare/index.ts";
import bridgePackage from "../package.ts";
import type { RecordType } from "../record/index.ts";
import { controlSource } from "../server/control.ts";
import { Provider } from "../server/provider.ts";
import { SourceWebhook } from "../server/webhook.ts";
import recordHandler from "../object/record.handler.ts";
import sourceHandler from "../object/source.handler.ts";
import { sourceServer } from "../server/source.ts";

/** The package of the provider. */
const PROVIDER = {
    package: PackageVersion.parse({
        id: "package-019f5530-8000-7000-8000-0000000000e9",
        name: "@example/provider",
        version: "2026.10.0",
    }),
};

/** A bridge to a provider that lists the records of a test. */
export class TestBridge {
    /** The collection of public addresses. */
    readonly collection: CollectionType;
    /** The records at the provider. */
    records: CollectionRecord[] = [];

    /** Create a bridge for a type of records. */
    constructor(record: RecordType) {
        this.collection = defineCollection(
            { name: "public", record },
            (method) => ({ list: method.list() }),
            PROVIDER,
        );
    }

    /** Build the package of the provider. */
    async build(crypto: Crypto): Promise<BuildReader> {
        const { name, description } = this.collection;
        const declared = { ...COLLECTION_KIND.identity, name, description };

        return await MemoryBuild.of(PROVIDER.package, [declared], crypto);
    }

    /** Serve the bridge package, which lists the records for every address. */
    async package(crypto: Crypto) {
        const { list } = this.collection.handle({
            list: async () =>
                await Promise.resolve({
                    root: null,
                    records: this.records,
                    gone: "unseen",
                    refusals: [],
                    cursor: null,
                    isCreatable: false,
                    hasMore: false,
                    interval: null,
                }),
        });

        return {
            handle: bridgePackage,
            build: await testBuild(bridgePackage, crypto),
            server: defineServer(bridgePackage, (context) => {
                const { environment } = context;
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
                            webhook,
                            lease: async (...given) => await Provider.lease(...given),
                            run: async (_packageId, _reference, input) =>
                                await list(nth(input, 0), async () => await Promise.resolve(null)),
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
            }),
            connectors: [],
            providers: [],
        };
    }
}
