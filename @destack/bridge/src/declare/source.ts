import type { Action, ObjectType } from "@destack/object";
import { defineKind, ModuleMetadata, PackageVersion } from "@destack/package";
import { type Declaration, DeclarationReference } from "@destack/package/declare";
import { schema } from "@destack/schema";
import { ObjectTypeReference } from "@destack/sync";
import { BridgeError } from "../error/error.ts";
import type { RecordType } from "../record/record.ts";

/** The format of a field: a plain value, Markdown, HTML, or the files at the provider. */
const FieldFormat = schema.enum(["same", "markdown", "html", "files"]);

/** The object that a new one includes, and when. */
const Inclusion = schema.object({
    /** The reference field with the object, of the same type. */
    field: schema.string().min(1),
    /** The boolean field that includes the object. */
    when: schema.string().min(1),
});
/** The object that a new one includes, and when. */
export type Inclusion = schema.Infer<typeof Inclusion>;

/** The mapping from a record type to an object type. */
export const MappingDescription = schema.object({
    /** The object type. */
    object: ObjectTypeReference,
    /** The record type. */
    type: DeclarationReference,
    /** The format of each field. */
    fields: schema.record(schema.string().min(1), FieldFormat),
    /** The field with the time to send a new object, absent to send it at once. */
    createAt: schema.string().min(1).exactOptional(),
    /** The field with the source's object, absent where every object has a parent. */
    root: schema.string().min(1).exactOptional(),
    /** The object that a new one includes, absent for none. */
    include: Inclusion.exactOptional(),
});
/** The mapping from a record type to an object type. */
export type MappingDescription = schema.Infer<typeof MappingDescription>;

/** A source in a manifest. */
export const SourceDescription = MappingDescription.extend({
    /** The declaring package. */
    package: PackageVersion,
    /** The name, unique in the package. */
    name: schema.string().min(1),
    /** The action that opens the dialog to follow one, absent for an earlier release. */
    action: DeclarationReference.exactOptional(),
    /** The mappings, parents first. */
    inside: schema.array(MappingDescription),
});
/** A source in a manifest. */
export type SourceDescription = schema.Infer<typeof SourceDescription>;

/** The declaration kind of sources. */
export const SOURCE_KIND = defineKind({ name: "source", description: SourceDescription });

/** A mapped field: its name, or its name and format. */
type MappingField<Values extends schema.Schema> =
    | (keyof schema.Infer<Values> & string)
    | {
          readonly name: keyof schema.Infer<Values> & string;
          readonly format: Exclude<schema.Infer<typeof FieldFormat>, "same">;
      };

/** The mapping that an app declares. */
export interface MappingDefinition<
    Values extends schema.Schema = schema.Schema,
    Object extends ObjectType = ObjectType,
> {
    /** The object type. */
    readonly object: Object;
    /** The record type. */
    readonly record: RecordType<Values>;
    /** The mapped fields. */
    readonly fields: readonly MappingField<Values>[];
    /**
     * The field with the time to send a new object, absent to send it at once.
     *
     * An object without a time is a draft.
     * The server sends each object once.
     */
    readonly createAt?: string;
    /**
     * The field with the source's object, absent where every object has a parent.
     *
     * The provider chooses the parent of a new object without one.
     */
    readonly root?: string;
    /** The object that a new one includes, such as the email that a reply quotes. */
    readonly include?: Inclusion;
}

/** The declaration that maps record types to an app's objects. */
export class SourceType<Object extends ObjectType = ObjectType> implements Declaration {
    /** The declaring package. */
    readonly package: PackageVersion;
    /** The name, unique in the package. */
    readonly name: string;
    /** The object type that a source fills. */
    readonly object: Object;
    /** The action that opens the dialog to follow one. */
    readonly action: Action;
    /** The description for manifests. */
    readonly description: SourceDescription;

    /** Create a source of an object type from its action and description. */
    constructor(object: Object, action: Action, description: SourceDescription) {
        // read the identity from the description
        this.object = object;
        this.action = action;
        this.package = description.package;
        this.name = description.name;
        this.description = description;
    }

    /** The reference to the declaration. */
    get reference(): DeclarationReference {
        return DeclarationReference.of(this.description);
    }
}

