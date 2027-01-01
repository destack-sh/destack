import { type AccessContext, principal } from "@destack/access";
import { Condition, Predicate } from "@destack/db";
import { Failure } from "@destack/error";
import { Localization, SOURCE_LOCALE } from "@destack/locale";
import {
    type Method,
    CallSite,
    type FlagContext,
    type FlagObjects,
    FlagSet,
    type FormatSource,
    InputSchema,
    ListPage,
    ObjectFormat,
    type ObjectType,
    property,
    Property,
    Undo,
    type VersionId,
} from "@destack/object";
import type { ObjectStore } from "@destack/object/server";
import {
    type JsonObject,
    JsonValue,
    nth,
    present,
    schema,
    toJsonSchema,
    Uuid,
} from "@destack/schema";
import {
    type Call,
    type ObjectReference,
    ObjectTypeReference,
    RequestId,
    Scope,
    type Subject,
} from "@destack/sync";
import { McpError } from "../error/error.ts";
import type { McpResourceContent } from "../protocol/protocol.ts";

/** The language programs read: the source, whose words the code and the docs use. */
const SOURCE = Localization.of(SOURCE_LOCALE, [], {
    timeZone: "UTC",
    bidiIsolation: "none",
});

/** The most objects of one title an ambiguous title lists. */
const TITLE_MATCHES = 10;

/** A call an agent asked for, as the calls that write it. */
interface McpWrite {
    /** The object's type. */
    readonly type: ObjectType;
    /** The object, absent for a new one without a name. */
    readonly id: string | undefined;
    /** The calls that write it, in order. */
    readonly calls: readonly Call[];
    /** The flags that read their input. */
    readonly flags: FlagSet;
}

/** A page of stored rows. */
const RowPage = schema.object({
    items: schema.array(schema.jsonObject()),
    cursor: schema.string().nullable(),
});

/** The identifier of an object and its title, as `ObjectFormat.heading` writes them. */
const HEADING = schema.object({ id: schema.string(), title: schema.string().exactOptional() });

/** A Destack space accessible to the caller. */
export interface McpSpace {
    /** The space identifier. */
    readonly id: string;
    /** The human-readable space address, such as `@ada/notes`. */
    readonly address: string;
}

/** Input for describing an object type or one of its methods via `describe`. */
export interface McpDescribeInput {
    /** The object name, optionally qualified as `<package>:<object>`, absent to list them. */
    readonly object?: string;
    /** The method to describe, absent to describe the object. */
    readonly method?: string;
    /** Optional space identifier or address. */
    readonly space?: string;
}

/** Input for searching across objects in a space via `search`. */
export interface McpSearchInput {
    /** The search text, empty for recently updated objects. */
    readonly query: string;
    /** Optional space identifier or address. */
    readonly space?: string;
    /** Optional object names to narrow the search to. */
    readonly types?: readonly string[];
    /** Optional maximum number of hits to return. */
    readonly limit?: number;
    /** Whether to correct typos when exact search finds nothing. */
    readonly typos?: "correct" | "keep";
    /** Optional creator or owner subject identifier. */
    readonly creator?: string;
    /** Optional immediate parent object identifier. */
    readonly parent?: string;
    /** Optional minimum updated timestamp in epoch milliseconds. */
    readonly updatedAfter?: number;
    /** Optional maximum updated timestamp in epoch milliseconds. */
    readonly updatedBefore?: number;
    /** Whether to include archived objects. */
    readonly includeArchived?: boolean;
    /** Whether to include trashed objects. */
    readonly includeDeleted?: boolean;
    /** Whether to include facet counts over matched hits. */
    readonly facets?: boolean;
}

/** Input for listing objects via `find`. */
export interface McpFindInput {
    /** The object name, optionally qualified as `<package>:<object>`. */
    readonly object: string;
    /** Optional space identifier or address. */
    readonly space?: string;
    /** Optional filter, written as a person types it or as JSON. */
    readonly where?: string | JsonObject;
    /** The checkpoint the objects are read at. */
    readonly at?: VersionId;
    /** Optional sort specification. */
    readonly order?: JsonValue;
    /** Optional maximum number of rows to return. */
    readonly limit?: number;
    /** Fields to add to the properties each row shows. */
    readonly fields?: readonly string[];
}

/** Input for reading a single object via `get`. */
export interface McpGetInput {
    /** The object name, optionally qualified as `<package>:<object>`. */
    readonly object: string;
    /** The object identifier or human-readable key. */
    readonly id: string;
    /** The revision or checkpoint the object is read at. */
    readonly at?: VersionId;
    /** Fields to add to the properties and texts it shows. */
    readonly fields?: readonly string[];
    /** Optional space identifier or address. */
    readonly space?: string;
}

