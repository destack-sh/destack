import { type Now, Placeholder } from "@destack/db";
import type { Message } from "@destack/locale";
import { ModuleMetadata, type PackageVersion } from "@destack/package";
import { type Identifier, type JsonObject, JsonValue, schema } from "@destack/schema";
import { ObjectReference, type ObjectTypeReference } from "@destack/sync";
import type { Field, IdentifierOf } from "../field/field.ts";
import type { CallInput, MethodName } from "../method/procedure.ts";
import type { InstanceOf, ObjectType } from "../object/object.ts";
import type { ConditionOf } from "../query/index.ts";
import { Place } from "./place.ts";
import type { Transfer, TransferInput } from "./transfer.ts";

/** The name of the variable that reads the person an action runs for. */
export const ME = "me";

/** The name of the variable that reads the space an action runs in. */
export const SPACE = "space";

/** The name of the installation variable. */
export const INSTALLATION = "installation";

/** The value a variable reads, as a type only. */
declare const VALUE: unique symbol;

/** A value of an action's call or of a condition, read by its name where it runs. */
export class Variable<Value = unknown> extends Placeholder {
    /** The value read, as a type only, in a list so the type parameter counts as used. */
    declare readonly [VALUE]?: readonly Value[];
}

/** The person an action runs for, as in `assignee: me` or a condition's `{ id: me.id }`. */
export const me: Variable<ObjectReference & { readonly id: Identifier<"user"> }> & {
    readonly id: Variable<Identifier<"user">>;
} = Object.assign(new Variable<ObjectReference & { readonly id: Identifier<"user"> }>(ME), {
    id: new Variable<Identifier<"user">>(`${ME}.id`),
});

/** The space an action runs in, such as `owner: space` to give it to the space. */
export const space = new Variable<string>(SPACE);

/** The installation an action runs through. */
export const installation = new Variable<string>(INSTALLATION);

/** A struct or variant value whose members variables may stand for, none for another value. */
type VariableMembers<Value> = Value extends string | number | boolean | null | readonly unknown[]
    ? never
    : { readonly [Name in keyof Value]: Value[Name] | Variable<Value[Name]> };

/** An input whose values variables may stand for, a person by their field's name. */
export type VariableInput<Input> = {
    readonly [Name in keyof Input]:
        | Input[Name]
        | VariableMembers<Input[Name]>
        | Variable<Input[Name]>
        | Variable<NonNullable<Input[Name]>>
        | (number extends Input[Name] ? Now : never)
        | (string extends Input[Name] ? Now : never);
};

/** The call an action makes, its values variables where it reads them. */
export interface ActionTemplate {
    /** The object type it calls. */
    readonly object: ObjectType;
    /** The method it calls. */
    readonly method: string;
    /** The input, its values variables where it reads them. */
    readonly input: Readonly<Record<string, unknown>>;
    /** The name of the input with the objects it calls, absent for a call on a scope. */
    readonly target?: string;
}

/** The fields of an input's object that a call reads, each reference as one. */
export type ObjectFields<Object extends ObjectType> = {
    readonly [Name in keyof InstanceOf<Object> & string]: Variable<InstanceOf<Object>[Name]>;
};

/** An input's object, whose fields a call reads and whose methods it calls. */
export type ObjectVariable<Object extends ObjectType> = Variable<
    ObjectReference & { readonly id: IdentifierOf<Object> }
> &
    ObjectFields<Object> & {
        /** Prepare a call of a method on the object, or on each of several. */
        readonly prepare: <const Name extends MethodName<Object>>(
            name: Name,
            input: VariableInput<Omit<CallInput<Object, Name>, "id">>,
        ) => ActionTemplate;
    };

/** Where an input's objects come from: those selected, the nearest one, or one a person picks. */
export type ActionSource = "selected" | "current" | "picked";

/** A value places give, by its key: a declared one, or objects of a type from a source. */
export interface PlaceValue<Value = unknown> {
    /** The key, unique among the keys places give values by. */
    readonly key: string;
    /** Whether the person's presence carries the value to the others on the object. */
    readonly isShared: boolean;
    /** The value places give, as a type only. */
    readonly [VALUE]?: Value;
}

