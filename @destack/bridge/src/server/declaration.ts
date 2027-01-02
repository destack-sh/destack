import type { ObjectType } from "@destack/object";
import type { ObjectStore } from "@destack/object/server";
import type { Kind, PackageVersion } from "@destack/package";
import { BuildManifest } from "@destack/package/manifest";
import { DeclarationReference } from "@destack/package/declare";
import { canonicalize, Duration, present } from "@destack/schema";
import { ObjectTypeReference } from "@destack/sync";
import { COLLECTION_KIND, CollectionDescription } from "../declare/collection.ts";
import { SOURCE_KIND, SourceDescription } from "../declare/source.ts";
import { BridgeError } from "../error/error.ts";
import type { Source, SourceFormat } from "../object/source.ts";
import { RecordMapping } from "./mapping.ts";
import { unavailable } from "./problem.ts";

/** The declarations of a source: the app's fields and the bridge's collection. */
export class SourceDeclaration {
    /** The methods of the collection. */
    readonly methods: CollectionDescription["methods"];
    /** The milliseconds between two listings, absent for the default. */
    readonly interval: number | undefined;
    /** The limit of requests a minute, absent for none. */
    readonly limit: number | undefined;
    /** The paths that take changes. */
    readonly paths: readonly string[];
    /** What a source reads with this release of the bridge and of the app. */
    readonly format: SourceFormat;
    /** The keys of the collection's record types. */
    readonly #types: ReadonlySet<string>;
    /** The mappings from record types to object types. */
    readonly #mappings: readonly RecordMapping[];

    /** Combine a collection with the mappings of an app. */
    private constructor(
        { format, methods, interval, limit, paths, types }: CollectionDescription,
        mappings: readonly RecordMapping[],
    ) {
        // store the collection and the mappings
        this.methods = methods;
        this.interval = interval === null ? undefined : Duration.milliseconds(interval);
        this.limit = limit ?? undefined;
        this.paths = paths;
        this.#types = new Set(types.map((type) => DeclarationReference.key(type)));
        this.#mappings = mappings;

        // combine the format with the types that the app maps
        const mapped = mappings
            .map(({ record }) => DeclarationReference.key(record))
            .filter((key) => this.#types.has(key));
        this.format = { collection: format, types: mapped.toSorted() };
    }

    /** Find a declaration in the manifest of a package's installed release. */
    static async find(
        store: ObjectStore,
        scope: string,
        kind: Kind,
        { packageId, name }: DeclarationReference,
    ): Promise<{ readonly package: PackageVersion; readonly description: unknown }> {
        // read the installed build
        const release = present(store.release, "the releases of the store");
        const build = await release(store.database.snapshot(), scope, packageId);
        const found = (await build?.declarations())?.find(
            (each) => kind.has(each) && each.name === name,
        );
        if (build === undefined || found === undefined) {
            throw unavailable("Uninstalled");
        }

        return { package: BuildManifest.package(build.manifest), description: found.description };
    }

    /** Read the keys of the record types with a planned time. */
    static async planned(store: ObjectStore, row: Source): Promise<ReadonlySet<string>> {
        // read the app's description
        const app = await SourceDeclaration.find(store, row.scope, SOURCE_KIND, row.definition);
        const { inside } = SourceDescription.parse(app.description);
        const planned = inside.filter(({ createAt }) => createAt !== undefined);

        return new Set(planned.map(({ type }) => DeclarationReference.key(type)));
    }

    /** Read the declarations from the installed releases. */
    static async open(store: ObjectStore, row: Source): Promise<SourceDeclaration> {
        // find the collection and the app's fields
        const { scope } = row;
        const found = await SourceDeclaration.find(store, scope, COLLECTION_KIND, row.collection);
        const collection = CollectionDescription.parse(found.description);
        const app = await SourceDeclaration.find(store, scope, SOURCE_KIND, row.definition);
        const description = SourceDescription.parse(app.description);

        // map each record type to an object type
        const writable = collection.methods.update?.fields ?? [];
        const { create } = collection.methods;
        const creatable = create === undefined ? [] : (create.types ?? collection.types);
        const created = new Set(creatable.map((type) => DeclarationReference.key(type)));
        const mappings = description.inside.map((each) => {
            if (each.object.packageId !== row.parent.packageId) {
                throw BridgeError.of(
                    "RECORD_INVALID",
                    `type ${each.object.type} is invalid: must be of the parent's package`,
                );
            }

            return new RecordMapping(each, store.requireType(each.object), {
                writable,
                isCreatable: created.has(DeclarationReference.key(each.type)),
            });
        });

        return new SourceDeclaration(collection, mappings);
    }

    /** The object types of the records. */
    get objects(): readonly ObjectType[] {
        return this.#mappings.map(({ object }) => object);
    }

    /** Report whether a source needs everything again, as its cursor is of another format. */
    isOutdated({ format }: Pick<Source, "format">): boolean {
        return format === null
            ? this.format.collection > 1
            : canonicalize(format) !== canonicalize(this.format);
    }

    /** Find the mapping of a record type, absent for an unlisted type. */
    mapping(type: DeclarationReference): RecordMapping | undefined {
        const key = DeclarationReference.key(type);

        return this.#mappings.find(({ record }) => DeclarationReference.key(record) === key);
    }

    /** Find the mapping of an object type to a record type of the collection. */
    mappingOf(object: ObjectTypeReference): RecordMapping | undefined {
        return this.#mappings.find(
            (each) =>
                ObjectTypeReference.isSame(each.object.typeReference, object) &&
                this.#types.has(DeclarationReference.key(each.record)),
        );
    }
}
