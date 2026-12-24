import { ModuleMetadata, type PackageVersion } from "@destack/package";
import { DeclarationReference } from "@destack/package/declare";
import { schema } from "@destack/schema";

/** The shape of one entry at a provider. */
export class RecordType<Values extends schema.Schema = schema.Schema> {
    /** The declaring package's release. */
    readonly package: PackageVersion;
    /** The name, unique in its package. */
    readonly name: string;
    /** The schema of the values. */
    readonly values: Values;

    /** Create a record of a package. */
    constructor(owner: PackageVersion, name: string, values: Values) {
        this.package = owner;
        this.name = name;
        this.values = values;
    }

    /** The reference collections and sources meet by. */
    get reference(): DeclarationReference {
        return DeclarationReference.of(this);
    }

    /** Refer to an entry of this record by its key at the provider. */
    key(key: string): RecordKey {
        return { $record: this.reference, key };
    }
}

/** An entry a value refers to, by its record and its key at the provider. */
export const RecordKey = schema.object({
    /** The record. */
    $record: DeclarationReference,
    /** The key at the provider. */
    key: schema.string().min(1),
});
/** An entry a value refers to, by its record and its key at the provider. */
export type RecordKey = schema.Infer<typeof RecordKey>;

/** Declare the shape of one entry that providers and apps share. */
export function defineRecord<Values extends schema.Schema>(
    definition: {
        /** The name, unique in its package. */
        readonly name: string;
        /** The schema of the values. */
        readonly values: Values;
    },
    module?: ModuleMetadata,
): RecordType<Values> {
    const owner = ModuleMetadata.require(module, "defineRecord").package;

    return new RecordType(owner, definition.name, definition.values);
}
