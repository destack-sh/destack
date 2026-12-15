import { type graph, Kind, type PackageId } from "@destack/package";
import { type Digest, nth, present, type schema } from "@destack/schema";
import { ObjectTypeReference } from "@destack/sync";
import { Action } from "../declare/action.ts";
import { ACTION_KIND, PACKAGE_KIND, type PackageDescription } from "../declare/description.ts";
import { ObjectDescription, ObjectTypePool } from "../object/description.ts";
import type { ObjectType } from "../object/object.ts";
import type { ObjectRemote } from "../replica/remote.ts";
import type { PackageImplementationDescription, StoreDescription } from "../replica/replica.ts";

/** What a store serves, as it describes itself: its packages, types and declarations. */
export class ObjectStoreDescription {
    /** The digest of the packages, which changes when they change. */
    readonly digest: Digest;
    /** The packages the store serves, with their builds and listed types. */
    readonly packages: readonly PackageImplementationDescription[];
    /** The object types declared so far: the ones its reader knew and the ones used since. */
    readonly pool: ObjectTypePool;

    /** The remote describing unknown types and builds. */
    readonly #remote: Pick<ObjectRemote, "declarations" | "types"> | undefined;
    /** The declarations of each build read so far, by its digest and their kind. */
    readonly #builds = new Map<string, Promise<readonly graph.Declaration[]>>();

    /** Set a store's description, the known types and the remote describing the rest. */
    constructor(
        description: StoreDescription,
        pool: ObjectTypePool,
        remote?: Pick<ObjectRemote, "declarations" | "types">,
    ) {
        // set the description, the types and where the others come from
        this.digest = description.digest;
        this.packages = description.packages;
        this.pool = pool;
        this.#remote = remote;
    }

    /** Describe what a remote's store serves. */
    static async read(
        remote: Pick<ObjectRemote, "describe" | "declarations" | "types">,
        known: readonly ObjectType[] = [],
    ): Promise<ObjectStoreDescription> {
        const described = await remote.describe();

        return new ObjectStoreDescription(described, ObjectTypePool.of(known), remote);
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
        const remote = present(this.#remote, `the remote describing ${type}`);
        const described = await remote.types([{ packageId, type }]);
        const unknown = described.filter(
            (each) => !this.pool.objects.has(ObjectDescription.key(each)),
        );
        this.pool.declare(unknown);

        return present(this.pool.objects.get(key), `the type ${type} of ${packageId}`);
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
            const remote = present(this.#remote, `the remote describing build ${build}`);
            read = remote.declarations(build, identity);
            this.#builds.set(key, read);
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
