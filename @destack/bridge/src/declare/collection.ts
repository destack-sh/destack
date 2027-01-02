import type { Webhook } from "@destack/object";
import { defineKind, ModuleMetadata, PackageVersion } from "@destack/package";
import { type Declaration, DeclarationReference } from "@destack/package/declare";
import { Duration, type JsonObject, JsonValue, schema } from "@destack/schema";
import { RecordFile } from "../record/file.ts";
import { RecordKey, type RecordType } from "../record/record.ts";
import { BusyError, ProviderClient } from "./provider.ts";

/** A record in a listing. */
export const CollectionRecord = schema.object({
    /** The type of the record. */
    type: DeclarationReference,
    /** The provider's stable identifier. */
    key: schema.string().min(1),
    /** The parent record, null at the top. */
    parent: RecordKey.nullable(),
    /** The values, where a missing value means unknown. */
    values: schema.jsonObject(),
    /** The provider's version, such as an etag, null for none. */
    version: schema.string().min(1).nullable(),
    /** The time of the creation in UTC epoch milliseconds, null for unknown. */
    createdAt: schema.number().int().nullable().default(null),
    /** The time of the last change in UTC epoch milliseconds, null for unknown. */
    updatedAt: schema.number().int().nullable(),
    /** The fields that the person may change, null for all. */
    fields: schema.array(schema.string().min(1)).nullable(),
    /** Whether the person may delete the record. */
    isDeletable: schema.boolean(),
    /** Which records directly inside are deleted: those that the page lacks, or unknown. */
    deletedInside: schema.enum(["unlisted", "unknown"]).default("unknown"),
    /** The key given to `create`, null where the record has that key or was made elsewhere. */
    creation: schema.string().min(1).nullable().default(null),
});
/** A record in a listing. */
export type CollectionRecord = schema.Infer<typeof CollectionRecord>;

/** A record that the collection cannot describe. */
export const Unreadable = schema.object({
    /** The key of the record, null for none. */
    key: schema.string().min(1).nullable(),
    /** The title, empty for none. */
    title: schema.string(),
    /** The reason for the app's developer, which people do not read. */
    reason: schema.string().min(1),
});
/** A record that the collection cannot describe. */
export type Unreadable = schema.Infer<typeof Unreadable>;

/** Where a listing continues. */
export const ListingNext = schema.discriminatedUnion("kind", [
    schema.object({
        /** Another page follows at once. */
        kind: schema.literal("page"),
        /** The cursor of the page. */
        cursor: schema.string(),
    }),
    schema.object({
        /** The listing is complete, and a later one reads what changed since. */
        kind: schema.literal("later"),
        /** The cursor of the later listing, null for a full one. */
        cursor: schema.string().nullable(),
    }),
]);
/** Where a listing continues. */
export type ListingNext = schema.Infer<typeof ListingNext>;

/** The answer of `list`. */
export const Listing = schema.object({
    /** The values of the calendar or list itself, null for none. */
    root: schema.jsonObject().nullable().default(null),
    /** The new and changed records. */
    records: schema.array(CollectionRecord),
    /**
     * The keys of deleted records, or a word for the whole listing.
     *
     * - "unlisted": every record that no page has is deleted.
     * - "unknown": the provider does not report deletions.
     */
    deleted: schema.union([
        schema.array(schema.string().min(1)),
        schema.enum(["unlisted", "unknown"]),
    ]),
    /** The records that the collection cannot describe. */
    unreadable: schema.array(Unreadable).default([]),
    /** Whether the person may create records. */
    isCreatable: schema.boolean().default(false),
    /** Where the listing continues. */
    next: ListingNext,
    /** The milliseconds until the next listing, null for the default. */
    interval: schema.number().int().positive().nullable().default(null),
});
/** The answer of `list`. */
export type Listing = schema.Infer<typeof Listing>;