/** Declare how records become objects of an app. */
export function defineSource<
    Values extends schema.Schema,
    const Object extends ObjectType,
    const Inside extends readonly schema.Schema[] = readonly [],
>(
    definition: MappingDefinition<Values, Object> & {
        /** The name, unique in the package. */
        readonly name: string;
        /** The action that opens the dialog to follow one, the object's creation by default. */
        readonly action?: Action;
        /** The mappings of nested objects, parents first. */
        readonly inside?: {
            readonly [Index in keyof Inside]: MappingDefinition<Inside[Index]>;
        };
    },
    module?: ModuleMetadata,
): SourceType<Object> {
    // describe the root mapping, then the nested ones
    const owner = ModuleMetadata.require(module, "defineSource").package;
    const { name } = definition;
    const inside: readonly MappingDefinition[] = definition.inside ?? [];
    const mapping = describe(name, definition);
    const action = definition.action ?? definition.object.action("create");

    return new SourceType(
        definition.object,
        action,
        SourceDescription.parse({
            package: owner,
            name,
            action: action.reference,
            ...mapping,
            inside: inside.map((each) => describe(name, each)),
        }),
    );
}

/** Describe a mapping, refusing one that the type does not fit. */
function describe(
    source: string,
    { object, record, fields, createAt, root, include }: MappingDefinition,
): MappingDescription {
    // refuse a type that nobody creates
    if (object.methods["create"] === undefined) {
        throw BridgeError.of(
            "SOURCE_INVALID",
            `source '${source}' is invalid: type '${object.name}' has no create method`,
        );
    }

    // read the format of each field
    const formats = new Map<string, schema.Infer<typeof FieldFormat>>(
        fields.map((field) =>
            typeof field === "string" ? [field, "same"] : [field.name, field.format],
        ),
    );

    // refuse an unknown field
    const unknown = [...formats.keys()].find((field) => !object.declaredFields().has(field));
    if (unknown !== undefined) {
        throw BridgeError.of(
            "SOURCE_INVALID",
            `source '${source}' is invalid: unknown field '${unknown}'`,
        );
    }

    // require a file field for HTML
    const other = [...formats].find(
        ([field, format]) => format === "html" && object.fields[field]?.source.builder !== "file",
    );
    if (other !== undefined) {
        throw BridgeError.of(
            "SOURCE_INVALID",
            `source '${source}' is invalid: '${other[0]}' must be a file field`,
        );
    }

    // require a time field
    if (createAt !== undefined && object.fields[createAt]?.source.builder !== "time") {
        throw BridgeError.of(
            "SOURCE_INVALID",
            `source '${source}' is invalid: '${createAt}' must be a time field`,
        );
    }

    // require an update that works in the trash
    if (createAt !== undefined && object.methods["update"]?.visibility !== "package") {
        throw BridgeError.of(
            "SOURCE_INVALID",
            `source '${source}' is invalid: 'update' of '${object.name}' must be of its package`,
        );
    }

    // require a reference, and a parent that can come later
    const isLater = object.parent?.optional === true && object.methods["move"] !== undefined;
    if (root !== undefined && object.fields[root]?.source.builder !== "reference") {
        throw BridgeError.of(
            "SOURCE_INVALID",
            `source '${source}' is invalid: '${root}' must be a reference field`,
        );
    } else if (root !== undefined && !isLater) {
        throw BridgeError.of(
            "SOURCE_INVALID",
            `source '${source}' is invalid: '${object.name}' must have an optional parent and move`,
        );
    }

    // require a reference, and a boolean
    if (include !== undefined && object.fields[include.field]?.source.builder !== "reference") {
        throw BridgeError.of(
            "SOURCE_INVALID",
            `source '${source}' is invalid: '${include.field}' must be a reference field`,
        );
    } else if (include !== undefined && object.fields[include.when]?.source.builder !== "boolean") {
        throw BridgeError.of(
            "SOURCE_INVALID",
            `source '${source}' is invalid: '${include.when}' must be a boolean field`,
        );
    }

    return {
        object: object.typeReference,
        type: record.reference,
        fields: Object.fromEntries(formats),
        ...(createAt === undefined ? {} : { createAt }),
        ...(root === undefined ? {} : { root }),
        ...(include === undefined ? {} : { include }),
    };
}
