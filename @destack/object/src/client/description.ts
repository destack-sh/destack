import { type graph, Kind, type PackageId } from "@destack/package";
import { type Digest, nth, present, type schema } from "@destack/schema";
import { ObjectTypeReference } from "@destack/sync";
import { Action } from "../declare/action.ts";
import { ACTION_KIND, PACKAGE_KIND, type PackageDescription } from "../declare/description.ts";
import { ObjectDescription, ObjectTypePool } from "../object/description.ts";
import { ObjectType } from "../object/object.ts";
import type { Layout } from "../presentation/layout.ts";
import type { ObjectRemote } from "../replica/remote.ts";
import type {
    ObjectTypeRequest,
    PackageImplementationDescription,
    StoreDescription,
} from "../replica/replica.ts";

/** The store a description reads its unknown types and builds from. */
export interface ObjectStoreReader {
    /** Read a build's declarations of a kind. */
    readonly declarations: (
        build: Digest,
        kind: Kind["identity"],
        signal?: AbortSignal,
    ) => Promise<graph.Declaration[]>;
    /** Describe the object types of a request, without those it knows. */
    readonly types: (request: ObjectTypeRequest) => Promise<ObjectDescription[]>;
}

/** A layout with the type it lists. */
export interface TypeLayout {
    /** The type's reference and the layout's name. */
    readonly key: string;
    /** The type. */
    readonly type: ObjectType;
    /** One of the type's layouts. */
    readonly layout: Layout;
}

/** What a store serves, as it describes itself: its packages, types and declarations. */
export class ObjectStoreDescription {
    /** The digest of the packages, which changes when they change. */
    readonly digest: Digest;
    /** The packages the store serves, with their builds and listed types. */
    readonly packages: readonly PackageImplementationDescription[];
    /** The object types declared so far: the ones its reader knew and the ones used since. */
    readonly pool: ObjectTypePool;

    /** The store reading unknown types and builds. */
    readonly #reader: ObjectStoreReader | undefined;
    /** The types read so far with their attachments, by reference key. */
    readonly #types = new Map<string, ObjectType>();
    /** The fetched descriptions not yet declared, by reference key. */
    readonly #pending = new Map<string, ObjectDescription>();
    /** The types the next request describes, by reference key. */
    readonly #lacking = new Map<string, ObjectTypeReference>();
    /** The last request for descriptions, which the next one follows. */
    #described: Promise<void> = Promise.resolve();
    /** The declarations of each build read so far, by its digest and their kind. */
    readonly #builds = new Map<string, Promise<readonly graph.Declaration[]>>();

    /** Set a store's description, the known types and the reader of the rest. */
    constructor(description: StoreDescription, pool: ObjectTypePool, reader?: ObjectStoreReader) {
        // set the description, the types and where the others come from
        this.digest = description.digest;
        this.packages = description.packages;
        this.pool = pool;
        this.#reader = reader;
    }

    /** Describe what a remote's store serves. */
    static async read(
        remote: Pick<ObjectRemote, "describe" | "declarations" | "types">,
        scope: string,
        known: readonly ObjectType[] = [],
    ): Promise<ObjectStoreDescription> {
        // describe the scope's store, then read its types and builds there too
        const described = await remote.describe(scope);
        const reader: ObjectStoreReader = {
            declarations: (build, kind, signal) => remote.declarations(scope, build, kind, signal),
            types: (request) => remote.types(scope, request),
        };

        return new ObjectStoreDescription(described, ObjectTypePool.of(known), reader);
    }

    /** Read a listed type with the attachments its traits take in this store. */
    async type(reference: ObjectTypeReference): Promise<ObjectType> {
        // take a type read before
        const key = ObjectTypeReference.key(reference);
        const read = this.#types.get(key);
        if (read !== undefined) {
            return read;
        }

        // list the attachment types the store lists
        const declared = await this.#declare(reference);
        const listed = new Set(
            this.packages.flatMap(({ types }) =>
                types.map((entry) => ObjectTypeReference.key(entry)),
            ),
        );
        const attaching = [...this.pool.objects.values()].filter(
            (type) =>
                type.on !== undefined &&
                !type.same(declared) &&
                listed.has(ObjectTypeReference.key(type.typeReference)),
        );

        // attach them by its traits, as the store's catalog does
        const [first] = ObjectType.compose([declared, ...attaching]);
        const type = this.#types.get(key) ?? present(first, `the type ${reference.type}`);
        this.#types.set(key, type);

        return type;
    }

