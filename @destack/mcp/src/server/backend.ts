import type { AccessContext } from "@destack/access";
import { CallSite, type ObjectType } from "@destack/object";
import type { ObjectStore } from "@destack/object/server";
import { type JsonObject, type JsonValue, schema, toJsonSchema } from "@destack/schema";
import { RequestId } from "@destack/sync";
import { McpError } from "../error/error.ts";
import type { McpResourceContent } from "../protocol/protocol.ts";

/** A Destack space accessible to the caller. */
export interface McpSpace {
    /** The space identifier. */
    readonly id: string;
    /** The human-readable space address, such as `@florian/home`. */
    readonly address: string;
}

/** An object type served in a space. */
export interface McpObject {
    /** The object name, such as `task` or `page`. */
    readonly name: string;
    /** The plural name, such as `tasks` or `pages`. */
    readonly plural: string;
    /** The declaring package name, such as `@destack/tasks`. */
    readonly package: string;
    /** The public method names on this object. */
    readonly verbs: readonly string[];
}

/** Detailed field and verb schema for one object type. */
export interface McpObjectDetail {
    /** The object name. */
    readonly name: string;
    /** The plural name. */
    readonly plural: string;
    /** The declaring package name. */
    readonly package: string;
    /** The field names and value kinds. */
    readonly fields: readonly { readonly name: string; readonly kind: string }[];
    /** Each public verb with whether it mutates and its input JSON Schema. */
    readonly verbs: readonly {
        readonly name: string;
        readonly mutates: boolean;
        readonly inputSchema: JsonObject;
    }[];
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
    /** Optional filter condition. */
    readonly where?: JsonObject;
    /** Optional sort specification. */
    readonly order?: JsonValue;
    /** Optional maximum number of rows to return. */
    readonly limit?: number;
}

/** Input for reading a single object via `get`. */
export interface McpGetInput {
    /** The object name, optionally qualified as `<package>:<object>`. */
    readonly object: string;
    /** The object identifier or human-readable key. */
    readonly id: string;
    /** Optional space identifier or address. */
    readonly space?: string;
}

/** Input for calling a read query or write mutation via `query` / `call`. */
export interface McpCallInput {
    /** The object name, optionally qualified as `<package>:<object>`. */
    readonly object: string;
    /** The method name to invoke. */
    readonly verb: string;
    /** Optional target identifier for instance methods. */
    readonly id?: string;
    /** Optional space identifier or address. */
    readonly space?: string;
    /** Input fields passed to the method. */
    readonly input?: JsonObject;
}

/** The backend an `McpServer` delegates tool and resource operations to. */
export interface McpBackend {
    /** Optional live instructions injected into the MCP `initialize` response. */
    readonly instructions?: () => Promise<string | undefined>;
    /** List spaces accessible to the caller. */
    readonly spaces: () => Promise<readonly McpSpace[]>;
    /** List object types served in a space. */
    readonly objects: (space?: string) => Promise<readonly McpObject[]>;
    /** Describe one object type's fields and verb schemas. */
    readonly describe: (object: string, space?: string) => Promise<McpObjectDetail>;
    /** Search across indexed objects in a space. */
    readonly search: (input: McpSearchInput) => Promise<JsonObject>;
    /** Find rows of an object type. */
    readonly find: (input: McpFindInput) => Promise<JsonObject>;
    /** Get one object by identifier or key. */
    readonly get: (input: McpGetInput) => Promise<JsonObject>;
    /** Run a read-only object query method. */
    readonly query: (input: McpCallInput) => Promise<JsonValue>;
    /** Run a mutating object method. */
    readonly call: (input: McpCallInput) => Promise<JsonValue>;
    /** Read a `destack://<space>/<package>/<object>/<id>` resource. */
    readonly readResource: (uri: string) => Promise<McpResourceContent>;
}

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

