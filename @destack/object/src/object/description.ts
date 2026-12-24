import { Message, t } from "@destack/locale";
import { IconDeclaration } from "@destack/icon/declare";
import * as accessExports from "@destack/access";
import * as objectExports from "./exports.ts";
import { type GrantPermission, Policy, PolicySubject, PRESENT, WILDCARD } from "@destack/access";
import { TABLE, Table, DatabaseState, Placeholder } from "@destack/db";
import {
    defineKind,
    graph,
    Kind,
    KIND_JSON,
    type PackageId,
    PackageVersion,
} from "@destack/package";
import type { BuildReader, SpaceRole } from "@destack/package/manifest";
import { ResourceDeclaration } from "@destack/resource";
import {
    fromJsonSchema,
    present,
    schema,
    toJsonSchema,
    type JsonObject,
    JsonValue,
    Version,
} from "@destack/schema";
import { ObjectTypeReference } from "@destack/sync";
import { ObjectError } from "../error/error.ts";
import { field, Field, FIELD_MODIFIERS } from "../field/field.ts";
import { Method } from "../method/method.ts";
import { method } from "../method/builder.ts";
import { PackageDescription, SERVER_EXPORT } from "../declare/description.ts";
import { InstallationKind } from "../declare/binding.ts";
import { MethodDescription, ObjectType, type ObjectDefinition } from "./object.ts";
import { TEXT_READ } from "../text/policy.ts";
import { SYSTEM_TABLES } from "../stack/db.ts";
import { OBJECT_SCHEMAS } from "../trait/presentable.ts";

/** The description of a wildcard. */
const WILDCARD_DESCRIPTION = t`Read and change everything you can here.`;

/** The description of PRESENT. */
const PRESENT_DESCRIPTION = t`See the titles of everything you can read here.`;

/** The key with a described object's keys in written order, which sorted keys alone would lose. */
const ORDER_KEY = "$order";

/** The keys of a described object in written order. */
const KeyOrder = schema.array(schema.string());

/** The definition keys that may have lazy references, `*` for any and `[]` for list entries. */
const LAZY_PATHS: readonly (readonly string[])[] = [
    ["indexes", "*", "across"],
    ["constraints", "*", "references", "object"],
    ["contributes", "[]", "object"],
    ["provisioned", "states"],
];

/** The builders taking lazy function references, such as `field.reference(() => note)`. */
const LAZY_BUILDERS: ReadonlySet<string> = new Set(["reference"]);

/** The path of a value a package exports: the export's name, then the keys inside it. */
const ExportPath = schema.object({
    /** The exporting package. */
    package: schema.string().min(1),
    /** The export's name, then the keys inside it. */
    path: schema.array(schema.string().min(1)).min(1),
});
/** The path of a value a package exports. */
type ExportPath = schema.Infer<typeof ExportPath>;

/** The exports descriptions refer to by path: object's exports and its dependency access's. */
export class ExportIndex {
    /** The path of each exported code value: an export, an object's entry or a type's method. */
    readonly #paths = new Map<unknown, ExportPath>();
    /** The value at each recorded path, by the path's key. */
    readonly #values = new Map<string, unknown>();
    /** The index of the roots, built at the first call. */
    static #root: ExportIndex | undefined;

    /** Index the exports of module namespaces. */
    constructor(modules: Readonly<Record<string, Readonly<Record<string, unknown>>>>) {
        // record each export, entry of an exported plain object and method of an exported type, first path first
        for (const [name, module] of Object.entries(modules)) {
            for (const [key, value] of Object.entries(module)) {
                this.#record(value, { package: name, path: [key] });
                const type: ObjectType | undefined =
                    value instanceof ObjectType ? value : undefined;
                const entries =
                    type !== undefined
                        ? Object.entries(type.methods).map(
                              ([named, entry]) => [["methods", named], entry] as const,
                          )
                        : isRecord(value)
                          ? Object.entries(value).map(
                                ([nested, entry]) => [[nested], entry] as const,
                            )
                          : [];
                for (const [nested, entry] of entries) {
                    this.#record(entry, { package: name, path: [key, ...nested] });
                }
            }
        }
    }