/** The answer of a busy provider, for example over its limit. */
export const Busy = schema.object({
    kind: schema.literal("busy"),
    /** The milliseconds to wait, absent for the default. */
    wait: schema.number().int().positive().exactOptional(),
});
/** The answer of a busy provider. */
export type Busy = schema.Infer<typeof Busy>;

/** The answer of `list` to an expired cursor. */
export const Expired = schema.object({ kind: schema.literal("expired") });
/** The answer of `list` to an expired cursor. */
export type Expired = schema.Infer<typeof Expired>;

/** The input of `list`. */
export const ListInput = schema.object({
    /** The address of the calendar or list. */
    address: schema.string().min(1),
    /** The cursor, null for a full listing. */
    cursor: schema.string().nullable(),
    /** The values of the object, such as a calendar's time zone. */
    values: schema.jsonObject(),
});
/** The input of `list`. */
export type ListInput = schema.Infer<typeof ListInput>;

/** The input of `create`. */
export const CreateInput = schema.object({
    /** The address of the calendar or list. */
    address: schema.string().min(1),
    /** The key of the new record, a stable hexadecimal digest. */
    key: schema.string().min(1),
    /** The parent record, null at the top. */
    parent: RecordKey.nullable(),
    /** The values. */
    values: schema.jsonObject(),
    /** The files of the object, in the first step of a collection that declares `files`. */
    files: schema.array(RecordFile),
    /** The values of the included records, the nearest first, absent for none. */
    included: schema.array(schema.jsonObject()).min(1).exactOptional(),
    /** The progress of the last step, absent in the first step. */
    progress: schema.jsonObject().exactOptional(),
});
/** The input of `create`. */
export type CreateInput = schema.Infer<typeof CreateInput>;

/** The input of `update`. */
export const UpdateInput = schema.object({
    /** The address of the calendar or list. */
    address: schema.string().min(1),
    /** The key of the record. */
    key: schema.string().min(1),
    /** The changed values. */
    values: schema.jsonObject(),
    /** The version to replace, null for none. */
    version: schema.string().min(1).nullable(),
});
/** The input of `update`. */
export type UpdateInput = schema.Infer<typeof UpdateInput>;

/** The input of `delete`. */
export const DeleteInput = UpdateInput.omit({ values: true });
/** The input of `delete`. */
export type DeleteInput = schema.Infer<typeof DeleteInput>;

/** The input of `restore`. */
export const RestoreInput = DeleteInput.omit({ version: true });
/** The input of `restore`. */
export type RestoreInput = schema.Infer<typeof RestoreInput>;

/** The input of `read`. */
export const ReadInput = schema.object({
    /** The address of the calendar or list. */
    address: schema.string().min(1),
    /** The key of the record. */
    key: schema.string().min(1),
    /** The key of the file in the record. */
    file: schema.string().min(1),
});
/** The input of `read`. */
export type ReadInput = schema.Infer<typeof ReadInput>;

/** The answer of `read`: where the bytes of a file are. */
export const Download = schema.object({
    kind: schema.literal("file"),
    /** The name. */
    name: schema.string().min(1),
    /** The media type. */
    type: schema.string().min(1),
    /** The size in bytes. */
    size: schema.number().int().nonnegative(),
    /** The path below the API, or below the public address. */
    path: schema.string(),
    /** The JSON property that has the bytes in base64url, null for an answer of plain bytes. */
    property: schema.string().min(1).nullable(),
});
/** The answer of `read`: where the bytes of a file are. */
export type Download = schema.Infer<typeof Download>;

/** The answer of `read` for a file that the provider does not have. */
export const Missing = schema.object({ kind: schema.literal("missing") });
/** The answer of `read` for a file that the provider does not have. */
export type Missing = schema.Infer<typeof Missing>;

/** What a watch needs to end at the provider, such as the identifier of a channel. */
const WatchState = schema.jsonObject();

