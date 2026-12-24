import type { ObjectType } from "@destack/object";
import { defineKind, ModuleMetadata, PackageVersion } from "@destack/package";
import { type Declaration, DeclarationReference } from "@destack/package/declare";
import { schema } from "@destack/schema";
import { ObjectTypeReference } from "@destack/sync";
import { BridgeError } from "../error/error.ts";
import type { RecordType } from "../record/record.ts";

/** How a field's values are written there: as here, or as Markdown for a text. */
const FieldFormat = schema.enum(["same", "markdown"]);

/** How a record fills an object. */
export const RecordMapping = schema.object({
    /** The object type. */
    object: ObjectTypeReference,
    /** The record. */
    record: DeclarationReference,
    /** The format of each field the record fills, by the name both have. */
    fields: schema.record(schema.string().min(1), FieldFormat),
});
/** How a record fills an object. */
export type RecordMapping = schema.Infer<typeof RecordMapping>;

/** A source as manifests describe it. */
export const SourceDescription = RecordMapping.extend({
    /** The declaring package. */
    package: PackageVersion,
    /** The name, unique in its package. */
    name: schema.string().min(1),
    /** The object types in the followed one, each after the one it is in. */
    inside: schema.array(RecordMapping),
});
/** A source as manifests describe it. */
export type SourceDescription = schema.Infer<typeof SourceDescription>;

/** The kind of the sources that apps declare. */
export const SOURCE_KIND = defineKind({ name: "source", description: SourceDescription });

/** A field that a record fills, with the format of its value where that differs. */
type MappingField<Values extends schema.Schema> =
    | (keyof schema.Infer<Values> & string)
    | { readonly name: keyof schema.Infer<Values> & string; readonly format: "markdown" };

/** How a record fills an object, as an app declares it. */
export interface RecordMappingDefinition<Values extends schema.Schema = schema.Schema> {
    /** The object type. */
    readonly object: ObjectType;
    /** The record. */
    readonly record: RecordType<Values>;
    /** The fields that the record fills. */
    readonly fields: readonly MappingField<Values>[];
}

/** What fills an app's objects from records of any provider. */
export class SourceType implements Declaration {
    /** The declaring package. */
    readonly package: PackageVersion;
    /** The name, unique in its package. */
    readonly name: string;
    /** The source as manifests describe it. */
    readonly description: SourceDescription;

    /** Create a source from its description. */
    constructor(description: SourceDescription) {
        this.package = description.package;
        this.name = description.name;
        this.description = description;
    }

    /** The reference its followed things are stored under. */
    get reference(): DeclarationReference {
        return DeclarationReference.of(this.description);
    }
}

/** Declare how records of any provider fill an object and the ones in it. */
export function defineSource<
    Values extends schema.Schema,
    const Inside extends readonly schema.Schema[] = readonly [],
>(
    definition: RecordMappingDefinition<Values> & {
        /** The name, unique in its package. */
        readonly name: string;
        /** The object types in the followed one, each after the one it is in. */
        readonly inside?: {
            readonly [Index in keyof Inside]: RecordMappingDefinition<Inside[Index]>;
        };
    },
    module?: ModuleMetadata,
): SourceType {
    // describe the followed object, then the ones in it
    const owner = ModuleMetadata.require(module, "defineSource").package;
    const { name } = definition;
    const inside: readonly RecordMappingDefinition[] = definition.inside ?? [];

    return new SourceType(
        SourceDescription.parse({
            package: owner,
            name,
            ...describe(name, definition),
            inside: inside.map((each) => describe(name, each)),
        }),
    );
}

/** Describe an object type's filling, refusing a field its creation does not take. */
function describe(
    source: string,
    { object, record, fields }: RecordMappingDefinition,
): RecordMapping {
    // read each field's format
    const formats = new Map<string, schema.Infer<typeof FieldFormat>>(
        fields.map((field) =>
            typeof field === "string" ? [field, "same"] : [field.name, field.format],
        ),
    );

    // refuse a field the type does not have
    const unknown = [...formats.keys()].find((field) => !object.declaredFields().has(field));
    if (unknown !== undefined) {
        throw BridgeError.of(
            "SOURCE_INVALID",
            `source '${source}' is invalid: unknown field '${unknown}'`,
        );
    }

    return {
        object: object.typeReference,
        record: record.reference,
        fields: Object.fromEntries(formats),
    };
}