    /** Index object's root exports and access's, once at the first call. */
    static root(): ExportIndex {
        ExportIndex.#root ??= new ExportIndex({
            "@destack/object": objectExports,
            "@destack/access": accessExports,
        });

        return ExportIndex.#root;
    }

    /** Find the path of an exported value, absent for one no indexed module exports. */
    locate(value: unknown): ExportPath | undefined {
        return this.#paths.get(value);
    }

    /** Read the value at a recorded export path, refusing any other. */
    resolve(path: ExportPath): unknown {
        return present(
            this.#values.get(ExportIndex.#key(path)),
            `the export ${path.package}#${path.path.join(".")}`,
        );
    }

    /** List the exported object types and policies. */
    declarations(): KnownDeclaration[] {
        return [...this.#paths.keys()].filter(
            (value): value is KnownDeclaration =>
                value instanceof ObjectType || value instanceof Policy,
        );
    }

    /** List the exported tables. */
    tables(): Table[] {
        return [...this.#paths.keys()].filter(isTable);
    }

    /** Record a code value's path once, leaving plain data, which descriptions write as it is. */
    #record(value: unknown, path: ExportPath): void {
        const isCode = typeof value === "function" || (typeof value === "object" && value !== null);
        const isData = Array.isArray(value) || (isRecord(value) && !Method.is(value));
        if (isCode && !isData) {
            this.#values.set(ExportIndex.#key(path), value);
            if (!this.#paths.has(value)) {
                this.#paths.set(value, path);
            }
        }
    }

    /** Key an export path by its package and keys. */
    static #key(path: ExportPath): string {
        return JSON.stringify([path.package, ...path.path]);
    }
}

/** A builder call as written: the builder's name and its arguments. */
export interface BuilderCall {
    /** The builder: a `field` or `method` function, or a modifier of an earlier result. */
    readonly builder: string;
    /** The arguments, in order. */
    readonly arguments: readonly unknown[];
}

/** A declaration a description may refer to: an object type or a policy. */
export type KnownDeclaration = ObjectType | Policy;

/** An object type as data: its package and its definition as written, its special values tagged. */
const objectDescription = schema.object({
    /** The type's name, the name of its declaration. */
    name: schema.string().min(1),
    /** The declaring package. */
    package: PackageVersion,
    /** The definition as written beside its name, special values tagged. */
    definition: schema.jsonObject(),
    /** The methods callers call, by name, which releases compare for earlier callers. */
    methods: schema.record(schema.string().min(1), MethodDescription),
    /** The JSON Schema parts the methods share, as `#/$defs/<name>` refers to them. */
    schemas: schema.record(schema.string().min(1), schema.jsonObject()),
});

/** How a person reads each permission every type may take, with the objects at `{}`. */
const PERMISSION_PHRASES: Readonly<Record<string, string>> = {
    read: "See {}",
    list: "See {}",
    create: "Create {}",
    write: "Change {}",
    manage: "Manage {}",
    delete: "Delete {}",
    comment: "Comment on {}",
    react: "React to {}",
    tag: "Tag {}",
    link: "Link {}",
    assign: "Assign {}",
    subscribe: "Subscribe to {}",
    activity: "See the activity of {}",
    member: "Act as a member of {}",
    [TEXT_READ]: "Read the text of {}",
};

/** The descriptions a type declares of its permissions, by permission. */
const DeclaredDescriptions = schema.record(schema.string(), Message);

/** The kind of the declarations `defineObject` makes, which object defines. */
export const OBJECT_KIND = defineKind({ name: "object", description: objectDescription });

/** A policy subject as a description encodes it: its policy, relation and wildcard. */
const POLICY_SUBJECT = schema.object({
    policy: schema.object({ $policy: ObjectTypeReference }),
    relation: schema.string().nullable(),
    isWildcard: schema.boolean(),
});

/** A scope as a description encodes it, read as the reference of its object type or its policy. */
const EncodedScope = schema
    .union([
        schema.object({ $object: ObjectTypeReference }),
        schema.object({ $policy: ObjectTypeReference }),
    ])
    .transform((scope) => ("$object" in scope ? scope.$object : scope.$policy));