/** The input of `watch`. */
export const WatchInput = schema.object({
    /** The address of the calendar or list. */
    address: schema.string().min(1),
    /** The identifier of the new watch, unique for the provider. */
    id: schema.string().min(1),
    /** What receives the reports: a URL, or the target of the integration. */
    receiver: schema.string().min(1),
    /** The secret that the provider sends back. */
    token: schema.string().min(1),
});
/** The input of `watch`. */
export type WatchInput = schema.Infer<typeof WatchInput>;

/** The input of `unwatch`. */
export const UnwatchInput = schema.object({
    /** The address of the calendar or list. */
    address: schema.string().min(1),
    /** The state of the watch. */
    state: WatchState,
});
/** The input of `unwatch`. */
export type UnwatchInput = schema.Infer<typeof UnwatchInput>;

/** The answer of `watch`. */
export const Watch = schema.object({
    /** What `unwatch` needs. */
    state: WatchState,
    /** The time when the provider ends the watch, in UTC epoch milliseconds. */
    endsAt: schema.number().int(),
});
/** The answer of `watch`. */
export type Watch = schema.Infer<typeof Watch>;

/** The answer of `watch` for an address without reports. */
export const Unsupported = schema.object({ kind: schema.literal("unsupported") });
/** The answer of `watch` for an address without reports. */
export type Unsupported = schema.Infer<typeof Unsupported>;

/** The answer of `watch` from a provider that refuses now. */
export const WatchRefusal = schema.object({
    kind: schema.literal("refused"),
    /** The HTTP status. */
    status: schema.number().int(),
    /** The provider's code for the log, such as "forbidden". */
    reason: schema.string(),
});
/** The answer of `watch` from a provider that refuses now. */
export type WatchRefusal = schema.Infer<typeof WatchRefusal>;

/** Why a change is not at the provider. */
export const RefusalReason = schema.enum([
    /** The person may only read there. */
    "readonly",
    /** The change is about one date of a series. */
    "series",
    /** A value is too long. */
    "length",
    /** The files are too large together. */
    "size",
    /** The included records are too long, or the provider takes none. */
    "included",
    /** The change refers to an object without a record. */
    "reference",
    /** The bridge cannot read the record. */
    "unreadable",
    /** The provider calls the values invalid. */
    "invalid",
    /** The provider does not confirm the record. */
    "unconfirmed",
    /** The source was disconnected before the planned time. */
    "disconnected",
    /** The object was deleted before the planned time. */
    "stopped",
    /** The provider gives another reason. */
    "unknown",
]);
/** Why a change is not at the provider. */
export type RefusalReason = schema.Infer<typeof RefusalReason>;

/** The answer to a change. */
export const Write = schema.discriminatedUnion("kind", [
    schema.object({
        /** The provider stored the change. */
        kind: schema.literal("written"),
        /** The record, null after a deletion. */
        record: CollectionRecord.nullable(),
        /** The parents created with the record, outermost first. */
        parents: schema.array(CollectionRecord).exactOptional(),
    }),
    schema.object({
        /** The provider has another version or a record with the same key. */
        kind: schema.literal("conflict"),
    }),
    schema.object({
        /** The provider refused the change. */
        kind: schema.literal("refused"),
        /** The reason. */
        reason: RefusalReason,
        /** The provider's text for the log, absent for none. */
        message: schema.string().exactOptional(),
    }),
]);
/** The answer to a change. */
export type Write = schema.Infer<typeof Write>;

/** The answer to a creation that needs another step. */
export const Step = schema.object({
    /** The step is done. */
    kind: schema.literal("started"),
    /** The progress for the next step. */
    progress: schema.jsonObject(),
});
/** The answer to a creation that needs another step. */
export type Step = schema.Infer<typeof Step>;