/** Options for an `ObjectStoreBackend` serving one space's live `ObjectStore`. */
export interface ObjectStoreBackendOptions {
    /** The live object store serving the space. */
    readonly store: Pick<ObjectStore, "objects" | "query" | "mutate" | "search" | "environment">;
    /** The space identifier this store serves. */
    readonly spaceId: string;
    /** The human-readable space address, defaults to `spaceId`. */
    readonly spaceAddress?: string;
    /** The authenticated caller acting through MCP. */
    readonly caller: AccessContext;
}

/** An `McpBackend` running directly against a space's live `ObjectStore`. */
export class ObjectStoreBackend implements McpBackend {
    /** The live object store. */
    readonly #store: ObjectStoreBackendOptions["store"];
    /** The space identifier. */
    readonly #spaceId: string;
    /** The human-readable space address. */
    readonly #spaceAddress: string;
    /** The authenticated caller. */
    readonly #caller: AccessContext;

    /** Create an MCP backend over one live `ObjectStore`. */
    constructor(options: ObjectStoreBackendOptions) {
        // bind the store, space, and authenticated caller
        this.#store = options.store;
        this.#spaceId = options.spaceId;
        this.#spaceAddress = options.spaceAddress ?? options.spaceId;
        this.#caller = options.caller;
    }

    /** Generate compact live instructions listing this space's installed objects and verbs. */
    async instructions(): Promise<string> {
        const entries = this.#store.objects.map(
            (type) => `${type.name} (${publicVerbs(type).join(", ")})`,
        );
        const catalog = entries.length === 0 ? "none" : entries.join("; ");

