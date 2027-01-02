import { ModuleMetadata, type PackageVersion } from "@destack/package";
import { DeclarationReference } from "@destack/package/declare";
import { JsonValue, schema } from "@destack/schema";
import type { CollectionRecord } from "../declare/collection.ts";

/** What a record type derives from the values of a provider. */
export type RecordDerivation<Values extends schema.Schema> = (
    values: schema.Infer<Values>,
) => Partial<schema.Infer<Values>>;

/** A record type, shared by providers and apps. */
export class RecordType<Values extends schema.Schema = schema.Schema> {
    /** The version of the declaring package. */
    readonly package: PackageVersion;
    /** The name, unique in the package. */
    readonly name: string;
    /** The schema of the values. */
    readonly values: Values;
    /** Derive values from those of the provider. */
    readonly #derive: RecordDerivation<Values>;
    /** Read when a record was created from its values, null for unknown. */
    readonly #createdAt: (values: schema.Infer<Values>) => number | null;

    /** Create a record type of a package. */
    constructor(
        owner: PackageVersion,
        name: string,
        values: Values,
        derive: RecordDerivation<Values>,
        createdAt: (values: schema.Infer<Values>) => number | null,
    ) {
        // store what the declaration gives
        this.package = owner;
        this.name = name;
        this.values = values;
        this.#derive = derive;
        this.#createdAt = createdAt;
    }

    /** The reference to the record type. */
    get reference(): DeclarationReference {
        return DeclarationReference.of(this);
    }

    /** Build a reference to a record. */
    key(key: string): RecordKey {
        return { $type: this.reference, key };
    }

    /** Build a record, refusing invalid values. */
    record(
        key: string,
        values: schema.Infer<Values>,
        given: Partial<
            Pick<
                CollectionRecord,
                | "parent"
                | "version"
                | "createdAt"
                | "updatedAt"
                | "fields"
                | "isDeletable"
                | "deletedInside"
                | "creation"
            >
        > = {},
    ): CollectionRecord {
        const parsed = this.values.parse(values);
        const read = JsonValue.object(Object.assign({}, parsed, this.#derive(parsed)));

        return {
            type: this.reference,
            key,
            parent: null,
            version: null,
            createdAt: this.#createdAt(parsed),
            updatedAt: null,
            fields: null,
            isDeletable: true,
            deletedInside: "unknown",
            creation: null,
            ...given,
            values: read,
        };
    }
}

/** A reference to a record. */
export const RecordKey = schema.object({
    /** The record type. */
    $type: DeclarationReference,
    /** The key at the provider. */
    key: schema.string().min(1),
});
/** A reference to a record. */
export type RecordKey = schema.Infer<typeof RecordKey>;

/** Declare a record type. */
export function defineRecord<Values extends schema.Schema>(
    definition: {
        /** The name, unique in the package. */
        readonly name: string;
        /** The schema of the values. */
        readonly values: Values;
        /** Derive values from those of the provider, none by default. */
        readonly derive?: RecordDerivation<Values>;
        /** Read when a record was created from its values, unknown by default. */
        readonly createdAt?: (values: schema.Infer<Values>) => number;
    },
    module?: ModuleMetadata,
): RecordType<Values> {
    const owner = ModuleMetadata.require(module, "defineRecord").package;

    return new RecordType(
        owner,
        definition.name,
        definition.values,
        definition.derive ?? (() => ({})),
        definition.createdAt ?? (() => null),
    );
}