/** The methods of a collection in a manifest. */
const CollectionMethods = schema.object({
    /** List changes since a cursor. */
    list: schema.object({}),
    /** Find a file of a record. */
    read: schema.object({}).exactOptional(),
    /** Create a record. */
    create: schema
        .object({
            /** The types that `create` accepts, all by default. */
            types: schema.array(DeclarationReference).min(1).exactOptional(),
            /** The files to send, absent for none. */
            files: schema
                .object({
                    /** The path at the origin of the API that accepts the files. */
                    path: schema.string().startsWith("/"),
                    /** The most bytes of all files of one record. */
                    size: schema.number().int().positive(),
                })
                .exactOptional(),
            /** The records that a new one includes, absent for none. */
            included: schema
                .object({
                    /** The most bytes of all values. */
                    size: schema.number().int().positive(),
                })
                .exactOptional(),
        })
        .exactOptional(),
    /** Update a record. */
    update: schema
        .object({
            /** The fields that the provider can change. */
            fields: schema.array(schema.string().min(1)).min(1),
        })
        .exactOptional(),
    /** Delete a record. */
    delete: schema.object({}).exactOptional(),
    /** Restore a deleted record and its children. */
    restore: schema.object({}).exactOptional(),
    /** Report each change. */
    watch: schema
        .union([
            schema.object({
                /** What reports: the provider, to each source. */
                by: schema.literal("webhook").default("webhook"),
                /** The webhook that the provider calls, with the source in its path. */
                webhook: DeclarationReference,
            }),
            schema.object({
                /** What reports: the webhook of the account's integration. */
                by: schema.literal("client"),
            }),
        ])
        .exactOptional(),
});
/** A change in a batch. */
export const RecordWrite = schema.discriminatedUnion("method", [
    schema.object({ method: schema.literal("create"), input: CreateInput.omit({ address: true }) }),
    schema.object({ method: schema.literal("update"), input: UpdateInput.omit({ address: true }) }),
    schema.object({ method: schema.literal("delete"), input: DeleteInput.omit({ address: true }) }),
    schema.object({
        method: schema.literal("restore"),
        input: RestoreInput.omit({ address: true }),
    }),
]);
/** A change in a batch. */
export type RecordWrite = schema.Infer<typeof RecordWrite>;

/** The input of a batch. */
const BatchInput = schema.object({
    /** The address of the calendar or list. */
    address: schema.string().min(1),
    /** The independent changes. */
    changes: schema.array(RecordWrite),
});

/** The answer to a change in a batch. */
export const BatchAnswer = schema.object({
    /** The index of the change. */
    index: schema.number().int().min(0),
    /** The answer, null for an error. */
    answer: schema.union([Write, Step, Busy]).nullable(),
    /** The error message, absent for an answer. */
    message: schema.string().exactOptional(),
});
/** The answer to a change in a batch. */
export type BatchAnswer = schema.Infer<typeof BatchAnswer>;

/** The number of changes that run at once. */
const MAX_AT_ONCE = 6;

/** The methods of a collection in a manifest. */
type CollectionMethods = schema.Infer<typeof CollectionMethods>;

/** The methods of a handler that the collection has to declare. */
const METHOD_NAMES = ["read", "create", "update", "delete", "restore", "watch"] as const;

/** The name of the import that sends requests. */
export const FETCH = "fetch";

/** The name of the import that receives answers. */
export const ANSWER = "answer";

/** A request to a provider. */
export const ProviderRequest = schema.object({
    /** The URL. */
    url: schema.string().min(1),
    /** The HTTP method, GET by default. */
    method: schema.enum(["GET", "POST", "PUT", "PATCH", "DELETE"]).exactOptional(),
    /** The headers. */
    headers: schema.record(schema.string(), schema.string()).exactOptional(),
    /** The body as text, or as texts with files of the change, each in lines of base64. */
    body: schema
        .union([
            schema.string(),
            schema.array(schema.union([schema.string(), schema.object({ file: schema.string() })])),
        ])
        .exactOptional(),
    /** The index of the change in a batch, absent for a listing. */
    change: schema.number().int().min(0).exactOptional(),
});
/** A request to a provider. */
export type ProviderRequest = schema.Infer<typeof ProviderRequest>;

