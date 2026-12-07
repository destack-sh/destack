import { type graph, Kind } from "@destack/package";
import { type Digest, present, type schema } from "@destack/schema";
import { ObjectTypeReference } from "@destack/sync";
import { Action } from "../declare/action.ts";
import { ACTION_KIND } from "../declare/description.ts";
import { ObjectDescription, ObjectTypePool } from "../object/description.ts";
import type { ObjectType } from "../object/object.ts";
import type { Client } from "../procedure/index.ts";
import type {
    PackageImplementationDescription,
    StoreDescription,
    StoreProcedures,
} from "../replica/replica.ts";

/** What a store serves, as it describes itself: its packages, types and declarations. */
export class ObjectStoreDescription {
    /** The digest of the packages, which changes when they change. */
    readonly digest: Digest;
    /** The packages the store serves, with their builds and listed types. */
    readonly packages: readonly PackageImplementationDescription[];
    /** The object types declared so far: the ones its reader knew and the ones used since. */
    readonly pool: ObjectTypePool;

    /** The store describing types and builds on their first use, absent among known types alone. */
    readonly #store: Pick<Client<StoreProcedures>, "describeTypes" | "describeBuild"> | undefined;
    /** The declarations of each build read so far, by its digest and their kind. */
    readonly #builds = new Map<string, Promise<readonly graph.Declaration[]>>();

    /** Set a store's description, the known types and the store describing the rest. */
    constructor(
        description: StoreDescription,
        pool: ObjectTypePool,
        store?: Pick<Client<StoreProcedures>, "describeTypes" | "describeBuild">,
    ) {
        // set the description, the types and where the others come from
        this.digest = description.digest;
        this.packages = description.packages;
        this.pool = pool;
        this.#store = store;
    }

    /** List what a store serves: its packages with their builds and their types' entries. */
    static async read(
        store: Client<StoreProcedures>,
        known: readonly ObjectType[] = [],
    ): Promise<ObjectStoreDescription> {
        const described = await store.describe({});
        if (described.kind === "current") {
            throw new TypeError("store answers a description as current without one asked");
        }

        return new ObjectStoreDescription(described.description, ObjectTypePool.of(known), store);
    }

    /** Declare a listed type on its first use: a known one, else as the store describes it. */
    async type(reference: ObjectTypeReference): Promise<ObjectType> {
        // take a type the reader knows or declared before
        const { packageId, type } = reference;
        const key = ObjectTypeReference.key({ packageId, type });
        const known = this.pool.objects.get(key);
        if (known !== undefined) {
            return known;
        }

        // describe it with the types it refers to, and declare the ones the reader lacks
        const store = present(this.#store, `the store describing ${type}`);
        const { objects } = await store.describeTypes({ types: [{ packageId, type }] });
        const unknown = objects
            .map((object) => ObjectDescription.parse(object))
            .filter((each) => !this.pool.objects.has(ObjectDescription.key(each)));
        this.pool.declare(unknown);

        return present(this.pool.objects.get(key), `the type ${type} of ${packageId}`);
    }

    /** Select a package's declarations of a kind from its build, read by the kind's schema. */
    async declarations<Description extends schema.Schema>(
        implementation: PackageImplementationDescription,
        kind: Kind<Description>,
    ): Promise<graph.Declaration<schema.Output<Description>>[]> {
        // read each build's declarations of each kind once
        const { build } = implementation;
        const { identity } = kind;
        const key = `${build} ${Kind.key(identity.kindPackageId, identity.kind)}`;
        let read = this.#builds.get(key);
        if (read === undefined) {
            const store = present(this.#store, `the store describing build ${build}`);
            read = store
                .describeBuild({ build, ...identity })
                .then(({ declarations }) => declarations);
            this.#builds.set(key, read);
        }

        return kind.select(await read);
    }

    /** List the actions every served package declares that call a type's methods, on that type. */
    async actions(type: ObjectType): Promise<Action[]> {
        // take the actions on the type, and the types of the objects their inputs take
        const { packageId, type: name } = type.typeReference;
        const listed = await Promise.all(
            this.packages.map((implementation) => this.declarations(implementation, ACTION_KIND)),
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