    /** Declare a listed type on its first use: a known one, else as the store describes it. */
    async #declare(reference: ObjectTypeReference): Promise<ObjectType> {
        // take a type the reader knows or declared before
        const { packageId, type } = reference;
        const key = ObjectTypeReference.key({ packageId, type });
        const known = this.pool.objects.get(key);
        if (known !== undefined) {
            return known;
        }

        // read a missing description with the next request
        if (!this.#pending.has(key)) {
            if (this.#lacking.size === 0) {
                const describe = () => this.#describe();
                this.#described = this.#described.then(describe, describe);
            }
            this.#lacking.set(key, { packageId, type });
            await this.#described;
        }

        // declare only the requested type, its transitive references and attaching types
        this.#declareClosure([
            key,
            ...[...this.#pending.entries()]
                .filter(([, each]) => each.definition["on"] !== undefined)
                .map(([eachKey]) => eachKey),
        ]);

        return present(this.pool.objects.get(key), `the type ${type} of ${packageId}`);
    }

    /** Read the descriptions of the lacking types in one request, their siblings raw until used. */
    async #describe(): Promise<void> {
        // take the types no earlier request described
        const known = new Set([...this.pool.objects.keys(), ...this.#pending.keys()]);
        const types = [...this.#lacking].filter(([key]) => !known.has(key));
        this.#lacking.clear();
        if (types.length === 0) {
            return;
        }

        // describe them without the known types
        const reader = present(this.#reader, "the reader of the store's types");
        const described = await reader.types({
            types: types.map(([, reference]) => reference),
            known: [...known],
        });
        for (const each of described) {
            this.#pending.set(ObjectDescription.key(each), each);
        }
    }

    /** List the declared types near a type, declaring any pending referrers first. */
    near(type: ObjectType): ObjectType[] {
        // declare any pending descriptions that refer to this type, such as rollup targets
        const targetKey = ObjectTypeReference.key(type.typeReference);
        const referrers = [...this.#pending.entries()]
            .filter(([, each]) =>
                ObjectTypePool.referencesOf(each).some(
                    (reference) => ObjectTypeReference.key(reference) === targetKey,
                ),
            )
            .map(([eachKey]) => eachKey);
        if (referrers.length > 0) {
            this.#declareClosure(referrers);
        }

        // collect the type, its attachments, its referenced types and any non-export store types
        const exported = new Set(
            this.pool.exports
                .declarations()
                .filter((each) => each instanceof ObjectType)
                .map((each) => ObjectTypeReference.key(each.typeReference)),
        );
        const selected = new Map<string, ObjectType>();
        const queue: ObjectType[] = [
            type,
            ...[...this.pool.objects.entries()]
                .filter(([key]) => !exported.has(key))
                .map(([, each]) => each),
        ];
        while (queue.length > 0) {
            const current = queue.pop();
            if (current === undefined) {
                continue;
            }
            const currentKey = ObjectTypeReference.key(current.typeReference);
            if (selected.has(currentKey)) {
                continue;
            }
            selected.set(currentKey, current);
            for (const { object } of current.attachments) {
                queue.push(object);
            }
            const parent = current.parent?.object;
            if (parent !== undefined && parent !== "any") {
                queue.push(parent);
            }
            for (const field of Object.values(current.fields)) {
                const target = field.target?.();
                if (target !== undefined) {
                    queue.push(target);
                }
            }
        }

        return [...selected.values()];
    }

    /** Declare a subset of pending descriptions with all transitive pending references. */
    #declareClosure(roots: readonly string[]): void {
        // collect each pending root and every pending type it refers to transitively
        const needed: ObjectDescription[] = [];
        const queued = new Set<string>();
        const queue = [...roots];
        while (queue.length > 0) {
            const currentKey = queue.pop();
            if (currentKey === undefined || queued.has(currentKey)) {
                continue;
            }
            const pending = this.#pending.get(currentKey);
            if (pending === undefined) {
                continue;
            }
            queued.add(currentKey);
            needed.push(pending);
            for (const reference of this.pool.references(pending.definition)) {
                const referredKey = ObjectTypeReference.key(reference);
                if (this.#pending.has(referredKey) && !queued.has(referredKey)) {
                    queue.push(referredKey);
                }
            }
        }
        if (needed.length === 0) {
            return;
        }
        for (const each of needed) {
            this.#pending.delete(ObjectDescription.key(each));
        }
        this.pool.declare(needed);
    }

    /** Declare the types a package lists, by name. */
    async types(packageId: PackageId): Promise<Record<string, ObjectType>> {
        // take the package's own listed types
        const listed = this.packages
            .filter((each) => each.packageId === packageId)
            .flatMap((each) => each.types)
            .filter((entry) => entry.packageId === packageId);
        const names = [...new Set(listed.map((entry) => entry.type))];

        // declare each on its first use
        const types = await Promise.all(names.map((type) => this.type({ packageId, type })));

        return Object.fromEntries(names.map((name, index) => [name, nth(types, index)]));
    }

    /** List the layouts of a served app's types. */
    async layouts(implementation: PackageImplementationDescription): Promise<TypeLayout[]> {
        // skip the engine's packages, which offer no views
        const declared = await this.package(implementation);
        if (declared === undefined || declared.views.length === 0) {
            return [];
        }

        // take the layouts of its types
        const types = await this.types(implementation.packageId);

        return Object.values(types).flatMap((type) =>
            type.layouts.map((layout) => ({
                key: `${ObjectTypeReference.key(type.typeReference)}/${layout.name}`,
                type,
                layout,
            })),
        );
    }

    /** Select a package's declarations of a kind from its build, read by the kind's schema. */
    async declarations<Description extends schema.Schema>(
        implementation: PackageImplementationDescription,
        kind: Kind<Description>,
    ): Promise<graph.Declaration<schema.Output<Description>>[]> {
        // skip builds whose description lists no declarations of this kind
        const { build, kinds } = implementation;
        const { identity } = kind;
        if (
            kinds !== undefined &&
            !kinds.some(
                (entry) =>
                    entry.kindPackageId === identity.kindPackageId && entry.kind === identity.kind,
            )
        ) {
            return [];
        }

        // read each build's declarations of each kind once
        const key = `${build} ${Kind.key(identity.kindPackageId, identity.kind)}`;
        let read = this.#builds.get(key);
        if (read === undefined) {
            const reader = present(this.#reader, `the reader of build ${build}`);
            const reading = reader.declarations(build, identity);
            this.#builds.set(key, reading);
            read = reading;

            // read them again after a failure
            reading.catch(() => {
                if (this.#builds.get(key) === reading) {
                    this.#builds.delete(key);
                }
            });
        }

        return kind.select(await read);
    }

    /** Read a served package's declaration, absent for a library. */
    async package(
        implementation: PackageImplementationDescription,
    ): Promise<PackageDescription | undefined> {
        const [declared] = await this.declarations(implementation, PACKAGE_KIND);

        return declared?.description;
    }

    /** List the actions every served package declares that call a type's methods, on that type. */
    async actions(type: ObjectType): Promise<Action[]> {
        // read only the packages whose build declares actions targeting this type
        const { packageId, type: name } = type.typeReference;
        const relevant = this.packages.filter(
            (implementation) =>
                implementation.actions === undefined ||
                implementation.actions.some(
                    (target) => target.packageId === packageId && target.type === name,
                ),
        );
        const listed = await Promise.all(
            relevant.map((implementation) => this.declarations(implementation, ACTION_KIND)),
        );
        const declared = listed
            .flat()
            .filter(
                ({ description }) =>
                    description.call?.packageId === packageId && description.call.type === name,
            );
        const types = new Map([[ObjectTypeReference.key(type.typeReference), type]]);
        for (const { description } of declared) {
            for (const input of description.call?.inputs ?? []) {
                for (const each of input.types === "any" ? [] : (input.types ?? [])) {
                    types.set(ObjectTypeReference.key(each), await this.type(each));
                }
            }
        }

        return declared.map((each) =>
            Action.of(each.name, each.description, (reference) =>
                present(
                    types.get(ObjectTypeReference.key(reference)),
                    `the type ${reference.type}`,
                ),
            ),
        );
    }
}