/** A response of a provider. */
export const ProviderResponse = schema.object({
    /** The HTTP status. */
    status: schema.number().int(),
    /** The headers, by lowercase name. */
    headers: schema.record(schema.string(), schema.string()),
    /** The body as text, empty for one that is too large. */
    body: schema.string(),
    /** Whether the body is too large for a run, absent for any other. */
    isTooLarge: schema.literal(true).exactOptional(),
});
/** A response of a provider. */
export type ProviderResponse = schema.Infer<typeof ProviderResponse>;

/** The context of a method. */
export interface CollectionContext {
    /** The provider at the base URL of the account, or at the public address. */
    readonly provider: ProviderClient;
}

/** The answer of `list` with the cursor as the collection declares it. */
type CursorListing<Cursor> = Omit<schema.Input<typeof Listing>, "next"> & {
    /** Where the listing continues. */
    readonly next:
        | { readonly kind: "page"; readonly cursor: Cursor }
        | { readonly kind: "later"; readonly cursor: Cursor | null };
};

/** The code of a collection's methods, where a request over a limit answers "busy" by itself. */
export interface CollectionHandler<Cursor = unknown> {
    /** List changes since a cursor. */
    readonly list: (
        input: Omit<ListInput, "cursor"> & {
            /** The cursor, null for a full listing. */
            readonly cursor: Cursor | null;
        },
        context: CollectionContext,
    ) => Promise<CursorListing<Cursor> | Busy | Expired>;
    /** Find a file of a record, whose bytes the host reads. */
    readonly read?: (
        input: ReadInput,
        context: CollectionContext,
    ) => Promise<Download | Missing | Busy>;
    /** Create a record, or run its next step. */
    readonly create?: (
        input: CreateInput,
        context: CollectionContext,
    ) => Promise<Write | Step | Busy>;
    /** Update a record, or return "conflict" for another version. */
    readonly update?: (input: UpdateInput, context: CollectionContext) => Promise<Write | Busy>;
    /** Delete a record, or confirm that it is deleted. */
    readonly delete?: (input: DeleteInput, context: CollectionContext) => Promise<Write | Busy>;
    /** Restore a deleted record and its children. */
    readonly restore?: (input: RestoreInput, context: CollectionContext) => Promise<Write | Busy>;
    /** Request a report of each change, until a time. */
    readonly watch?: (
        input: WatchInput,
        context: CollectionContext,
    ) => Promise<Watch | Unsupported | WatchRefusal | Busy>;
    /** End a watch, but none that another space may share. */
    readonly unwatch?: (input: UnwatchInput, context: CollectionContext) => Promise<void>;
}

/** A call of a collection's code. */
export const CollectionCall = schema.discriminatedUnion("method", [
    schema.object({ method: schema.literal("list"), input: ListInput }),
    schema.object({ method: schema.literal("read"), input: ReadInput }),
    schema.object({ method: schema.literal("write"), input: BatchInput }),
    schema.object({ method: schema.literal("watch"), input: WatchInput }),
    schema.object({ method: schema.literal("unwatch"), input: UnwatchInput }),
]);
/** A call of a collection's code. */
export type CollectionCall = schema.Infer<typeof CollectionCall>;

/** The function that a handler module exports by default. */
export type CollectionExport = (
    input: JsonValue,
    call: (name: string, input: JsonObject) => Promise<JsonValue>,
) => Promise<JsonValue>;