/** An object type as data, with the verbs reading a description. */
export const ObjectDescription = Object.assign(objectDescription, {
    /** Encode an object type as data. */
    of(type: ObjectType): ObjectDescription {
        // require a valid type, then tag the definition's special values, with its name beside it
        type.requireValid();
        const { source } = type;
        const { name: _name, ...definition } = Position.root(type.name).encodeObject(source);

        return {
            name: type.name,
            package: identity(type.package),
            definition,
            ...type.describeMethods(),
        };
    },

    /** Read a method's input or output as a standalone JSON Schema. */
    payload(description: ObjectDescription, name: string, side: "input" | "output"): JsonObject {
        const described = present(
            description.methods[name],
            `the method ${description.name}.${name}`,
        );

        return { ...described[side], $defs: description.schemas };
    },

    /** Key a description's type by its policy: the type's, or the principal kind it represents. */
    key(description: ObjectDescription): string {
        return ObjectTypeReference.key(ObjectDescription.reference(description));
    },

    /** Read a description's type reference, the represented principal's first. */
    reference(description: ObjectDescription): ObjectTypeReference {
        const { represents } = description.definition;

        return represents === undefined
            ? { packageId: description.package.id, type: description.name }
            : schema.object({ $policy: ObjectTypeReference }).parse(represents).$policy;
    },

    /** Read the name of the resource kind a description's type provisions, absent for none. */
    provisionedKind(description: ObjectDescription): string | undefined {
        return DescribedDefinition.parse(description.definition).provisioned?.kind.$kind.name;
    },

    /** Report whether a description's rows live in a space: in any scope or a space among them. */
    isInSpace(description: ObjectDescription): boolean {
        const { packageId, name } = accessExports.principal.space.definition;
        const scopes = [description.definition["scope"] ?? []].flat();

        return (
            scopes.length === 0 ||
            scopes.some((scope) => {
                const reference = EncodedScope.safeParse(scope).data;

                return reference?.packageId === packageId && reference.type === name;
            })
        );
    },

    /** Describe a granted permission as a person reads it, absent where its type is unknown. */
    explain(
        permission: GrantPermission["permission"],
        find: (reference: ObjectTypeReference) => ObjectDescription | undefined,
    ): Message | undefined {
        // explain a wildcard
        if (permission === WILDCARD) {
            return WILDCARD_DESCRIPTION;
        }
        // explain PRESENT
        else if (permission === PRESENT) {
            return PRESENT_DESCRIPTION;
        }
        // describe one type's permission
        else {
            const { packageId, type, name } = permission;
            const description = find({ packageId, type });

            return description === undefined
                ? undefined
                : ObjectDescription.describe(description, name);
        }
    },

    /** Describe a type's permission as a person reads it: as declared, else from its phrase. */
    describe(description: ObjectDescription, permission: string): Message {
        // take the type's own description of the permission
        const raw = description.definition["descriptions"];
        const declared =
            raw === undefined ? undefined : DeclaredDescriptions.parse(readOrdered(raw));
        const own = declared?.[permission];
        if (own !== undefined) {
            return own;
        }
        // write one from the permission's phrase, else its name, and the plural, split into words
        else {
            const plural = schema
                .string()
                .parse(description.definition["plural"])
                .replaceAll(/([a-z])([A-Z])/gu, "$1 $2")
                .toLowerCase();
            const named = `${permission.charAt(0).toUpperCase()}${permission.slice(1)} {}`;
            const phrase = PERMISSION_PHRASES[permission] ?? named;

            return {
                package: description.package.id,
                id: `permission.${description.name}.${permission}`,
                source: phrase.replace("{}", plural),
                values: {},
            };
        }
    },

    /** Read the object descriptions a build declares. */
    async read(build: BuildReader): Promise<ObjectDescription[]> {
        const declared = await OBJECT_KIND.read(build);

        return declared.map((each) => each.description);
    },

    /** Describe the tables some packages' types keep, declared from descriptions alone. */
    tables(
        descriptions: readonly ObjectDescription[],
        packages: readonly PackageId[],
        known: Iterable<KnownDeclaration> = [],
    ): DatabaseState {
        // declare the types against each other and the known ones, and take the durable and events tables
        const declared = ObjectTypePool.of(known).declare(descriptions);
        const stored = declared.filter(
            (type) => type.storage === "durable" || type.storage === "events",
        );

        // add the system tables a store of durable objects keeps
        const isDurable = stored.some((type) => type.storage === "durable");
        const tables = Table.affected([
            ...(isDurable ? SYSTEM_TABLES : []),
            ...stored.flatMap((type) => type.tables),
        ]);

        // describe them beside the known types' tables that cascade from theirs
        return DatabaseState.of([...tables], { packages });
    },

    /** Classify how a space installs a build: as a server, a protocol, or not at all. */
    space(
        declarations: readonly Pick<graph.Declaration, "kind" | "kindPackageId" | "description">[],
        outputs: Readonly<Record<string, { readonly exports: Readonly<Record<string, unknown>> }>>,
    ): SpaceRole | undefined {
        // leave libraries and packages without space objects uninstalled
        const declared = PackageDescription.find(declarations);
        const types = ObjectDescription.installed(declarations);
        if (declared === undefined || !types.some((type) => ObjectDescription.isInSpace(type))) {
            return undefined;
        }
        const isServing = Object.values(outputs).some((output) =>
            Object.hasOwn(output.exports, SERVER_EXPORT),
        );

        return isServing ? "server" : "protocol";
    },

    /** Collect the static resource states a build's declarations require, by resource name. */
    states(
        declarations: readonly Pick<
            graph.Declaration,
            "kind" | "kindPackageId" | "provisioned" | "description"
        >[],
        tables?: DatabaseState["tables"],
    ): Record<string, JsonObject> {
        // include the main database tables when present
        const states: Record<string, JsonObject> = {};
        if (tables !== undefined && (tables.sqlite.length > 0 || tables.postgresql.length > 0)) {
            states["main"] = { tables };
        }

        // include each static stateful resource declaration, leaving installation bindings to image time
        for (const declaration of declarations) {
            if (declaration.provisioned === true && !InstallationKind.has(declaration)) {
                const { name, spec: _spec, ...state } = declaration.description;
                if (Object.keys(state).length > 0) {
                    states[schema.string().parse(name)] = state;
                }
            }
        }

        return states;
    },

    /** Read the object descriptions among an installation's declarations. */
    installed(
        declarations: readonly Pick<graph.Declaration, "kind" | "kindPackageId" | "description">[],
    ): ObjectDescription[] {
        return declarations
            .filter((entry) => OBJECT_KIND.has(entry))
            .map((entry) => ObjectDescription.parse(entry.description));
    },

    /** Decode a description's definition against the known declarations, its methods built. */
    decode(description: ObjectDescription, known: ObjectTypePool): ObjectDefinition {
        // read the hosts as a list, also where an earlier release wrote one host alone
        const { on } = description.definition;
        const hosts = on === undefined ? {} : { on: [on].flat() };
        const definition = { ...description.definition, ...hosts, name: description.name };

        return readDefinition(known.decode(definition));
    },
});
/** An object type as data. */
export type ObjectDescription = schema.Infer<typeof objectDescription>;