/** An input that takes objects of a type, asking for one where its source has none. */
export class ObjectInput<
    Object extends ObjectType = ObjectType,
    Source extends ActionSource = ActionSource,
    Optional extends boolean = boolean,
> implements PlaceValue<Source extends "selected" ? readonly ObjectReference[] : ObjectReference> {
    /** The value places give, as a type only. */
    declare readonly [VALUE]?: Source extends "selected"
        ? readonly ObjectReference[]
        : ObjectReference;
    /** The type of the objects. */
    readonly object: Object;
    /** Where they come from. */
    readonly source: Source;
    /** The condition the objects meet for the action to apply, absent for any. */
    readonly where: ConditionOf<Object, Object> | undefined;
    /** Whether the action runs without one. */
    readonly isOptional: Optional;

    /** Create the input. */
    constructor(
        definition: Pick<
            ObjectInput<Object, Source, Optional>,
            "object" | "source" | "where" | "isOptional"
        >,
    ) {
        // take the type, the source and what they allow
        this.object = definition.object;
        this.source = definition.source;
        this.where = definition.where;
        this.isOptional = definition.isOptional;
    }

    /** The key of the objects a place gives for the type and the source. */
    get key(): string {
        return ObjectInput.keyOf(this.source, this.object.typeReference);
    }

    /** Whether others see the objects: those selected, never the current one or a pick. */
    get isShared(): boolean {
        return this.source === "selected";
    }

    /** List the nearest objects some places give: those selected, or the current one alone. */
    read(places: readonly Place[]): readonly ObjectReference[] {
        return ObjectInput.nearest(places, this.source, this.object.typeReference);
    }

    /** List the nearest objects of a type some places give from a source. */
    static nearest(
        places: readonly Place[],
        source: ActionSource,
        type: ObjectTypeReference,
    ): readonly ObjectReference[] {
        // leave one a person picks to them
        if (source === "picked") {
            return [];
        }

        // take several where the source does, else a lone one
        const nearest = Place.nearest(places, [
            ObjectInput.keyOf("selected", type),
            ObjectInput.keyOf("current", type),
        ]);
        const listed = Array.isArray(nearest) ? nearest : [nearest];
        const found = nearest === undefined ? [] : schema.array(ObjectReference).parse(listed);

        return source === "selected" || found.length === 1 ? found : [];
    }

    /** Key the objects of a type from a source. */
    static keyOf(source: ActionSource, { packageId, type }: ObjectTypeReference): string {
        return `${ObjectInput.prefixOf(source)}${packageId}/${type}`;
    }

    /** Write what the keys of objects from a source start with. */
    static prefixOf(source: ActionSource): string {
        return `${source}:`;
    }

    /** Let the action run without one. */
    optional(): ObjectInput<Object, Source, true> {
        const { object, source, where } = this;

        return new ObjectInput({ object, source, where, isOptional: true });
    }
}

/** Take the selected objects of a type, else the highlighted one, where each meets a condition. */
export function selected<Object extends ObjectType>(
    object: Object,
    where?: ConditionOf<Object, Object>,
): ObjectInput<Object, "selected", false> {
    return new ObjectInput({ object, source: "selected", where, isOptional: false });
}

/** An input that takes objects of any type: the current one, selected ones, or a picked one. */
export class AnyObject<Source extends ActionSource = ActionSource> {
    /** Where the objects come from. */
    readonly source: Source;

    /** Create the input. */
    constructor(source: Source) {
        this.source = source;
    }
}

/** Take the one object the person is on, whatever its type. */
export const currentObject = new AnyObject("current");

/** Take the objects the person selected, else the one they are on, whatever their types. */
export const selectedObjects = new AnyObject("selected");

/** Take an object of any type, which the person picks. */
export const pickedObject = new AnyObject("picked");

/** Take the nearest object of a type around the person, where it meets a condition. */
export function current<Object extends ObjectType>(
    object: Object,
    where?: ConditionOf<Object, Object>,
): ObjectInput<Object, "current", false> {
    return new ObjectInput({ object, source: "current", where, isOptional: false });
}