/** The account that a collection needs. */
export const CollectionAccount = Object.assign(
    schema.object({
        /** The issuer of the sign-in server. */
        issuer: schema.url({ protocol: /^https$/u }),
        /** The base URL of the API. */
        resource: schema.url({ protocol: /^https$/u }),
        /** The scopes, empty for none. */
        scopes: schema.array(schema.string().min(1)),
    }),
    {
        /** Report whether a loan is for the API, with all scopes. */
        matches(
            { resource, scopes }: CollectionAccount,
            loan: { readonly resource: string | null; readonly scopes: readonly string[] },
        ): boolean {
            // take a loan without an API of its own, whose lease has the connection's
            const isSame = loan.resource === null || loan.resource === resource;

            return isSame && scopes.every((each) => loan.scopes.includes(each));
        },
    },
);
/** The account that a collection needs. */
export type CollectionAccount = schema.Infer<typeof CollectionAccount>;

/** A collection in a manifest. */
export const CollectionDescription = schema.object({
    /** The declaring package. */
    package: PackageVersion,
    /** The name, unique in the package. */
    name: schema.string().min(1),
    /** The format of the records, where a new number lists everything again. */
    format: schema.number().int().positive().default(1),
    /** The record types, parents first. */
    types: schema.array(DeclarationReference).min(1),
    /** The account, null for public addresses. */
    account: CollectionAccount.nullable(),
    /** The collection of the parent records, null for none. */
    of: schema.string().min(1).nullable(),
    /** The time between two listings, null for the default. */
    interval: Duration.nullable(),
    /** The limit of requests per person and minute, null for none. */
    limit: schema.number().int().positive().nullable(),
    /** The paths below the API that take changes, where "*" is any one segment. */
    paths: schema.array(schema.string().startsWith("/")),
    /** The methods. */
    methods: CollectionMethods,
});
/** A collection in a manifest. */
export type CollectionDescription = schema.Infer<typeof CollectionDescription>;

/** The declaration kind of collections. */
export const COLLECTION_KIND = defineKind({
    name: "collection",
    description: CollectionDescription,
});

/** A collection of records at a provider. */
export class CollectionType<Cursor = unknown> implements Declaration {
    /** The declaring package. */
    readonly package: PackageVersion;
    /** The name, unique in the package. */
    readonly name: string;
    /** The description for manifests. */
    readonly description: CollectionDescription;
    /** Report whether a response means a limit, besides the status 429. */
    readonly isBusy: (response: ProviderResponse) => boolean;
    /** The schema of the cursor, absent for a collection that lists everything each time. */
    readonly cursor: schema.Schema<Cursor> | undefined;

    /** Create a collection from its description, its limit and its cursor. */
    constructor(
        description: CollectionDescription,
        isBusy: (response: ProviderResponse) => boolean,
        cursor: schema.Schema<Cursor> | undefined,
    ) {
        // store the description, the limit and the cursor
        this.package = description.package;
        this.name = description.name;
        this.description = description;
        this.isBusy = isBusy;
        this.cursor = cursor;
    }