/** The object types and policies descriptions are declared against, by reference key. */
export class ObjectTypePool {
    /** The object types, by reference key. */
    readonly objects = new Map<string, ObjectType>();
    /** The policies, those of the object types included, by reference key. */
    readonly policies = new Map<string, Policy>();
    /** The exports descriptions refer to by path. */
    readonly exports = ExportIndex.root();
    /** The tables object types map, by SQL name: the known types' and the exported ones. */
    readonly tables = new Map<string, Table>(
        this.exports.tables().map((table) => [table[TABLE].sqlName, table]),
    );
    /** The description of each object type, as given or encoded once. */
    readonly #descriptions = new WeakMap<ObjectType, ObjectDescription>();
    /** The exported declarations alone, pooled at the first question about them. */
    #exported: ObjectTypePool | undefined;

    /** Pool known declarations beside the exported ones. */
    static of(known: Iterable<KnownDeclaration>): ObjectTypePool {
        const declarations = new ObjectTypePool();
        for (const declaration of [...declarations.exports.declarations(), ...known]) {
            declarations.add(declaration);
        }

        return declarations;
    }

    /** Add a declaration, such as an object type a description just declared. */
    add(declaration: KnownDeclaration): void {
        if (declaration instanceof ObjectType) {
            const key = ObjectTypeReference.key(declaration.typeReference);
            this.objects.set(key, declaration);
        } else {
            this.policies.set(ObjectTypeReference.key(declaration.typeReference), declaration);
        }
    }