/** Input for calling a method via `query`, `call` or `destroy`. */
export interface McpCallInput {
    /** The object name, optionally qualified as `<package>:<object>`. */
    readonly object: string;
    /** The method name to invoke. */
    readonly method: string;
    /** Optional target identifier for instance methods. */
    readonly id?: string;
    /** Optional space identifier or address. */
    readonly space?: string;
    /** Input fields passed to the method. */
    readonly input?: JsonObject;
    /** The name later calls refer to the created object by, `a` as `$a`. */
    readonly as?: string;
}

/** Input for `McpBackend.call`: the calls of one change. */
export interface McpChangeInput {
    /** The space of every call, the default when absent. */
    readonly space?: string;
    /** The calls, in order. */
    readonly calls: readonly McpCallInput[];
}

/** The answer of `McpBackend.call` and `McpBackend.destroy`. */
export interface McpChangeResult {
    /** The change's identifier, which the first object's `undo` takes back. */
    readonly request: string;
    /** The result of each call. */
    readonly results: readonly JsonValue[];
    /** What each call did, as people read it. */
    readonly messages: readonly string[];
}

/** The backend an `McpServer` delegates tool and resource operations to. */
export interface McpBackend {
    /** Optional live instructions injected into the MCP `initialize` response. */
    readonly instructions?: () => Promise<string | undefined>;
    /** List spaces accessible to the caller. */
    readonly spaces: () => Promise<readonly McpSpace[]>;
    /** Describe an object type's fields and methods, or one method's input. */
    readonly describe: (input: McpDescribeInput) => Promise<JsonObject>;
    /** Search across indexed objects in a space. */
    readonly search: (input: McpSearchInput) => Promise<JsonObject>;
    /** Find rows of an object type. */
    readonly find: (input: McpFindInput) => Promise<JsonObject>;
    /** Get one object by identifier or key. */
    readonly get: (input: McpGetInput) => Promise<JsonObject>;
    /** Run a read-only object query method. */
    readonly query: (input: McpCallInput) => Promise<JsonValue>;
    /** Run mutating object methods as one change, all or none. */
    readonly call: (input: McpChangeInput) => Promise<McpChangeResult>;
    /** Run one method that removes an object for good. */
    readonly destroy: (input: McpCallInput) => Promise<McpChangeResult>;
    /** Read a `destack://<space>/<package>/<object>/<id>` resource. */
    readonly readResource: (uri: string) => Promise<McpResourceContent>;
}

/** The tools that run a method: one that reads, one that changes, one that removes for good. */
const METHOD_TOOLS = ["query", "call", "destroy"] as const;

/** The tool that runs a method. */
type MethodTool = (typeof METHOD_TOOLS)[number];

/** Parsed segments of a `destack://<space>/<package>/<object>/<id>` resource URI. */
export interface ResourceUri {
    /** The space identifier or address. */
    readonly space: string;
    /** The package name or identifier. */
    readonly package: string;
    /** The object type name. */
    readonly object: string;
    /** The object identifier. */
    readonly id: string;
}

/** Parse `destack://<space>/<package>/<object>/<id>` resource URIs. */
export const ResourceUri = {
    /** Parse a `destack://<space>/<package>/<object>/<id>` resource URI. */
    parse(uri: string): ResourceUri {
        // validate scheme and split into four required path segments
        if (!uri.startsWith("destack://")) {
            throw McpError.of(
                "RESOURCE_URI_INVALID",
                `resource uri '${uri}' is invalid: must start with 'destack://'`,
            );
        }
        const segments = uri.slice("destack://".length).split("/").filter(Boolean);
        if (segments.length < 4) {
            throw McpError.of(
                "RESOURCE_URI_INVALID",
                `resource uri '${uri}' is invalid: expected destack://<space>/<package>/<object>/<id>`,
            );
        }
        const space = segments[0] ?? "";
        const object = segments[segments.length - 2] ?? "";
        const id = segments[segments.length - 1] ?? "";
        const packageName = segments.slice(1, -2).join("/");

        return {
            space: decodeURIComponent(space),
            package: decodeURIComponent(packageName),
            object: decodeURIComponent(object),
            id: decodeURIComponent(id),
        };
    },
};

/** Options for a `SpaceMcpBackend` serving one space's live `ObjectStore`. */
export interface SpaceMcpBackendOptions {
    /** The live object store serving the space. */
    readonly store: Pick<
        ObjectStore,
        "objects" | "relations" | "query" | "mutate" | "search" | "environment"
    >;
    /** The space identifier this store serves. */
    readonly spaceId: string;
    /** The human-readable space address, defaults to `spaceId`. */
    readonly spaceAddress?: string;
    /** The authenticated caller acting through MCP. */
    readonly caller: AccessContext;
    /** Read the address of a person or another object of the universe, absent for none. */
    readonly address: FormatSource["address"];
    /** Find the person of a handle, such as `ada`, absent for none. */
    readonly person: (handle: string) => Promise<Subject | undefined>;
}

