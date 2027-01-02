import type { RunImport } from "@destack/object/workload";
import type { Crypto } from "@destack/environment";
import { defineServer } from "@destack/object/server";
import { testBuild } from "@destack/object/test";
import { PackageVersion } from "@destack/package";
import { type BuildReader, MemoryBuild } from "@destack/package/manifest";
import { type JsonObject, type JsonValue, nth, present } from "@destack/schema";
import {
    type Busy,
    COLLECTION_KIND,
    type CollectionAccount,
    type CollectionRecord,
    type CollectionType,
    type CreateInput,
    defineCollection,
    type Missing,
    type ReadInput,
    type Download,
    SOURCE_KIND,
    SourceDescription,
    type Write,
} from "../declare/index.ts";
import bridgePackage from "../package.ts";
import type { RecordType } from "../record/index.ts";
import { controlSource } from "../server/control.ts";
import { recordServer } from "../server/load.ts";
import { Provider, type ProviderEnvironment } from "../server/provider.ts";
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

/** A bridge to a provider that lists and creates the records of a test. */
export class TestBridge {
    /** The types of records, parents first. */
    readonly #types: readonly RecordType[];
    /** The types of records that the provider creates. */
    creates: readonly RecordType[] = [];
    /** The records at the provider. */
    records: CollectionRecord[] = [];
    /** The deleted records, absent without `delete`. */
    trash: CollectionRecord[] | undefined;
    /** Answer a creation and the included values, with the record by default. */
    create: (record: CollectionRecord, included: readonly JsonObject[]) => Busy | Write = (
        record,
    ) => ({ kind: "written", record });

    /** Find a file of a record, absent without `read`. */
    read: ((input: ReadInput) => Missing | Download) | undefined;

    /** The account whose client reports changes, absent for public addresses. */
    account: CollectionAccount | undefined;
    /** What received the reports of each watch. */
    readonly watches: string[] = [];

    /** Create a bridge for its types of records, parents first. */
    constructor(...records: readonly RecordType[]) {
        this.#types = records;
    }

    /** The collection of public addresses. */
    get collection(): CollectionType {
        const { account, creates, read, trash } = this;

        return defineCollection(
            {
                name: "public",
                records: this.#types,
                ...(account === undefined ? {} : { account, paths: ["/watch"] }),
            },
            (method) => ({
                list: method.list(),
                ...(account === undefined ? {} : { watch: method.watch({ by: "client" }) }),
                ...(read === undefined ? {} : { read: method.read() }),
                ...(creates.length === 0
                    ? {}
                    : { create: method.create({ records: creates, included: { size: 10_000 } }) }),
                ...(trash === undefined
                    ? {}
                    : { delete: method.delete(), restore: method.restore() }),
            }),
            PROVIDER,
        );
    }

    /** Create a record. */
    async #create({ key, parent, values, included = [] }: CreateInput): Promise<Busy | Write> {
        // answer the creation
        const { reference } = nth(this.creates, 0);
        const record: CollectionRecord = {
            type: reference,
            key,
            parent,
            values,
            version: null,
            createdAt: null,
            updatedAt: null,
            fields: null,
            isDeletable: true,
            deletedInside: "unknown",
            creation: key,
        };
        const answer = this.create(record, included);

        // add the record to the list
        if (answer.kind === "written") {
            this.records.push(...(answer.parents ?? []));
            this.records.push(...(answer.record === null ? [] : [answer.record]));
        }

        return await Promise.resolve(answer);
    }

    /** Move a record and its children to another list. */
    static #move(key: string, from: CollectionRecord[], to: CollectionRecord[]): Write {
        // find the record and its children
        const moved = from.filter((each) => each.key === key || each.parent?.key === key);
        to.push(...moved);
        from.splice(0, from.length, ...from.filter((each) => !moved.includes(each)));

        return { kind: "written", record: to.find((each) => each.key === key) ?? null };
    }

    /** Build the package of the provider. */
    async build(crypto: Crypto): Promise<BuildReader> {
        const { name, description } = this.collection;
        const declared = { ...COLLECTION_KIND.identity, name, description };

        return await MemoryBuild.of(PROVIDER.package, [declared], crypto);
    }

    /** Serve the bridge package, which lists the records for every address. */
    async package(crypto: Crypto) {
        const { read, trash } = this;
        const handle = this.collection.handle({
            list: async () =>
                await Promise.resolve({
                    records: this.records,
                    deleted: "unlisted",
                    next: { kind: "later", cursor: null },
                    isCreatable: this.creates.length > 0,
                }),
            ...(this.account === undefined
                ? {}
                : {
                      watch: async ({ receiver }) => {
                          this.watches.push(receiver);

                          return await Promise.resolve({
                              state: {},
                              endsAt: Number.MAX_SAFE_INTEGER,
                          });
                      },
                  }),
            ...(read === undefined
                ? {}
                : { read: async (input) => await Promise.resolve(read(input)) }),
            ...(this.creates.length === 0
                ? {}
                : { create: async (input) => await this.#create(input) }),
            ...(trash === undefined
                ? {}
                : {
                      delete: async ({ key }) => {
                          TestBridge.#move(key, this.records, trash);

                          return await Promise.resolve({ kind: "written", record: null });
                      },
                      restore: async ({ key }) =>
                          await Promise.resolve(TestBridge.#move(key, trash, this.records)),
                  }),
        });

        return {
            handle: bridgePackage,
            build: await testBuild(bridgePackage, crypto),
            server: defineServer(bridgePackage, (context) => {
                // answer for the providers
                const { environment } = context;
                const webhook = new SourceWebhook(context);
                const providers: ProviderEnvironment = {
                    network: environment.network,
                    clock: environment.clock,
                    crypto: environment.crypto,
                    telemetry: environment.telemetry,
                    webhook,
                    lease: async (...given) => await Provider.lease(...given),
                    report: async (...given) => await Provider.report(...given),
                    run: async (_packageId, _reference, input, imports) =>
                        await handle(nth(input, 0), answerOf(imports)),
                };

                return {
                    mounts: { webhooks: webhook.fetch },
                    handlers: [recordHandler, sourceHandler],
                    objects: {
                        record: recordServer(providers),
                        source: sourceServer(providers),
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

/** Answer the requests of a bridge in memory. */
function answerOf(imports: Readonly<Record<string, RunImport>>) {
    return async (name: string, input: JsonObject): Promise<JsonValue> => {
        const { signal } = new AbortController();
        const answer = await present(imports[name], `the import ${name}`)(input, signal);

        return answer instanceof Response ? null : answer;
    };
}