    /** Declare object types from descriptions and add them, each once its references are known. */
    declare(descriptions: readonly ObjectDescription[]): ObjectType[] {
        // declare each type once the types and policies of the same descriptions it refers to now are
        //  declared, as their tables and policies are the ones its own refer to
        const pending = new Map(descriptions.map((each) => [ObjectDescription.key(each), each]));
        const declared = new Map<string, ObjectType>();
        while (pending.size > 0) {
            const ready = [...pending].filter(([key, each]) =>
                ObjectTypePool.#references(each.definition, false).every(({ reference, kind }) => {
                    const referred = ObjectTypeReference.key(reference);

                    return (
                        referred === key ||
                        !pending.has(referred) ||
                        (kind === "policies" &&
                            (this.policies.has(referred) || this.objects.has(referred)))
                    );
                }),
            );
            if (ready.length === 0) {
                throw ObjectError.of(
                    "DECLARATION_INVALID",
                    `object types '${[...pending.keys()].join(", ")}' are invalid: one reference must be lazy, as they refer to each other`,
                );
            }
            for (const [key, each] of ready) {
                const type = this.#declare(key, each);
                this.#descriptions.set(type, each);
                this.add(type);
                declared.set(key, type);
                pending.delete(key);
            }
        }

        return descriptions.map((each) =>
            present(declared.get(ObjectDescription.key(each)), "the declared type"),
        );
    }

    /** Take the description an earlier process stored of a pooled type at the same release. */
    recall(description: ObjectDescription): void {
        // leave source, whose types change within a version
        const type = this.objects.get(ObjectDescription.key(description));
        const { version } = description.package;
        const isSame = type?.package.version === version && Version.isRelease(version);
        if (type !== undefined && isSame) {
            this.#descriptions.set(type, description);
        }
    }

    /** Describe an object type as the description that declared it, else encode it once. */
    describe(type: ObjectType): ObjectDescription {
        // reuse its description, as a declared type never changes
        const known = this.#descriptions.get(type);
        const description = known ?? ObjectDescription.of(type);
        this.#descriptions.set(type, description);

        return description;
    }

    /** Declare one description, refusing one that breaks an invariant of this engine's types. */
    #declare(key: string, description: ObjectDescription): ObjectType {
        // refuse an invalid description, as no retry changes it
        try {
            const { methods, ...definition } = ObjectDescription.decode(description, this);

            return ObjectType.declare(
                { ...definition, ...(methods === undefined ? {} : { methods }) },
                { package: description.package },
            );
        } catch (error) {
            // NOTE #Suspicious: an engine bug's TypeError reads as an invalid declaration too, until rules throw their own error
            throw error instanceof TypeError
                ? ObjectError.of(
                      "DECLARATION_INVALID",
                      `object type '${key}' is invalid: ${error.message}`,
                      { cause: error },
                  )
                : error;
        }
    }

    /** List the types descriptions refer to that neither the pool nor the descriptions declare. */
    missing(descriptions: readonly ObjectDescription[]): ObjectTypeReference[] {
        const described = new Set(descriptions.map((each) => ObjectDescription.key(each)));
        const missing = descriptions
            .flatMap((each) => this.references(each))
            .filter((reference) => !described.has(ObjectTypeReference.key(reference)));

        return [...new Map(missing.map((each) => [ObjectTypeReference.key(each), each])).values()];
    }

    /** List every type and policy a description refers to, lazy ones too. */
    static referencesOf(description: ObjectDescription): ObjectTypeReference[] {
        const references = ObjectTypePool.#references(description.definition, true).map(
            ({ reference }) => [ObjectTypeReference.key(reference), reference] as const,
        );

        return [...new Map(references).values()];
    }

    /** List the types and policies a description refers to that the pool lacks, lazy ones too. */
    references(description: ObjectDescription): ObjectTypeReference[] {
        const references = ObjectTypePool.#references(description.definition, true)
            .filter(({ reference, kind }) => {
                const key = ObjectTypeReference.key(reference);

                return !this[kind].has(key) && !(kind === "policies" && this.objects.has(key));
            })
            .map(({ reference }) => [ObjectTypeReference.key(reference), reference] as const);

        return [...new Map(references).values()];
    }

    /** List every type and policy a description refers to beyond the exported ones. */
    unexported(description: ObjectDescription): ObjectTypeReference[] {
        return this.#exports().references(description);
    }

    /** Report whether a reference is to an exported object type. */
    isExported(reference: ObjectTypeReference): boolean {
        return this.#exports().objects.has(ObjectTypeReference.key(reference));
    }

    /** Pool the exported declarations alone, once. */
    #exports(): ObjectTypePool {
        return (this.#exported ??= ObjectTypePool.of([]));
    }

    /** Report whether the pool knows a type or policy by its reference. */
    has(reference: ObjectTypeReference): boolean {
        const key = ObjectTypeReference.key(reference);

        return this.policies.has(key) || this.objects.has(key);
    }

    /** Rebuild a description's values, resolving each tag against the pool, a named schema once. */
    decode(value: JsonValue, named = new Map<string, schema.Schema<JsonValue>>()): unknown {
        // take plain values as they are
        if (value === null || typeof value !== "object") {
            return value;
        }
        // rebuild each entry of a list
        else if (isList(value)) {
            return value.map((entry) => this.decode(entry, named));
        }

        // resolve a tag, or rebuild a plain object's entries in the order it was written with
        const { [ORDER_KEY]: order, ...entries } = value;
        const tag = Object.keys(entries).find((key) => key.startsWith("$"));
        const keys = order === undefined ? Object.keys(entries) : KeyOrder.parse(order);

        return tag === undefined
            ? Object.fromEntries(keys.map((key) => [key, this.decode(entries[key] ?? null, named)]))
            : this.#decodeTag(tag, entries[tag], named);
    }

    /** Resolve one tagged value. */
    #decodeTag(
        tag: string,
        value: JsonValue | undefined,
        named: Map<string, schema.Schema<JsonValue>>,
    ): unknown {
        switch (tag) {
            case "$object":
                return this.#require(this.objects, value, "object type");
            case "$policy":
                return this.#requirePolicy(value);
            case "$subject":
                return this.#decodeSubject(value);
            case "$table":
                return this.#requireTable(value);
            case "$kind":
                return Kind.fromJSON(value);
            case "$resource":
                return ResourceDeclaration.fromJSON(value);
            case "$lazy":
                return () => this.decode(present(value, "the lazy declaration"), named);
            case "$schema":
                return fromJsonSchema(schema.jsonObject().parse(value), OBJECT_SCHEMAS, named);
            case "$field":
                return this.#replay(field, FIELD_MODIFIERS, BuilderCalls.parse(value), named);
            case "$method":
                return this.#replay(method, [], BuilderCalls.parse(value), named);
            case "$export":
                return this.exports.resolve(ExportPath.parse(value));
            default:
                throw new TypeError(`a description has an unknown tag '${tag}'`);
        }
    }

    /** Rebuild a policy's subjects from their policy, relation and wildcard. */
    #decodeSubject(value: JsonValue | undefined): PolicySubject {
        // resolve the subject's policy in the pool
        const { policy, relation, isWildcard } = POLICY_SUBJECT.parse(value);
        const resolved = this.#requirePolicy(policy.$policy);

        return new PolicySubject(resolved, relation ?? undefined, isWildcard);
    }

    /** Replay a chain of builder calls: one of the given builders, then modifiers of its result. */
    #replay(
        builders: object,
        modifiers: readonly string[],
        calls: schema.Infer<typeof BuilderCalls>,
        named: Map<string, schema.Schema<JsonValue>>,
    ): unknown {
        // call the builder, then each modifier on what it built
        const [first, ...rest] = calls;
        let built = this.#invoke(builders, present(first, "the first builder call"), named);
        for (const each of rest) {
            if (!modifiers.includes(each.builder)) {
                throw new TypeError(
                    `a description modifies with '${each.builder}', which is not a modifier`,
                );
            }
            built = this.#invoke(built, each, named);
        }

        return built;
    }

    /** Call a builder its owner has, with the arguments decoded, refusing any other name. */
    #invoke(
        owner: unknown,
        built: schema.Infer<typeof BuilderCalls>[number],
        named: Map<string, schema.Schema<JsonValue>>,
    ): unknown {
        const builder: unknown =
            typeof owner === "object" && owner !== null
                ? Reflect.get(owner, built.builder)
                : undefined;
        if (typeof builder !== "function" || built.builder === "constructor") {
            throw new TypeError(`a description calls '${built.builder}', which is not a builder`);
        }

        return Reflect.apply(
            builder,
            owner,
            built.arguments.map((argument) => this.decode(argument, named)),
        );
    }

    /** List the type and policy references in a description's values, lazy ones when asked. */
    static #references(
        value: JsonValue,
        isLazyFollowed: boolean,
    ): { readonly reference: ObjectTypeReference; readonly kind: "objects" | "policies" }[] {
        // read nothing from plain values, and each entry of a list
        if (value === null || typeof value !== "object") {
            return [];
        } else if (isList(value)) {
            return value.flatMap((entry) => ObjectTypePool.#references(entry, isLazyFollowed));
        }
        // pass a type or policy reference
        else if ("$object" in value) {
            return [{ reference: ObjectTypeReference.parse(value["$object"]), kind: "objects" }];
        } else if ("$policy" in value) {
            return [{ reference: ObjectTypeReference.parse(value["$policy"]), kind: "policies" }];
        } else if ("$subject" in value) {
            return ObjectTypePool.#references(value["$subject"] ?? null, isLazyFollowed);
        }
        // follow a lazy reference only when asked, and every other entry
        else if ("$lazy" in value && !isLazyFollowed) {
            return [];
        }

        return JsonValue.values(value).flatMap((entry) =>
            ObjectTypePool.#references(entry, isLazyFollowed),
        );
    }

    /** Read a policy by its tagged reference, resolving object policies on first use. */
    #requirePolicy(value: JsonValue | undefined): Policy {
        // look up a cached policy first, else resolve an object type's policy on demand
        const reference = ObjectTypeReference.parse(value);
        const key = ObjectTypeReference.key(reference);
        const found = this.policies.get(key);
        if (found !== undefined) {
            return found;
        }
        const object = this.objects.get(key);
        if (object !== undefined) {
            const policy = object.policy;
            this.policies.set(key, policy);

            return policy;
        }

        return this.#require(this.policies, value, "policy");
    }

    /** Read a table by its tagged SQL name, resolving object tables on first miss. */
    #requireTable(value: JsonValue | undefined): Table {
        // find the table by its SQL name, indexing object tables lazily on first miss
        const name = schema.string().parse(value);
        let table = this.tables.get(name);
        if (table === undefined) {
            for (const object of this.objects.values()) {
                this.tables.set(object.table[TABLE].sqlName, object.table);
            }
            table = this.tables.get(name);
        }
        if (table === undefined) {
            throw new TypeError(
                `a description maps table '${name}', but no known type or loaded package maps it`,
            );
        }

        return table;
    }

    /** Read a declaration by its tagged reference, refusing one the pool lacks. */
    #require<Value>(
        declarations: ReadonlyMap<string, Value>,
        value: JsonValue | undefined,
        noun: string,
    ): Value {
        // look the reference up, refusing one the pool lacks
        const key = ObjectTypeReference.key(ObjectTypeReference.parse(value));
        const declaration = declarations.get(key);
        if (declaration === undefined) {
            throw new TypeError(`a description refers to unknown ${noun} '${key}'`);
        }

        return declaration;
    }
}