    /** Attach the code of the methods, the default export of `<collection>.handler.ts`. */
    handle(handler: CollectionHandler<Cursor>): CollectionExport {
        // require code for exactly the declared methods
        const { name, description } = this;
        for (const method of METHOD_NAMES) {
            if ((description.methods[method] === undefined) !== (handler[method] === undefined)) {
                throw new TypeError(
                    `handler of '${name}' is invalid: '${method}' must be declared`,
                );
            }
        }
        const hasWebhook = description.methods.watch?.by === "webhook";
        if (hasWebhook !== (handler.unwatch !== undefined)) {
            throw new TypeError(
                `handler of '${name}' is invalid: must have 'unwatch' for a webhook alone`,
            );
        }

        // run the called method
        return async (given, call) => {
            const { method, input } = CollectionCall.parse(given);
            const context = this.#context(input.address, call);
            if (method === "list") {
                return JsonValue.of(await this.#list(handler, input, context));
            } else if (method === "read") {
                const { read = this.#refuse } = handler;
                const answer = await BusyError.catch(async () => await read(input, context));

                return JsonValue.of(schema.union([Download, Missing, Busy]).parse(answer));
            } else if (method === "write") {
                return await this.#write(handler, input, call);
            } else if (method === "watch") {
                const { watch = this.#refuse } = handler;
                const answer = await BusyError.catch(async () => await watch(input, context));

                return JsonValue.of(
                    schema.union([Watch, Unsupported, WatchRefusal, Busy]).parse(answer),
                );
            } else {
                const { unwatch = this.#refuse } = handler;
                await unwatch(input, context);

                return null;
            }
        };
    }

    /** Refuse a call of a method that the collection does not declare. */
    readonly #refuse = async (): Promise<never> =>
        await Promise.reject(new TypeError(`'${this.name}' does not have the method`));

    /** Create the context of a method, for the change of a batch or none. */
    #context(
        address: string,
        call: Parameters<CollectionExport>[1],
        change?: number,
    ): CollectionContext {
        const resource = this.description.account?.resource ?? address;
        const at = change === undefined ? {} : { change };

        return {
            provider: new ProviderClient(resource, this.isBusy, async (request) =>
                ProviderResponse.parse(await call(FETCH, { ...request, ...at })),
            ),
        };
    }

    /** List a page, reading and writing the cursor in the declared shape. */
    async #list(
        { list }: CollectionHandler<Cursor>,
        input: ListInput,
        context: CollectionContext,
    ): Promise<Listing | Busy | Expired> {
        // start again for a cursor of another shape
        const cursor = input.cursor === null ? null : this.#read(input.cursor);
        if (cursor === undefined) {
            return { kind: "expired" };
        }
        const answer = await BusyError.catch(async () => await list({ ...input, cursor }, context));
        if ("kind" in answer) {
            return schema.union([Busy, Expired]).parse(answer);
        }

        // require the declared record types
        const { kind, cursor: next } = answer.next;
        const listing = Listing.parse({
            ...answer,
            next: { kind, cursor: next === null ? null : JSON.stringify(next) },
        });
        const types = new Set(this.description.types.map((type) => DeclarationReference.key(type)));
        const other = listing.records.find(
            ({ type }) => !types.has(DeclarationReference.key(type)),
        );
        if (other !== undefined) {
            throw new TypeError(
                `listing of '${this.name}' is invalid: record type '${other.type.name}' must be declared`,
            );
        }

        return listing;
    }

    /** Read a cursor, undefined for one of another shape. */
    #read(text: string): Cursor | undefined {
        try {
            return this.cursor?.safeParse(JSON.parse(text)).data;
        } catch (error) {
            if (!(error instanceof SyntaxError)) {
                throw error;
            }

            return undefined;
        }
    }

    /**
     * Run a batch of changes and send each answer.
     *
     * An error affects one change, and a busy provider ends the batch.
     */
    async #write(
        handler: CollectionHandler<Cursor>,
        { address, changes }: schema.Infer<typeof BatchInput>,
        call: Parameters<CollectionExport>[1],
    ): Promise<null> {
        // run one change
        const { create = this.#refuse, update = this.#refuse, restore = this.#refuse } = handler;
        const remove = handler.delete ?? this.#refuse;
        const write = async (change: RecordWrite, index: number): Promise<BatchAnswer> => {
            const context = this.#context(address, call, index);
            try {
                const answer = await BusyError.catch(async () =>
                    change.method === "create"
                        ? await create({ address, ...change.input }, context)
                        : change.method === "update"
                          ? await update({ address, ...change.input }, context)
                          : change.method === "delete"
                            ? await remove({ address, ...change.input }, context)
                            : await restore({ address, ...change.input }, context),
                );

                // allow several steps only in a creation
                if (answer.kind === "started" && change.method !== "create") {
                    throw new TypeError(`'${this.name}' must finish a change in one step`);
                }

                return BatchAnswer.parse({ index, answer });
            } catch (error) {
                return { index, answer: null, message: String(error) };
            }
        };

        // run the next change until the provider is busy
        const waiting = changes.entries();
        let isBusy = false;
        const work = async () => {
            for (const [index, change] of waiting) {
                const answered = await write(change, index);
                isBusy ||= answered.answer?.kind === "busy";
                await call(ANSWER, JsonValue.object(JsonValue.of(answered)));
                if (isBusy) {
                    return;
                }
            }
        };
        await Promise.all(Array.from({ length: MAX_AT_ONCE }, work));

        return null;
    }
}

/** The methods of a collection. */
const METHODS = {
    /** List changes since a cursor. */
    list: () => ({}),
    /** Find a file of a record. */
    read: () => ({}),
    /** Create a record. */
    create: ({
        records,
        files,
        included,
    }: Pick<NonNullable<CollectionMethods["create"]>, "files" | "included"> & {
        /** The accepted types, all by default. */
        readonly records?: readonly RecordType[];
    } = {}) => ({
        ...(records === undefined ? {} : { types: records.map((record) => record.reference) }),
        ...(files === undefined ? {} : { files }),
        ...(included === undefined ? {} : { included }),
    }),
    /** Update a record. */
    update: (options: NonNullable<CollectionMethods["update"]>) => options,
    /** Delete a record. */
    delete: () => ({}),
    /** Restore a deleted record and its children. */
    restore: () => ({}),
    /** Report each change. */
    watch: (options: { readonly webhook: Webhook } | { readonly by: "client" }) => {
        // leave the webhook of the integration
        if ("by" in options) {
            return options;
        }

        // require a path for each source, with its own secret
        const { webhook } = options;
        const { name, template, secret } = webhook;
        const [parameter, ...others] = template.parameters;
        if (parameter !== "{source}" || others.length > 0 || secret !== null) {
            throw new TypeError(
                `webhook '${name}' is invalid: must have '{source}' in its path and no secret`,
            );
        }

        return { by: "webhook" as const, webhook: DeclarationReference.of(webhook) };
    },
};

/** Declare a collection of records at a provider. */
export function defineCollection<Cursor = never>(
    definition: {
        /** The name, unique in the package. */
        readonly name: string;
        /** The record types, parents first. */
        readonly records: readonly RecordType[];
        /** The format of the records, 1 by default, raised once they have more values. */
        readonly format?: number;
        /** The account, absent for public addresses. */
        readonly account?: CollectionAccount;
        /** Report whether a response means a limit, besides the status 429. */
        readonly isBusy?: (response: ProviderResponse) => boolean;
        /** The cursor, absent for a collection that lists everything each time. */
        readonly cursor?: schema.Schema<Cursor>;
        /** The collection of the parent records, such as calendars for events. */
        readonly of?: Pick<CollectionType, "name">;
        /** The time between two listings, an hour by default. */
        readonly interval?: Duration;
        /** The limit of requests per person and minute, absent for none. */
        readonly limit?: number;
        /** The paths below the API that take changes, such as `/items/*`, absent for none. */
        readonly paths?: readonly string[];
    },
    methods: (method: typeof METHODS) => CollectionMethods,
    module?: ModuleMetadata,
): CollectionType<Cursor> {
    // read the package and the methods
    const owner = ModuleMetadata.require(module, "defineCollection").package;
    const { name, records, account, isBusy = () => false, cursor, paths = [] } = definition;
    const declared = methods(METHODS);

    // require paths for the changes of an account
    const isChanging = Object.keys(declared).some((method) => !["list", "read"].includes(method));
    if (account !== undefined && isChanging !== paths.length > 0) {
        throw new TypeError(
            `collection '${name}' is invalid: changes need paths, and paths changes`,
        );
    }

    return new CollectionType(
        CollectionDescription.parse({
            package: owner,
            name,
            format: definition.format,
            types: records.map((record) => record.reference),
            account: account ?? null,
            of: definition.of?.name ?? null,
            interval: definition.interval ?? null,
            limit: definition.limit ?? null,
            paths,
            methods: declared,
        }),
        isBusy,
        cursor,
    );
}