/** An `McpBackend` running directly against a space's live `ObjectStore`. */
export class SpaceMcpBackend implements McpBackend {
    /** The live object store. */
    readonly #store: SpaceMcpBackendOptions["store"];
    /** The space identifier. */
    readonly #spaceId: string;
    /** The human-readable space address. */
    readonly #spaceAddress: string;
    /** The authenticated caller. */
    readonly #caller: AccessContext;
    /** Find the person of a handle. */
    readonly #person: SpaceMcpBackendOptions["person"];
    /** Writes the objects it returns as people read them. */
    readonly #format: ObjectFormat;

    /** Create an MCP backend over one live `ObjectStore`. */
    constructor(options: SpaceMcpBackendOptions) {
        // bind the store, space, and authenticated caller
        this.#store = options.store;
        this.#spaceId = options.spaceId;
        this.#spaceAddress = options.spaceAddress ?? options.spaceId;
        this.#caller = options.caller;
        this.#person = options.person;

        // write what objects refer to by the titles the caller may read
        this.#format = new ObjectFormat({
            relations: options.store.relations,
            localization: SOURCE,
            timeZone: options.store.environment.timeZone,
            list: (type, where) => this.#list(type, where),
            address: options.address,
        });
    }

    /** Generate live instructions listing this space's object types by package. */
    async instructions(): Promise<string> {
        const listed = Object.entries(this.#packages()).map(
            ([name, objects]) => `${name}: ${objects.join(", ")}`,
        );
        const catalog = listed.length === 0 ? "none" : `\n${listed.join("\n")}`;

        return `Destack space '${this.#spaceAddress}'. Call 'describe' with an object for its fields and methods, and with a method for its input. Objects by package: ${catalog}`;
    }

    /** Return this space as the single accessible space on a space-scoped backend. */
    async spaces(): Promise<readonly McpSpace[]> {
        return [{ id: this.#spaceId, address: this.#spaceAddress }];
    }

    /** Describe an object type's fields and public methods, or one method's input. */
    async describe(input: McpDescribeInput): Promise<JsonObject> {
        // list the types by package
        this.#requireSpace(input.space);
        if (input.object === undefined) {
            return this.#packages();
        }

        // describe the input of one method, a line for each that takes a word
        const type = this.#resolve(input.object);
        if (input.method !== undefined) {
            this.#resolveMethod(type, input.method);

            return {
                object: type.name,
                method: input.method,
                tool: toolOf(type, input.method),
                input: this.#inputs(type, input.method, await this.#flags(type, input.method)),
            };
        }

        // list the fields by kind, and the methods by the tool that runs them
        const methods = publicMethods(type);

        return {
            object: type.name,
            package: type.package.name,
            fields: fieldsOf(type),
            ...Object.fromEntries(
                METHOD_TOOLS.map((tool) => [
                    tool,
                    methods.filter((name) => toolOf(type, name) === tool),
                ]),
            ),
        };
    }

    /** Search across indexed objects in the space. */
    async search(input: McpSearchInput): Promise<JsonObject> {
        // verify space, resolve optional type names, and query the store's search index
        this.#requireSpace(input.space);
        const types = input.types?.map((name) => this.#resolve(name));
        const result = await this.#store.search(this.#caller, this.#spaceId, input.query, {
            limit: input.limit ?? 20,
            ...(types === undefined ? {} : { types }),
            ...(input.typos === undefined ? {} : { typos: input.typos }),
            ...(input.creator === undefined ? {} : { creator: input.creator }),
            ...(input.parent === undefined ? {} : { parent: input.parent }),
            ...(input.updatedAfter === undefined ? {} : { updatedAfter: input.updatedAfter }),
            ...(input.updatedBefore === undefined ? {} : { updatedBefore: input.updatedBefore }),
            ...(input.includeArchived === undefined
                ? {}
                : { includeArchived: input.includeArchived }),
            ...(input.includeDeleted === undefined ? {} : { includeDeleted: input.includeDeleted }),
            ...(input.facets === undefined ? {} : { facets: input.facets }),
        });

        // write the found objects of each type together
        const byType = Map.groupBy(result.hits, ({ reference }) => this.#typeOf(reference));
        const written = await Promise.all(
            [...byType].map(async ([type, hits]) => {
                const rows = await this.#format.format(
                    type,
                    hits.map(({ row }) => row),
                );

                return hits.map(
                    ({ reference }, index) => [reference.id, nth(rows, index)] as const,
                );
            }),
        );
        const byId = new Map(written.flat());

        return {
            text: result.text,
            isCorrected: result.isCorrected,
            hits: result.hits.map((hit) => ({
                object: hit.reference.type,
                ...present(byId.get(hit.reference.id), "the object of a hit"),
                ...(hit.excerpt === undefined ? {} : { excerpt: hit.excerpt }),
            })),
            ...(result.facets === undefined ? {} : { facets: result.facets }),
        };
    }

    /** List rows of an object type via its declared list method. */
    async find(input: McpFindInput): Promise<JsonObject> {
        // verify space, the object and its fields, and query the store
        this.#requireSpace(input.space);
        const type = this.#resolve(input.object);
        const names = [...type.properties, ...this.#fields(type, input.fields)];
        const where = await this.#where(type, input.where ?? {});
        const { items, cursor } = await this.#page(type, {
            ...(where === undefined ? {} : { where }),
            ...(input.at === undefined ? {} : { at: input.at }),
            ...(input.order === undefined ? {} : { order: input.order }),
            ...(input.limit === undefined ? {} : { limit: input.limit }),
        });

        return { items: await this.#format.format(type, items, names, input.at), cursor };
    }

    /** Read one object by identifier, with its texts as Markdown. */
    async get(input: McpGetInput): Promise<JsonObject> {
        // verify space, the object and its fields, and read its row
        this.#requireSpace(input.space);
        const type = this.#resolve(input.object);
        const fields = this.#fields(type, input.fields);
        const { id } = await this.#locate(type, input.id);

        return await this.#write(type, await this.#row(type, id, input.at), fields, input.at);
    }

    /** Invoke a read-only object method. */
    async query(input: McpCallInput): Promise<JsonValue> {
        // verify space, resolve the method, and refuse one another tool runs
        this.#requireSpace(input.space);
        const type = this.#resolve(input.object);
        const declared = this.#resolveMethod(type, input.method);
        await this.#requireTool(type, input.method, "query");
        SpaceMcpBackend.#requireTarget(type, declared, input);
        const { read } = await this.#read(type, input, new Map());
        const target = input.id === undefined ? undefined : await this.#locate(type, input.id);
        const given = { ...input, ...(target === undefined ? {} : { id: target.id }) };
        const call = type.call(input.method, this.#arguments(type, given, read));
        const result = await this.#store.query(this.#caller, call, CallSite.client);

        // write an object as people read it, and any other result as it is
        const value = schema.json().parse(result);

        return declared.result === "object" && JsonValue.isObject(value)
            ? await this.#write(type, value)
            : value;
    }

    /** Invoke mutating object methods as one change, all or none. */
    async call(input: McpChangeInput): Promise<McpChangeResult> {
        return await this.#change(input, "call");
    }

    /** Invoke one method that removes an object for good. */
    async destroy({ space, ...call }: McpCallInput): Promise<McpChangeResult> {
        return await this.#change(
            { ...(space === undefined ? {} : { space }), calls: [call] },
            "destroy",
        );
    }

    /** Run the calls of one tool as one change. */
    async #change(
        { space, calls: inputs }: McpChangeInput,
        tool: MethodTool,
    ): Promise<McpChangeResult> {
        // refuse another space
        this.#requireSpace(space);

        // read each call in order, as it may refer to an object an earlier one creates
        const created = new Map<string, ObjectReference>();
        const writes: McpWrite[] = [];
        for (const [index, input] of inputs.entries()) {
            // refuse by the position of the call
            try {
                writes.push(await this.#prepare(input, created, tool));
            } catch (error) {
                throw refusalAt(error, inputs.length > 1 ? index : undefined);
            }
        }

        // write them in one mutation, refusing by the position of the call that failed
        const calls = writes.flatMap((write) => write.calls);
        const positions = writes.flatMap((write, index) => write.calls.map(() => index));
        let failed: number | undefined;
        const failing = (position: number) => {
            failed = inputs.length > 1 ? positions[position] : undefined;
        };
        const request = RequestId.create(this.#store.environment);
        const written = await this.#store
            .mutate(
                this.#caller,
                { id: request, calls },
                { site: CallSite.client, failed: failing },
            )
            .catch((error: unknown) => {
                throw refusalAt(error, failed);
            });

        // answer each by the result of its first call
        let first = 0;
        const answers = writes.map((write) => {
            const result = written[first] ?? null;
            first += write.calls.length;

            return this.#answer(write, schema.json().parse(result));
        });
        const results = await Promise.all(answers);
        const messages = writes.map((write, index) => sentence(write, results[index] ?? null));

        return { request, results, messages };
    }

    /** Read a `destack://<space>/<package>/<object>/<id>` resource as its stored JSON. */
    async readResource(uri: string): Promise<McpResourceContent> {
        // read the row the address names
        const parsed = ResourceUri.parse(uri);
        this.#requireSpace(parsed.space);
        const type = this.#resolve(`${parsed.package}:${parsed.object}`);
        const row = await this.#row(type, parsed.id);

        return {
            uri,
            mimeType: "application/json",
            text: JSON.stringify(row),
        };
    }

    /** Read one object's stored row. */
    async #row(type: ObjectType, id: string, at?: VersionId): Promise<JsonObject> {
        const moment = at === undefined ? {} : { at };
        const call = type.call("get", { ...type.in(this.#spaceId), id, ...moment });

        return schema
            .jsonObject()
            .parse(await this.#store.query(this.#caller, call, CallSite.client));
    }

    /** Read a page of a type's stored rows through its list method. */
    async #page(type: ObjectType, input: JsonObject): Promise<schema.Infer<typeof RowPage>> {
        // refuse a type no method lists
        const list = Object.keys(type.methods).find((name) => type.method(name).kind === "list");
        if (list === undefined) {
            throw McpError.of(
                "METHOD_NOT_FOUND",
                `method 'list' not found: '${type.name}' has '${publicMethods(type).join("', '")}'`,
            );
        }

        // list the page as the caller
        const call = type.call(list, { ...type.in(this.#spaceId), ...input });

        return RowPage.parse(await this.#store.query(this.#caller, call, CallSite.client));
    }

    /** List every stored row of a type that meets a condition. */
    async #list(
        type: ObjectType,
        where: Parameters<FormatSource["list"]>[1],
    ): Promise<readonly JsonObject[]> {
        return await Array.fromAsync(
            ListPage.all((input: JsonObject) => this.#page(type, input), {
                where: schema.jsonObject().parse(where),
            }),
        );
    }

    /** Write one row with its texts and the fields asked for. */
    async #write(
        type: ObjectType,
        row: JsonObject,
        fields: readonly string[] = [],
        at?: VersionId,
    ): Promise<JsonObject> {
        const names = [...type.properties, ...ObjectFormat.texts(type), ...fields];
        const [written] = await this.#format.format(type, [row], names, at);

        return present(written, `a written ${type.name}`);
    }

    /** Read the names of the fields asked for, refusing one the type does not have. */
    #fields(type: ObjectType, names: readonly string[] = []): readonly string[] {
        // find a name the type does not have
        const known = fieldsOf(type);
        const unknown = names.find((name) => !Object.hasOwn(known, name));

        // refuse it with those it has
        if (unknown !== undefined) {
            throw McpError.of(
                "FIELD_NOT_FOUND",
                `field '${unknown}' not found: '${type.name}' has '${Object.keys(known).join("', '")}'`,
            );
        }

        return names;
    }

    /** Find the served type of a reference. */
    #typeOf(reference: ObjectReference): ObjectType {
        const type = this.#store.objects.find((each) => each.is(reference));

        return present(type, `the type of a found '${reference.type}'`);
    }

    /** Group the names of the served object types by package. */
    #packages(): Record<string, string[]> {
        const packages: Record<string, string[]> = {};
        for (const type of this.#store.objects) {
            (packages[type.package.name] ??= []).push(type.name);
        }

        return packages;
    }

    /** Refuse a space argument that does not match this backend's space. */
    #requireSpace(space: string | undefined): void {
        if (space !== undefined && space !== this.#spaceId && space !== this.#spaceAddress) {
            throw McpError.of(
                "SPACE_INVALID",
                `space '${space}' is invalid: must match server space '${this.#spaceAddress}'`,
            );
        }
    }

    /** Refuse a call of an object's method that does not say which object. */
    static #requireTarget(type: ObjectType, declared: Method, { id, method }: McpCallInput): void {
        if (id === undefined && declared.target !== "scope") {
            throw McpError.of(
                "METHOD_INVALID",
                `method '${method}' on '${type.name}' is invalid: takes the object's 'id' beside 'input'`,
            );
        }
    }

    /** Refuse a method another tool runs, telling what it removes for good. */
    async #requireTool(
        type: ObjectType,
        method: string,
        tool: MethodTool,
        target?: ObjectReference,
    ): Promise<void> {
        // take a method of the tool
        const needed = toolOf(type, method);
        if (needed === tool) {
            return;
        }

        // tell what a method removes for good, by its title where one is stored
        if (needed === "destroy") {
            const heading =
                target === undefined
                    ? HEADING.parse({ id: type.name })
                    : HEADING.parse(this.#format.heading(type, await this.#row(type, target.id)));
            throw McpError.of(
                "METHOD_INVALID",
                `method '${method}' on '${type.name}' is invalid: removes '${heading.title ?? heading.id}' for good, run it with 'destroy'`,
            );
        }
        // tell the tool of any other
        else {
            throw McpError.of(
                "METHOD_INVALID",
                `method '${method}' on '${type.name}' is invalid: run it with '${needed}'`,
            );
        }
    }

    /** Read a mutating call's words, and name the object it creates for later calls. */
    async #prepare(
        input: McpCallInput,
        created: Map<string, ObjectReference>,
        tool: MethodTool,
    ): Promise<McpWrite> {
        // resolve the method
        const type = this.#resolve(input.object);
        const declared = this.#resolveMethod(type, input.method);

        // take the object by its identifier, number, key, title or name
        SpaceMcpBackend.#requireTarget(type, declared, input);
        const { environment } = this.#store;
        const earlier = input.id === undefined ? undefined : namedIn(created, input.id);
        const target =
            earlier ?? (input.id === undefined ? undefined : await this.#locate(type, input.id));
        const id = target?.id ?? this.#named(type, input);

        // refuse a method another tool runs, by the object unless an earlier call creates it
        const stored = earlier === undefined ? target : undefined;
        await this.#requireTool(type, input.method, tool, stored);

        // read its words, and write each text beside the other fields
        const { flags, read } = await this.#read(type, input, created);
        const calls = flags
            .calls(input.method, read, () => Uuid.v7(environment))
            .map((each) => {
                const given = { ...input, ...(id === undefined ? {} : { id }) };

                return type.call(each.method, this.#arguments(type, given, each.input));
            });

        // keep the created object's name
        if (input.as !== undefined && created.has(input.as)) {
            throw McpError.of("METHOD_INVALID", `name '${input.as}' is invalid: used twice`);
        } else if (input.as !== undefined && id !== undefined) {
            created.set(input.as, type.reference(this.#spaceId, id));
        }

        return { type, id, calls, flags };
    }

    /** Read a call's input with its method's flags, refusing a field the method does not take. */
    async #read(
        type: ObjectType,
        { method, input = {} }: McpCallInput,
        created: ReadonlyMap<string, ObjectReference>,
    ): Promise<{ readonly flags: FlagSet; readonly read: JsonObject }> {
        // find a field neither a flag nor the method takes
        const flags = await this.#flags(type, method);
        const read = await flags.read(input, this.#context(created));
        const { shape } = InputSchema.fields(type.input(method));
        const isSplice = flags.requirement === "replacements";
        const words = isSplice ? [] : flags.flags.map(({ path }) => path[0]);
        const taken = new Set([...Object.keys(shape), ...words]);
        const unknown = Object.keys(read).find((name) => !taken.has(name));

        // refuse it with those the method takes
        if (unknown !== undefined) {
            const names = Object.keys(this.#inputs(type, method, flags));
            throw McpError.of(
                "FIELD_NOT_FOUND",
                `field '${unknown}' not found: '${method}' of '${type.name}' takes '${names.join("', '")}'`,
            );
        }

        return { flags, read };
    }

    /** Create the identifier of an object a call names, absent for a call without a name. */
    #named(type: ObjectType, { method, as: name }: McpCallInput): string | undefined {
        // refuse a name for a method that takes no new identifier
        const { shape } = InputSchema.fields(type.input(method));
        const isCreating = type.method(method).kind === "create" && Object.hasOwn(shape, "id");
        if (name !== undefined && !isCreating) {
            throw McpError.of(
                "METHOD_INVALID",
                `method '${method}' on '${type.name}' is invalid: takes no name 'as'`,
            );
        }

        return name === undefined ? undefined : type.generateId(this.#store.environment);
    }

    /** Answer a write by the object it changed, or by its result. */
    async #answer({ type, id, calls, flags }: McpWrite, result: JsonValue): Promise<JsonValue> {
        // answer a text's change by its object, as only an undo reads its edits
        const { kind, result: answered } = type.method(nth(calls, 0).method);
        if ((kind === "replace" || kind === "splice") && id !== undefined) {
            const heading = this.#format.heading(type, await this.#row(type, id));
            const { field } = nth(calls, 0).input;
            const removed =
                kind === "splice"
                    ? flags.removals(
                          schema.string().parse(field),
                          Undo.parse(result),
                          this.#context(new Map()),
                      )
                    : undefined;

            return removed === undefined ? heading : { ...heading, removed };
        }

        // identify an object without reading more, as its change is saved
        return answered === "object" && JsonValue.isObject(result)
            ? this.#format.heading(type, result)
            : result;
    }

    /** Merge caller input with bound scope and optional target id, rejecting conflicting keys. */
    #arguments(
        type: ObjectType,
        input: McpCallInput,
        provided: JsonObject,
    ): Record<string, JsonValue> {
        // reject caller input that attempts to override bound scope keys
        const bound = type.in(this.#spaceId);
        for (const [key, expected] of Object.entries(bound)) {
            if (Object.hasOwn(provided, key) && provided[key] !== expected) {
                throw McpError.of(
                    "SPACE_INVALID",
                    `input '${key}' is invalid: must match bound scope '${expected}'`,
                );
            }
        }

        return {
            ...provided,
            ...bound,
            ...(input.id === undefined ? {} : { id: input.id }),
        };
    }

    /** Read a method's inputs, with the properties people added to the type. */
    async #flags(type: ObjectType, method: string): Promise<FlagSet> {
        // add them where the method writes them
        const flags = FlagSet.method(type, method);
        const isAdding = type.hasInput(method, "properties");

        return isAdding ? flags.adding(await this.#properties(type), SOURCE) : flags;
    }

    /** Read the properties people added to a type, by their name in queries. */
    async #properties(type: ObjectType): Promise<ReturnType<typeof Property.read>> {
        return Property.read(await this.#list(property, { of: type.typeReference }));
    }

    /** Read a filter's words as a condition, absent for an empty filter. */
    async #where(type: ObjectType, given: string | JsonObject): Promise<JsonObject | undefined> {
        // compare the fields, the attached types and the properties people added
        const flags = FlagSet.fields(type, this.#store.relations);
        const isAdding = Object.hasOwn(type.fields, "properties");
        const all = isAdding ? flags.adding(await this.#properties(type), SOURCE) : flags;
        const conditions = await all.where(given, this.#context(new Map()));
        const [only] = conditions;
        const condition = conditions.length <= 1 ? only : { AND: conditions };

        return condition === undefined ? undefined : JsonValue.object(condition);
    }

    /** Read words as the caller, now, `$a` as the object an earlier call names `a`. */
    #context(created: ReadonlyMap<string, ObjectReference>): FlagContext {
        const { environment } = this.#store;
        const { subject } = this.#caller;

        return {
            names: "value",
            option: ({ key }) => key.join("."),
            me: subject.type === "user" ? subject.id : undefined,
            now: environment.clock.now(),
            timeZone: environment.timeZone,
            localization: SOURCE,
            find: async (word, taken) => namedIn(created, word) ?? (await this.#find(word, taken)),
            identify: async (word, identity) => {
                const found = this.#store.objects.find((each) => each.identity === identity);

                return (
                    namedIn(created, word)?.id ??
                    (found === undefined ? word : (await this.#locate(found, word)).id)
                );
            },
            word: ({ id }) => id,
            send: (_path, flag) => {
                throw McpError.of(
                    "FIELD_INVALID",
                    `field '${flag.key.join(".")}' is invalid: takes a stored file`,
                );
            },
        };
    }

    /** Find what a word refers to: a mention, a person or an object. */
    async #find(word: string, taken: FlagObjects): Promise<Subject> {
        // find an object by its identifier or number, else a person, for a mention
        const isNamed = (type: ObjectType) =>
            type.identifies(word) || type.address.identify(word) === "number";
        if (taken === "mention") {
            const known = this.#store.objects.find(isNamed);

            return known === undefined
                ? await this.#personOf(word)
                : await this.#locate(known, word);
        }
        // find a person
        else if (taken.kind === "person") {
            return await this.#personOf(word);
        }

        // find an object among the types taken
        const { types } = taken;
        const served = this.#store.objects.filter((type) =>
            types === "any"
                ? isNamed(type)
                : types.some(
                      (each) =>
                          ObjectTypeReference.key(each) ===
                          ObjectTypeReference.key(type.typeReference),
                  ),
        );
        const [only, ...others] = served;
        const known = others.length === 0 ? only : served.find(isNamed);
        if (known === undefined) {
            throw McpError.of(
                "OBJECT_NOT_FOUND",
                `object '${word}' not found: pass its identifier or number`,
            );
        }

        return await this.#locate(known, word);
    }

    /** Find a person by a handle or an identifier. */
    async #personOf(word: string): Promise<Subject> {
        // take an identifier, else find the handle
        const user = schema.identifier("user").safeParse(word);
        const found = user.success
            ? principal.user.reference(Scope.universe.id, user.data)
            : await this.#person(word.replace(/^@/u, ""));
        if (found === undefined) {
            throw McpError.of("OBJECT_NOT_FOUND", `person '${word}' not found`);
        }

        return found;
    }

    /** Find an object of a type by its identifier, number, key or title. */
    async #locate(type: ObjectType, word: string): Promise<ObjectReference> {
        // take an identifier, and read the object of a number or a key
        const refer = (id: string) => type.reference(type.scopeOf(id, this.#spaceId), id);
        const address = type.address.parse(word);
        if (address !== undefined && type.identifies(address)) {
            return refer(address);
        } else if (address !== undefined) {
            const held = await this.#row(type, address).catch((error: unknown) => {
                // try a title where no object has the key
                if (Failure.condition(Failure.of(error)) === "NOT_FOUND") {
                    return undefined;
                }
                throw error;
            });
            if (held !== undefined) {
                return refer(schema.string().parse(held["id"]));
            }
        }

        // find the objects of the title, ignoring case
        const { title } = type.presentation;
        const isTitled = title !== undefined && type.fields[title]?.type === "string";
        const where = isTitled
            ? Condition.schema.parse({ [title]: { ilike: Predicate.literal(word) } })
            : undefined;
        const { items } =
            where === undefined
                ? { items: [] }
                : await this.#page(type, JsonValue.object({ where, limit: TITLE_MATCHES }));
        const ids = items.map((row) => schema.string().parse(row["id"]));

        // refuse none and several
        const [id] = ids;
        if (id === undefined) {
            throw McpError.of("OBJECT_NOT_FOUND", `${type.name} '${word}' not found`);
        } else if (ids.length > 1) {
            throw McpError.of(
                "OBJECT_INVALID",
                `${type.name} '${word}' is invalid: '${ids.join("', '")}' have this title`,
            );
        }

        return refer(id);
    }

    /** Describe a method's inputs: a line for each that takes a word, and the others' schemas. */
    #inputs(type: ObjectType, method: string, { flags, requirement }: FlagSet): JsonObject {
        // describe the replacements of a splice
        if (requirement === "replacements") {
            return {
                field: `Text (${type.text.join("|")}, required)`,
                replacements:
                    "A list of { find, text } in Markdown: each find is replaced by its text, and must be in the text once. A single { text } is added at the end (required)",
            };
        }

        // write a line for each input that takes a word
        const defaults = new Map(type.inputs(method).map((each) => [each.name, each.default]));
        const lines: Record<string, JsonValue> = {};
        for (const flag of flags) {
            const { description, argument = "true|false" } = flag.usage(SOURCE, "json");
            const given = defaults.get(nth(flag.path, 0));
            const isShown = flag.path.length === 1 && given !== undefined && given !== "";
            const rest = isShown ? `, default ${JSON.stringify(given)}` : "";
            const required = flag.isRequired ? ", required" : rest;
            lines[flag.key.join(".")] = `${description} (${argument}${required})`;
        }

        // describe the others by their JSON Schema, without those the server or a text's call sets,
        //  and without the fields people do not set
        const described = schema.jsonObject().parse(toJsonSchema(type.input(method)));
        const properties = JsonValue.object(described["properties"] ?? {});
        const { kind } = type.method(method);
        const isText = kind === "replace";
        const set = new Set([
            ...Object.keys(type.in(this.#spaceId)),
            ...flags.map(({ path }) => nth(path, 0)),
            ...(isText ? ["field", "text", "run"] : []),
        ]);
        const others = Object.entries(properties).filter(
            ([name]) => !set.has(name) && type.fields[name] === undefined && name !== "id",
        );

        return { ...lines, ...Object.fromEntries(others) };
    }

    /** Resolve an object name, alone or after its package's name with or without the scope. */
    #resolve(name: string): ObjectType {
        // match qualified `<package>:<name>` or unqualified name/plural
        const separator = name.indexOf(":");
        const qualifier = separator === -1 ? undefined : name.slice(0, separator);
        const bare = separator === -1 ? name : name.slice(separator + 1);
        const matches = this.#store.objects.filter((type) => {
            const isName = type.name === bare || type.plural === bare;
            if (!isName) {
                return false;
            }

            return (
                qualifier === undefined ||
                type.package.id === qualifier ||
                type.package.name === qualifier ||
                type.package.name.endsWith(`/${qualifier}`)
            );
        });

        // require one unambiguous match, saying where to list them when missing
        if (matches.length === 0) {
            throw McpError.of(
                "OBJECT_NOT_FOUND",
                `object '${name}' not found: 'describe' without an object lists them`,
            );
        } else if (matches.length > 1) {
            const options = matches.map((type) => `${type.package.name}:${type.name}`).join(", ");
            throw McpError.of(
                "OBJECT_INVALID",
                `object '${name}' is invalid: ambiguous between '${options}'`,
            );
        }
        const [matched] = matches;
        if (matched === undefined) {
            throw McpError.of("OBJECT_NOT_FOUND", `object '${name}' not found`);
        }

        return matched;
    }

    /** Resolve a public method on an object type, hinting available methods when missing. */
    #resolveMethod(type: ObjectType, method: string) {
        const available = publicMethods(type);
        if (!available.includes(method)) {
            throw McpError.of(
                "METHOD_NOT_FOUND",
                `method '${method}' not found: available methods on '${type.name}' are '${available.join(", ")}'`,
            );
        }

        return type.method(method);
    }
}