/** Where a value sits in a definition being described, which encodes the values found there. */
class Position {
    /** The path messages show, such as `task.indexes.name.across`. */
    readonly path: string;
    /** The keys from the definition's root, absent inside a builder's arguments. */
    readonly keys: readonly string[] | undefined;
    /** Whether the value may be a lazy reference to types or policies declared later. */
    readonly isLazy: boolean;
    /** The exports code values are written as paths of. */
    readonly exports: ExportIndex;

    /** Place a value at a path, under definition keys, lazy or not. */
    constructor(
        path: string,
        keys: readonly string[] | undefined,
        isLazy: boolean,
        exports: ExportIndex,
    ) {
        // store the path, keys, laziness and exports
        this.path = path;
        this.keys = keys;
        this.isLazy = isLazy;
        this.exports = exports;
    }

    /** Place a definition's root at its type's name. */
    static root(name: string): Position {
        return new Position(name, [], false, ExportIndex.root());
    }

    /** Place an entry: its path, definition keys and whether it may be lazy. */
    entry(key: string, path: string): Position {
        const keys = this.keys === undefined ? undefined : [...this.keys, key];
        const isLazy =
            keys !== undefined &&
            LAZY_PATHS.some(
                (pattern) =>
                    pattern.length === keys.length &&
                    pattern.every((each, offset) => each === "*" || each === keys[offset]),
            );

        return new Position(path, keys, isLazy, this.exports);
    }

