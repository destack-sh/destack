import { ModuleMetadata, type PackageVersion } from "@destack/package";
import { DeclarationReference } from "@destack/package/declare";
import { schema } from "@destack/schema";

/** A record type, shared by providers and apps. */
export class RecordType<Values extends schema.Schema = schema.Schema> {
    /** The version of the declaring package. */
    readonly package: PackageVersion;
    /** The name, unique in the package. */
    readonly name: string;
    /** The schema of the values. */
    readonly values: Values;

    /** Create a record type of a package. */
    constructor(owner: PackageVersion, name: string, values: Values) {
        this.package = owner;
        this.name = name;
        this.values = values;
    }

    /** The reference to the record type. */
    get reference(): DeclarationReference {
        return DeclarationReference.of(this);
    }

    /** Build a reference to a record. */
    key(key: string): RecordKey {
        return { $type: this.reference, key };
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
    },
    module?: ModuleMetadata,
): RecordType<Values> {
    const owner = ModuleMetadata.require(module, "defineRecord").package;

    return new RecordType(owner, definition.name, definition.values);
}