/** Find the tool that runs a method. */
function toolOf(type: ObjectType, method: string): MethodTool {
    if (type.isDestructive(method)) {
        return "destroy";
    } else {
        return type.method(method).mutates ? "call" : "query";
    }
}

/** List public method names on an object type, omitting package-internal methods. */
function publicMethods(type: ObjectType): string[] {
    return Object.keys(type.methods).filter((name) => type.method(name).visibility !== "package");
}

/** List the fields a type's rows have by their kinds, with the times its records store. */
function fieldsOf(type: ObjectType): Record<string, string> {
    return Object.fromEntries([
        ...Object.entries(type.fields).map(([name, field]) => [name, field.type] as const),
        ...type.recordTimes().map(({ name }) => [name, "time"] as const),
    ]);
}

/** Find the object an earlier call names, `$a` for `a`. */
function namedIn(
    created: ReadonlyMap<string, ObjectReference>,
    word: string,
): ObjectReference | undefined {
    return word.startsWith("$") ? created.get(word.slice(1)) : undefined;
}

/** Read a refusal with the position of its call, as given for a single call. */
function refusalAt(error: unknown, index: number | undefined): unknown {
    if (index === undefined) {
        return error;
    }
    const failure = Failure.of(error);
    const message = `calls[${index}]: ${failure.message}`;

    return Failure.error({ ...failure, message }, { cause: error });
}

/** Say what a write did, by the title of the object it answers. */
function sentence({ type, calls }: McpWrite, result: JsonValue): string {
    const title = HEADING.safeParse(result).data?.title;
    const objects = title === undefined ? type.amount(1) : type.titled(title);

    return SOURCE.render(type.message(nth(calls, 0).method, "success", objects));
}