    /** Tag a plain object's special values, refusing keys that start like a tag. */
    encodeObject(value: object): JsonObject {
        // refuse keys that start like a tag
        const entries = Object.entries(value).filter(([, entry]) => entry !== undefined);
        if (entries.some(([key]) => key.startsWith("$"))) {
            throw new TypeError(
                `'${this.path}' has a key starting with $, which is reserved for tags`,
            );
        }

        // tag each present entry
        const tagged = Object.fromEntries(
            entries.map(([key, entry]) => [
                key,
                this.entry(key, `${this.path}.${key}`).encode(entry),
            ]),
        );

        // write the keys' order beside them unless sorted keys already have it, as canonical JSON sorts keys
        const keys = entries.map(([key]) => key);
        const isSorted = keys.every((key, index) => index === 0 || (keys[index - 1] ?? "") < key);

        return isSorted ? tagged : { ...tagged, [ORDER_KEY]: keys };
    }

    /** Tag a value's types, exported code, fields, methods, schemas, kinds and buckets. */
    encode(value: unknown): JsonValue {
        // find the value's export path, then take plain data as it is
        const exported = this.exports.locate(value);
        if (
            value === null ||
            typeof value === "string" ||
            typeof value === "number" ||
            typeof value === "boolean"
        ) {
            return value;
        } else if (Array.isArray(value)) {
            return value.map((entry, offset) =>
                this.entry("[]", `${this.path}[${offset}]`).encode(entry),
            );
        }
        // tag types and policies by reference, another package's table by its name, kinds and buckets as data
        else if (isTable(value)) {
            return { $table: value[TABLE].sqlName };
        } else if (value instanceof ObjectType) {
            return { $object: value.typeReference };
        } else if (value instanceof Policy) {
            return { $policy: value.typeReference };
        } else if (value instanceof PolicySubject) {
            return {
                $subject: {
                    policy: { $policy: value.policy.typeReference },
                    relation: value.relation ?? null,
                    isWildcard: value.isWildcard,
                },
            };
        } else if (value instanceof Kind) {
            return { $kind: value.toJSON() };
        } else if (value instanceof ResourceDeclaration) {
            return { $resource: value.toJSON() };
        }
        // write a declared icon as its reference, which views draw from its package
        else if (value instanceof IconDeclaration) {
            return this.encodeObject({ package: value.package, name: value.name });
        }
        // write exported code as its export path, preserving its identity
        else if (exported !== undefined) {
            return { $export: exported };
        }
        // write a placeholder, such as `me.id` or a time, in the JSON form conditions read
        else if (value instanceof Placeholder) {
            return { placeholder: schema.string().parse(value.placeholder) };
        }
        // tag fields, methods and schemas by how they were built
        else if (value instanceof Field) {
            return { $field: value.describe().map((call) => this.encodeCall(call)) };
        } else if (Method.is(value) && value.source !== undefined) {
            return { $method: [this.encodeCall(value.source)] };
        } else if (value instanceof schema.Schema) {
            return { $schema: JsonValue.object(toJsonSchema(value, OBJECT_SCHEMAS)) };
        }
        // tag a lazy reference where the definition takes one
        else if (typeof value === "function" && this.isLazy) {
            return this.#encodeLazy(value);
        }

        // tag a plain object's entries, and refuse other code
        if (Method.is(value)) {
            throw new TypeError(`'${this.path}' has code; declare it with defineHandler`);
        } else if (typeof value === "object" && Object.getPrototypeOf(value) === Object.prototype) {
            return this.encodeObject(value);
        } else {
            throw new TypeError(
                `a description cannot store '${this.path}': no loaded package exports it`,
            );
        }
    }