/** Ask for an object of a type, among those meeting a condition. */
export function picked<Object extends ObjectType>(
    object: Object,
    where?: ConditionOf<Object, Object>,
): ObjectInput<Object, "picked", false> {
    return new ObjectInput({ object, source: "picked", where, isOptional: false });
}

/** What an object of a type created at a place starts with, such as a column's status. */
export class ObjectStart<Object extends ObjectType = ObjectType> implements PlaceValue<
    Readonly<Partial<InstanceOf<Object>>>
> {
    /** The value places give, as a type only. */
    declare readonly [VALUE]?: Readonly<Partial<InstanceOf<Object>>>;
    /** The type of the object. */
    readonly object: Object;

    /** Create the variable of a type. */
    constructor(object: Object) {
        this.object = object;
    }

    /** The key of what places give. */
    get key(): string {
        return `creating:${this.object.package.id}/${this.object.name}`;
    }

    /** Whether others see what an object starts with, which they never do. */
    get isShared(): boolean {
        return false;
    }

    /** Find how near the nearest place giving it is, absent where none does. */
    nearest(places: readonly Place[]): number | undefined {
        const index = places.findIndex((place) => place.has(this.key));

        return index === -1 ? undefined : index;
    }

    /** Read what some places give together, the nearest over the rest. */
    read(places: readonly Place[]): JsonObject {
        const given = places.toReversed().flatMap((place) => place.get(this.key) ?? []);

        return Object.fromEntries(
            given.flatMap((value) => Object.entries(JsonValue.object(value))),
        );
    }
}

/** Give what an object of a type created at a place starts with. */
export function creating<Object extends ObjectType>(object: Object): ObjectStart<Object> {
    return new ObjectStart(object);
}

/** A key places hold a typed value under, such as the dates a calendar shows. */
export class PlaceKey<
    Type extends schema.Schema = schema.Schema,
    Optional extends boolean = boolean,
> implements PlaceValue<schema.Output<Type>> {
    /** The value places give, as a type only. */
    declare readonly [VALUE]?: schema.Output<Type>;
    /** The declaring package. */
    readonly package: PackageVersion;
    /** The name, unique among the package's place keys. */
    readonly name: string;
    /** The value's name as people read it, absent for one nobody is asked for. */
    readonly label: Message | undefined;
    /** The value's schema. */
    readonly schema: Type;
    /** Whether the person's presence carries the value to the others on the object. */
    readonly isShared: boolean;
    /** Whether the action runs without it. */
    readonly isOptional: Optional;

    /** Create a place key of a package. */
    constructor(owner: PackageVersion, definition: PlaceKeyDefinition<Type>, isOptional: Optional) {
        // take the package and the definition
        this.package = owner;
        this.isOptional = isOptional;
        this.name = definition.name;
        this.label = definition.label;
        this.schema = definition.schema;
        this.isShared = definition.isShared ?? false;
    }

    /** Build the variable a call reads the value by, with the fields of an object's. */
    variable(name: string): Variable {
        // read each field of an object's schema
        const shape: unknown = "shape" in this.schema ? this.schema.shape : undefined;
        const fields =
            typeof shape === "object" && shape !== null
                ? Object.keys(shape).map((field): [string, Variable] => [
                      field,
                      new Variable(`${name}.${field}`),
                  ])
                : [];

        return Object.assign(new Variable(name), Object.fromEntries<Variable>(fields));
    }

    /** Read the value the nearest of some places gives, absent where none does. */
    read(places: readonly Place[]): schema.Output<Type> | undefined {
        const nearest = Place.nearest(places, [this.key]);

        return nearest === undefined ? undefined : this.schema.parse(nearest);
    }

    /** Let the action run without it, as a schema's property may be absent. */
    exactOptional(): PlaceKey<Type, true> {
        const { name, label, isShared } = this;

        return new PlaceKey(
            this.package,
            { name, schema: this.schema, isShared, ...(label === undefined ? {} : { label }) },
            true,
        );
    }

    /** The key: its package and name. */
    get key(): string {
        return `${this.package.id}/${this.name}`;
    }
}