        return `Destack space '${this.#spaceAddress}'. Installed objects: ${catalog}. Call 'describe' for a verb's input schema before calling 'query' or 'call'.`;
    }

    /** Return this space as the single accessible space on a space-scoped backend. */
    async spaces(): Promise<readonly McpSpace[]> {
        return [{ id: this.#spaceId, address: this.#spaceAddress }];
    }

    /** List every public object type served in this space. */
    async objects(space?: string): Promise<readonly McpObject[]> {
        this.#requireSpace(space);

        return this.#store.objects.map((type) => ({
            name: type.name,
            plural: type.plural,
            package: type.package.name,
            verbs: publicVerbs(type),
        }));
    }

    /** Describe one object type's fields and public verb input schemas. */
    async describe(object: string, space?: string): Promise<McpObjectDetail> {
        // verify space and collect each field's kind and each public verb's JSON Schema
        this.#requireSpace(space);
        const type = this.#resolve(object);
        const fields = Object.keys(type.fields).map((name) => ({
            name,
            kind: type.fields[name]?.type ?? "unknown",
        }));
        const verbs = publicVerbs(type).map((name) => {
            // convert the verb's Zod schema to plain JSON Schema
            const declared = type.method(name);
            const raw: unknown = toJsonSchema(type.input(name));
            const inputSchema = schema.jsonObject().parse(raw);

            return { name, mutates: declared.mutates, inputSchema };
        });

        return {
            name: type.name,
            plural: type.plural,
            package: type.package.name,
            fields,
            verbs,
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

        return {
            text: result.text,
            isCorrected: result.isCorrected,
            hits: result.hits.map((hit) => ({
                reference: hit.reference,
                row: hit.row,
                relevance: hit.relevance,
                ...(hit.excerpt === undefined ? {} : { excerpt: hit.excerpt }),
            })),
            ...(result.facets === undefined ? {} : { facets: result.facets }),
        };
    }

    /** List rows of an object type via its declared list method. */
    async find(input: McpFindInput): Promise<JsonObject> {
        // verify space, locate the object's list method, and query the store
        this.#requireSpace(input.space);
        const type = this.#resolve(input.object);
        const listMethod =
            Object.keys(type.methods).find((name) => type.method(name).kind === "list") ??
            "findMany";
        const queryInput: Record<string, JsonValue> = {
            ...type.in(this.#spaceId),
            ...(input.where === undefined ? {} : { filter: input.where }),
            ...(input.order === undefined ? {} : { order: input.order }),
            ...(input.limit === undefined ? {} : { limit: input.limit }),
        };
        const call = type.call(listMethod, queryInput);
        const result = await this.#store.query(this.#caller, call, CallSite.client);

        return schema.jsonObject().parse(result);
    }

    /** Read one object by identifier via `get`. */
    async get(input: McpGetInput): Promise<JsonObject> {
        // verify space and query the store for the object by its scope and identifier
        this.#requireSpace(input.space);
        const type = this.#resolve(input.object);
        const call = type.call("get", { ...type.in(this.#spaceId), id: input.id });
        const result = await this.#store.query(this.#caller, call, CallSite.client);

        return schema.jsonObject().parse(result);
    }

    /** Invoke a read-only object method. */
    async query(input: McpCallInput): Promise<JsonValue> {
        // verify space, resolve verb, and refuse mutating verbs on the read-only query tool
        this.#requireSpace(input.space);
        const type = this.#resolve(input.object);
        const declared = this.#resolveVerb(type, input.verb);
        if (declared.mutates) {
            throw McpError.of(
                "VERB_INVALID",
                `verb '${input.verb}' on '${type.name}' is invalid: mutating verbs require 'call'`,
            );
        }
        const call = type.call(input.verb, this.#arguments(type, input));
        const result = await this.#store.query(this.#caller, call, CallSite.client);

        return schema.json().parse(result);
    }

    /** Invoke a mutating object method. */
    async call(input: McpCallInput): Promise<JsonValue> {
        // verify space, resolve verb, and refuse read-only verbs on the mutating call tool
        this.#requireSpace(input.space);
        const type = this.#resolve(input.object);
        const declared = this.#resolveVerb(type, input.verb);
        if (!declared.mutates) {
            throw McpError.of(
                "VERB_INVALID",
                `verb '${input.verb}' on '${type.name}' is invalid: read-only verbs require 'query'`,
            );
        }
        const call = type.call(input.verb, this.#arguments(type, input));
        const [result] = await this.#store.mutate(
            this.#caller,
            { id: RequestId.create(this.#store.environment), calls: [call] },
            { site: CallSite.client },
        );

        return result ?? null;
    }

    /** Read a `destack://<space>/<package>/<object>/<id>` resource as formatted JSON. */
    async readResource(uri: string): Promise<McpResourceContent> {
        const parsed = ResourceUri.parse(uri);
        const row = await this.get({
            object: `${parsed.package}:${parsed.object}`,
            id: parsed.id,
            space: parsed.space,
        });

        return {
            uri,
            mimeType: "application/json",
            text: JSON.stringify(row, null, 2),
        };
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

    /** Merge caller input with bound scope and optional target id, rejecting conflicting keys. */
    #arguments(type: ObjectType, input: McpCallInput): Record<string, JsonValue> {
        // reject caller input that attempts to override bound scope keys
        const bound = type.in(this.#spaceId);
        const provided = input.input ?? {};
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

    /** Resolve an object name (plain or `<package>:<name>`) against the store's live types. */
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
                type.package.name === qualifier ||
                type.package.id === qualifier
            );
        });

        // require one unambiguous match, hinting available objects when missing
        if (matches.length === 0) {
            const available = this.#store.objects.map((type) => type.name).join(", ");
            throw McpError.of(
                "OBJECT_NOT_FOUND",
                `object '${name}' not found: available objects are '${available}'`,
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

    /** Resolve a public verb on an object type, hinting available verbs when missing. */
    #resolveVerb(type: ObjectType, verb: string) {
        const available = publicVerbs(type);
        if (!available.includes(verb)) {
            throw McpError.of(
                "VERB_NOT_FOUND",
                `verb '${verb}' not found: available verbs on '${type.name}' are '${available.join(", ")}'`,
            );
        }

        return type.method(verb);
    }
}

/** List public method names on an object type, omitting package-internal methods. */
function publicVerbs(type: ObjectType): string[] {
    return Object.keys(type.methods).filter((name) => type.method(name).visibility !== "package");
}