    /** Tag a builder call, its arguments tagged and trailing absent ones left out. */
    encodeCall(call: BuilderCall): JsonObject {
        // leave out trailing absent arguments
        const written = [...call.arguments];
        while (written.length > 0 && written.at(-1) === undefined) {
            written.pop();
        }

        // tag each argument, a lazy reference where the builder takes one
        const isLazy = LAZY_BUILDERS.has(call.builder);

        return {
            builder: call.builder,
            arguments: written.map((argument, offset) =>
                new Position(
                    `${this.path}.${call.builder}[${offset}]`,
                    undefined,
                    isLazy,
                    this.exports,
                ).encode(argument),
            ),
        };
    }

    /** Tag a lazy reference by its returned types or policies, refusing other returns. */
    #encodeLazy(value: Function): JsonValue {
        // resolve the reference, refusing one returning anything but types or policies
        const resolved: unknown = Reflect.apply(value, undefined, []);
        const returned = Array.isArray(resolved) ? resolved : [resolved];
        if (
            returned.length === 0 ||
            !returned.every((each) => each instanceof ObjectType || each instanceof Policy)
        ) {
            throw new TypeError(`'${this.path}' returns no object types or policies`);
        }

        return { $lazy: new Position(this.path, this.keys, false, this.exports).encode(resolved) };
    }
}

/** A chain of builder calls as data. */
const BuilderCalls = schema
    .array(
        schema.object({ builder: schema.string().min(1), arguments: schema.array(schema.json()) }),
    )
    .min(1);

/** The fields of a described definition that stack documents read: plural, storage and kind. */
const DescribedDefinition = schema.looseObject({
    /** The type's plural, the document key of its declarations. */
    plural: schema.string(),
    /** Where the type's objects live: a name, or settings with their kind, durable when absent. */
    storage: schema
        .union([schema.string(), schema.looseObject({ kind: schema.string() })])
        .exactOptional(),
    /** The resource kind the type provisions, absent on a type provisioning none. */
    provisioned: schema
        .looseObject({ kind: schema.looseObject({ $kind: KIND_JSON }) })
        .exactOptional(),
});

/** Read a decoded definition. */
function readDefinition(decoded: unknown): ObjectDefinition;
/**
 * Read a decoded definition as the definition it encodes, which decoding rebuilds exactly.
 *
 * NOTE #Architecture: the definition cast in reverse, as defineObject states its type.
 */
function readDefinition(decoded: unknown): unknown {
    schema.looseObject({ name: schema.string(), plural: schema.string() }).parse(decoded);

    return decoded;
}

/** Read described JSON as plain JSON, each object's keys in written order without the order key. */
function readOrdered(value: JsonValue): JsonValue {
    // take plain values as they are, and each entry of a list
    if (value === null || typeof value !== "object") {
        return value;
    } else if (isList(value)) {
        return value.map((entry) => readOrdered(entry));
    }

    // order an object's entries as written
    const { [ORDER_KEY]: order, ...entries } = value;
    const keys = order === undefined ? Object.keys(entries) : KeyOrder.parse(order);

    return Object.fromEntries(keys.map((key) => [key, readOrdered(entries[key] ?? null)]));
}

/** Decide whether a JSON value is a list. */
function isList(value: readonly JsonValue[] | JsonObject): value is readonly JsonValue[] {
    return Array.isArray(value);
}

/** Read only a package's identity. */
function identity(owner: PackageVersion): PackageVersion {
    return { id: owner.id, name: owner.name, version: owner.version };
}

/** Report whether a value is a plain object or a module namespace, which export paths read. */
function isRecord(value: unknown): value is Readonly<Record<string, unknown>> {
    const prototype: unknown =
        typeof value === "object" && value !== null ? Object.getPrototypeOf(value) : undefined;

    return prototype === Object.prototype || prototype === null;
}

/** Check that a value is a table, which descriptions name instead of encoding. */
function isTable(value: unknown): value is Table {
    return typeof value === "object" && value !== null && TABLE in value;
}