/** A place key as its package defines it. */
export interface PlaceKeyDefinition<Type extends schema.Schema = schema.Schema> {
    /** The name, unique among the package's place keys. */
    readonly name: string;
    /** The value's name as people read it, absent for one nobody is asked for. */
    readonly label?: Message;
    /** The value's schema. */
    readonly schema: Type;
    /** Whether the person's presence shows the value to others, by default not. */
    readonly isShared?: boolean;
}

/** Declare a key places hold a typed value under, which actions take as an input. */
export function definePlaceKey<const Type extends schema.Schema>(
    definition: PlaceKeyDefinition<Type>,
    module?: ModuleMetadata,
): PlaceKey<Type, false> {
    const owner = ModuleMetadata.require(module, "definePlaceKey").package;

    return new PlaceKey(owner, definition, false);
}

/** An input of an action: objects, a variable places give, or a field or schema a person gives. */
export type ActionInputDefinition =
    | ObjectInput
    | AnyObject
    | TransferInput
    | PlaceKey
    | Field
    | schema.Schema;

/** The inputs of an action, by name. */
export type ActionInputs = Readonly<Record<string, ActionInputDefinition>>;

/** The fields of a value that a call reads, none for one without fields. */
type ValueFields<Value> =
    Value extends Readonly<Record<string, unknown>>
        ? { readonly [Name in keyof Value & string]: Variable<Value[Name]> }
        : unknown;

/** The variable of an input, by what the input takes. */
type VariableOf<Definition> =
    Definition extends ObjectInput<infer Object>
        ? ObjectVariable<Object>
        : Definition extends AnyObject<infer Source>
          ? Variable<"selected" extends Source ? readonly ObjectReference[] : ObjectReference>
          : Definition extends TransferInput
            ? Variable<Transfer>
            : Definition extends PlaceKey<infer Type>
              ? Variable<schema.Output<Type>> & ValueFields<schema.Output<Type>>
              : Definition extends Field
                ? Variable<ValueOf<Definition>>
                : Definition extends schema.Schema
                  ? Variable<schema.Output<Definition>>
                  : never;

/** The variables of an action's inputs, which its call reads. */
export type VariablesOf<Inputs extends ActionInputs> = {
    readonly [Name in keyof Inputs]: VariableOf<Inputs[Name]>;
};

/** The value of an input, by what the input takes. */
type ValueOf<Definition> =
    Definition extends ObjectInput<ObjectType, infer Source>
        ? "selected" extends Source
            ? ObjectReference | readonly ObjectReference[]
            : ObjectReference
        : Definition extends AnyObject<infer Source>
          ? "selected" extends Source
              ? ObjectReference | readonly ObjectReference[]
              : ObjectReference
          : Definition extends TransferInput
            ? Transfer
            : Definition extends PlaceKey<infer Type>
              ? schema.Output<Type>
              : Definition extends Field<infer Configuration>
                ? Configuration["reference"] extends "none"
                    ? Configuration["value"]
                    : ObjectReference
                : Definition extends schema.Schema
                  ? schema.Output<Definition>
                  : never;

/** Whether an input's value may be absent: an optional one, which its default does not fill. */
type IsOptional<Definition> =
    Definition extends ObjectInput<ObjectType, ActionSource, infer Optional>
        ? Optional
        : Definition extends AnyObject | TransferInput
          ? false
          : Definition extends PlaceKey<schema.Schema, infer Optional>
            ? Optional
            : Definition extends Field<infer Configuration>
              ? Configuration extends { readonly default: true }
                  ? false
                  : Configuration extends { readonly required: true }
                    ? false
                    : true
              : Definition extends schema.Schema
                ? undefined extends schema.Output<Definition>
                    ? true
                    : false
                : true;

/** The values of an action's inputs, by name, the optional ones left out as they may be. */
export type ValuesOf<Inputs extends ActionInputs> = string extends keyof Inputs
    ? JsonObject
    : {
          readonly [
              Name in keyof Inputs as IsOptional<Inputs[Name]> extends false ? Name : never
          ]: ValueOf<Inputs[Name]>;
      } & {
          readonly [
              Name in keyof Inputs as IsOptional<Inputs[Name]> extends false ? never : Name
          ]?: ValueOf<Inputs[Name]>;
      };
