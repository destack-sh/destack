import { ObjectReference, ObjectTypeReference, Subject } from "@destack/sync";
import type { IconName } from "@destack/icon";
import type { SchemaIssue } from "@orpc/contract";
import {
    ActionInput,
    type ActionType,
    type ActionWithin,
    type InputPresence,
    NAMED_TEXT,
} from "../declare/input.ts";
import { ValueType } from "../presentation/value.ts";
import { NumberInput } from "../declare/number.ts";
import { TimeUnit } from "./unit.ts";
import { PackageId } from "@destack/package";
import {
    bigint,
    binary,
    boolean,
    ColumnBuilder,
    TABLE,
    integer,
    blob,
    type BlobDescription,
    blobs,
    blobMap,
    json,
    LogPosition,
    real,
    text,
    type Column,
    type ColumnDefinition,
    type Condition,
    type ColumnValue,
    Composite,
    Expression,
    type JsonCondition,
    type Rollup,
    type RollupEnd,
    type RollupOptionsOf,
    type SQL,
    type ColumnRestore,
    type Encryption,
    type Select,
    type Table,
    textEnum,
    Variant,
} from "@destack/db";
import { Message, NumberFormat, type Localization } from "@destack/locale";
import {
    canonicalize,
    Identifier,
    type JsonObject,
    JsonValue,
    MergePatch,
    PlainDate,
    present,
    schema,
    toJsonSchema,
} from "@destack/schema";
import type { BuilderCall } from "../object/description.ts";
import type { ObjectConstraint } from "../object/constraint.ts";
import type { IdentityOf, ObjectStorage, ObjectType } from "../object/object.ts";
import { Policy } from "@destack/access";
import { FractionalIndex } from "./fractional-index.ts";
import { type ObjectFileLimits, ObjectFile } from "../file/file.ts";
import type { MethodVisibility } from "../method/method.ts";
import { ChoiceDefinition, type ChoiceValue, FieldChoice } from "./choice.ts";
import { Choice } from "../presentation/choice.ts";

import {
    type TextMarkType,
    type TextNodeType,
    TextSchema,
    type TextSpan,
} from "../sequence/index.ts";
import { OBJECT_SCHEMAS } from "../trait/presentable.ts";

/** The longest value a type contributes to an open enum, PostgreSQL's longest identifier. */
const CONTRIBUTED_LENGTH = 63;

/** The rollups that take one related value. */
export const VALUE_ROLLUPS: ReadonlySet<Rollup> = new Set(["min", "max", "first", "last"]);

/** A value rollup's scalar. */
export const ROLLUP_SCALAR = schema.union([schema.number(), schema.string(), schema.boolean()]);

/** The field types objects never show beside their title: long text, structure and ordering. */
const UNSHOWN_TYPES: ReadonlySet<FieldType> = new Set([
    "text",
    "json",
    "fractionalIndex",
    "position",
]);

/** Whether each rollup always has a value: a count is zero without related objects. */
const ROLLUP_REQUIRED = {
    count: true,
    sum: false,
    avg: false,
    min: false,
    max: false,
    first: false,
    last: false,
} as const satisfies Readonly<Record<Rollup, boolean>>;

/** The fields of a structured value. */
const STRUCTURE = schema.looseObject({});

/** The path to the digests of a file's parts in it. */
const PARTS = "parts";

/** The meanings of fields beyond their stored values. */
export const FIELD_TYPES = [
    "string",
    "integer",
    "bigint",
    "number",
    "boolean",
    "binary",
    "time",
    "date",
    "duration",
    "enum",
    "json",
    "message",
    "reference",
    "subject",
    "type",
    "fractionalIndex",
    "file",
    "blob",
    "blobs",
    "blobMap",
    "position",
    "state",
    "text",
    "rollup",
    "struct",
    "variant",
] as const;

/** The meaning of a field beyond its stored value. */
export type FieldType = (typeof FIELD_TYPES)[number];

/** The field type of each builder: an aggregate's value type, else the builder's type. */
const BUILDER_TYPES: Readonly<Record<FieldSource["builder"], FieldType>> = {
    string: "string",
    integer: "integer",
    bigint: "bigint",
    number: "number",
    binary: "binary",
    boolean: "boolean",
    time: "time",
    date: "date",
    duration: "duration",
    fractionalIndex: "fractionalIndex",
    text: "text",
    rollup: "rollup",
    enum: "enum",
    json: "json",
    message: "message",
    file: "file",
    blob: "blob",
    blobs: "blobs",
    blobMap: "blobMap",
    position: "position",
    subject: "subject",
    type: "type",
    state: "state",
    reference: "reference",
    struct: "struct",
    variant: "variant",
};

/** The part a variant stores its kind under, as tagged unions call it. */
const VARIANT_TAG = "kind";

/** The keys of kinds and members, which their columns' names join as `formBoxGeo`. */
const IDENTIFIER = /^[a-z][a-zA-Z0-9]*$/u;

/** The field types whose values are plain text. */
const PLAIN_TEXT: ReadonlySet<FieldType> = new Set(["string", "bigint", "fractionalIndex"]);

/** A field's own activity lines by change, each taking `before` and `after` where it has them. */
export type FieldRevisionMessages = Readonly<
    Partial<Record<"set" | "changed" | "cleared", Message>>
>;

/** The extra permissions reading or writing one field requires. */
export interface FieldAccess {
    /** The permission a caller needs to read the value. */
    readonly read?: string;
    /** The permission a caller needs to write the value. */
    readonly write?: string;
}

/** A state machine a field follows. */
export interface StateMachine {
    /** The state new objects start in. */
    readonly initial: string;
    /** What a new object meets to start in another state, by state, the first one met. */
    readonly starts?: Readonly<Record<string, JsonCondition>>;
    /** The states the work ends in, such as done, which a transition such as reopen may leave. */
    readonly final: readonly string[];
    /** The final state that completes the work, unlike one such as canceled, none by default. */
    readonly completed?: string;
    /** How each state looks, by state, as stored without it. */
    readonly states?: Readonly<Record<string, ChoiceDefinition>>;
    /** The moves an update makes: only those transitions make, the default, or any. */
    readonly moves?: "transitions" | "any";
    /** Transitions by method name. */
    readonly transitions: Readonly<
        Record<
            string,
            {
                /** The states the transition leaves. */
                readonly from: readonly string[];
                /** The state the transition enters. */
                readonly to: string;
                /** The object permission the caller needs. */
                readonly permission: string;
                /** The fields the transition writes beside the state, from its call's input. */
                readonly fields?: readonly string[];
                /** The method moving an object in place of an update, such as finish. */
                readonly method?: string;
                /** Who may call the transition, clients too when it declares none. */
                readonly visibility?: MethodVisibility;
                /** Whether clients predict the transition, true by default. */
                readonly isPredicted?: boolean;
                /** Whether undo takes the transition back, by default where another leads back. */
                readonly isUndoable?: boolean;
                /** What the transition's action reads as, such as Start, absent for no action. */
                readonly title?: Message;
                /** The icon of the transition's action. */
                readonly icon?: IconName;
            }
        >
    >;
}

/** Where a state lies in its machine: initial, final as the machine declares, else active. */
export type StateStage = "initial" | "active" | "final";

/** A state machine a field follows. */
export const StateMachine = {
    /** Name the field holding the time a state field last changed, such as statusChangedAt. */
    changed(name: string): string {
        return `${name}ChangedAt`;
    },

    /** List a machine's states: the initial one, then those it describes or transitions touch. */
    states(machine: StateMachine): [string, ...string[]] {
        // list the described states, then what transitions leave and enter, beside the initial state
        const touched = Object.values(machine.transitions).flatMap((each) => [
            ...each.from,
            each.to,
        ]);
        const described = machine.moves === "any" ? Object.keys(machine.states ?? {}) : [];
        const others = new Set([...described, ...touched]);
        others.delete(machine.initial);

        return [machine.initial, ...others];
    },

    /** Find the transition leading from one state to another, none where no transition does. */
    between(machine: StateMachine, from: string, to: string): string | undefined {
        const found = Object.entries(machine.transitions).find(
            ([, transition]) => transition.to === to && transition.from.includes(from),
        );

        return found?.[0];
    },

    /** Find the method moving an object from one state to another, none where an update does. */
    method(machine: StateMachine, from: string, to: string): string | undefined {
        const name = StateMachine.between(machine, from, to);

        return name === undefined ? undefined : machine.transitions[name]?.method;
    },

    /** Read whether an update moves an object from one state to another. */
    allows(machine: StateMachine, from: string, to: string): boolean {
        return (
            from === to ||
            machine.moves === "any" ||
            StateMachine.between(machine, from, to) !== undefined
        );
    },

    /** List the states an object moves to from a state: itself, then those it reaches. */
    next(machine: StateMachine, from: string): string[] {
        // reach every state of a machine moving freely
        if (machine.moves === "any") {
            return [from, ...StateMachine.states(machine).filter((state) => state !== from)];
        }
        const entered = Object.values(machine.transitions).flatMap((transition) =>
            transition.from.includes(from) ? [transition.to] : [],
        );

        return [...new Set([from, ...entered])];
    },

    /** Read where a state lies in a machine. */
    stage(machine: StateMachine, state: string): StateStage {
        // start at the initial state, end in a declared final one, and pass the rest
        if (state === machine.initial) {
            return "initial";
        } else if (machine.final.includes(state)) {
            return "final";
        }

        return "active";
    },
};

/** The builder call of a field: the builder's name and its arguments as written. */
export type FieldSource =
    | { readonly builder: "string"; readonly arguments: readonly [schema.Schema<string>] }
    | {
          readonly builder: "integer";
          readonly arguments:
              | readonly []
              | readonly [schema.Schema<number> | Readonly<Record<string, ChoiceDefinition>>];
      }
    | {
          readonly builder: "number";
          readonly arguments: readonly [] | readonly [schema.Schema<number>];
      }
    | {
          readonly builder: "boolean";
          readonly arguments:
              | readonly []
              | readonly [{ readonly false: ChoiceDefinition; readonly true: ChoiceDefinition }];
      }
    | {
          readonly builder:
              | "bigint"
              | "binary"
              | "time"
              | "date"
              | "fractionalIndex"
              | "message"
              | "position"
              | "type";
          readonly arguments: readonly [];
      }
    | { readonly builder: "duration"; readonly arguments: readonly [unit: TimeUnit] }
    | {
          readonly builder: "rollup";
          readonly arguments:
              | readonly [measure: Rollup, via: string]
              | readonly [measure: Rollup, via: string, options: RollupOptions];
      }
    | {
          readonly builder: "enum";
          readonly arguments: readonly [
              values: readonly string[],
              choices?: Readonly<Record<string, ChoiceDefinition>>,
          ];
      }
    | {
          readonly builder: "json";
          readonly arguments:
              | readonly [schema.Schema<JsonValue>]
              | readonly [schema.Schema<JsonValue>, JsonOptions];
      }
    | { readonly builder: "file"; readonly arguments: readonly [ObjectFileLimits] }
    | {
          readonly builder: "text";
          readonly arguments: readonly [] | readonly [readonly (TextMarkType | TextNodeType)[]];
      }
    | {
          readonly builder: "blob" | "blobs" | "blobMap";
          readonly arguments: readonly [BlobDescription];
      }
    | { readonly builder: "subject"; readonly arguments: readonly (Policy | ObjectType)[] }
    | { readonly builder: "state"; readonly arguments: readonly [StateMachine] }
    | {
          readonly builder: "reference";
          readonly arguments: readonly [targets?: ReferenceTargets, options?: ReferenceOptions];
      }
    | { readonly builder: "struct"; readonly arguments: readonly [members: FieldMembers] }
    | {
          readonly builder: "variant";
          readonly arguments: readonly [kinds: VariantKinds];
      };

/** The fields of a struct, or of one kind of a variant, by name. */
export type FieldMembers = Readonly<Record<string, Field>>;

/** One kind of a variant: how it looks as a choice, and its members. */
export type VariantKind = ChoiceDefinition & {
    /** The fields a value of the kind has, by name. */
    readonly members: FieldMembers;
};

/** The kinds of a variant, by the key its kind column stores. */
export type VariantKinds = Readonly<Record<string, VariantKind>>;

/** The modifiers a field's description records after its builder call, in decoding order. */
export const FIELD_MODIFIERS = [
    "optional",
    "default",
    "sensitive",
    "personal",
    "labeled",
    "labeledNone",
    "labeledRevisions",
    "references",
    "described",
    "hidden",
    "formatted",
    "open",
    "local",
    "immutable",
    "readOnly",
    "caller",
    "now",
    "guard",
    "guardWrite",
    "relate",
    "inverse",
] as const;

/** The values an enum field stores: a list's, or a map's keys. */
type EnumValueOf<Values> = Values extends readonly string[]
    ? Values[number]
    : keyof Values & string;

/** A value a type contributes to an open enum, named as a property. */
export const ContributedValue = schema
    .string()
    .regex(/^[a-z][a-zA-Z0-9]*$/u)
    .max(CONTRIBUTED_LENGTH);

/** Every state a state machine lists, those it describes once it moves freely. */
export type StateOf<Machine extends StateMachine> =
    | Machine["initial"]
    | (Machine extends {
          readonly moves: "any";
          readonly states: infer States extends NonNullable<StateMachine["states"]>;
      }
          ? keyof States & string
          : never)
    | Machine["transitions"][keyof Machine["transitions"]]["from"][number]
    | Machine["transitions"][keyof Machine["transitions"]]["to"];

/** An enum field, which takes any value other types contribute once open. */
type EnumField<Value extends string> = {
    /** Accept the values other types contribute. */
    readonly open: () => FieldOf<{ value: string; open: true }>;
} & FieldOf<{ value: Value }>;

/** A field's column: not null if required, with any default, sensitive if classified so. */
export type FieldColumn<
    Value extends ColumnValue,
    Required extends boolean,
    Default extends boolean,
    Sensitive extends boolean = false,
> = ColumnDefinition<Value> &
    (Required extends true ? { readonly nullable: false } : {}) &
    (Default extends true ? { readonly default: Value | SQL } : {}) &
    (Sensitive extends true ? { readonly classification: "sensitive" } : {});

/** A field's signature: its value and its flags. */
export interface FieldConfiguration {
    /** The field's meaning, as its builder declares it. */
    readonly type: FieldType;
    /** The value the field stores in its column, none for a struct or variant. */
    readonly value: ColumnValue;
    /** Whether every object must have a value. */
    readonly required: boolean;
    /** Whether an input requires a value or null. */
    readonly nullable: boolean;
    /** Whether creation supplies a value the caller omits. */
    readonly default: boolean;
    /** Whether reading the value requires a separate permission. */
    readonly guarded: boolean;
    /** Whether callers write the value: always, only at creation, or never. */
    readonly written: boolean | "create";
    /** Whether the value is sensitive. */
    readonly sensitive: boolean;
    /** What creation fills the value with: its caller or its time, none for a given value. */
    readonly fill: FieldFill | undefined;
    /** How the value refers to another object: not, by identifier, or by object reference. */
    readonly reference: ReferenceKind;
    /** The relation a reference declares, absent for other fields. */
    readonly relation: string;
    /** The relation a reference's targets read its referrers by, absent for none. */
    readonly inverse: string;
    /** Whether a subject field is open to contributed subjects and sets. */
    readonly open: boolean;
    /** Whether a reference points into its object's own scope, storing no scope of its own. */
    readonly local: boolean;
    /** The state machine the value follows, none for a field that follows none. */
    readonly machine: StateMachine | undefined;
    /** Whether an update writes the value as a merge patch. */
    readonly patched: boolean;
    /** The columns a struct or variant stores its members in, none for another field. */
    readonly parts: FieldParts;
    /** A struct's or variant's whole value, records read under its name, none for another field. */
    readonly record: JsonObject | undefined;
    /** A struct's or variant's whole value as writes give it, none for another field. */
    readonly input: JsonObject | undefined;
    /** The fields within a struct or variant, nested ones too, as one union. */
    readonly leaves: unknown;
}

/** A column a struct or variant stores a member in: its value, and whether every value has it. */
export interface FieldPart {
    /** The value the column stores. */
    readonly value: ColumnValue;
    /** Whether every value of the struct or variant stores one, as far as the member goes. */
    readonly required: boolean;
}

/** The columns a struct or variant stores its members in, by their suffix after its property. */
export type FieldParts = Readonly<Record<string, FieldPart>>;

/** A field's flags as the values it stores, each typed by its signature's flag. */
interface FieldFlags<Configuration extends FieldConfiguration = FieldConfiguration> {
    /** Whether every object must have a value. */
    readonly required: Configuration["required"];
    /** Whether creation supplies a value the caller omits. */
    readonly isDefault: Configuration["default"];
    /** Whether reading the value requires a separate permission. */
    readonly guarded: Configuration["guarded"];
    /** Whether callers write the value. */
    readonly written: Configuration["written"];
    /** Whether the value is sensitive. */
    readonly isSensitive: Configuration["sensitive"];
    /** What creation fills the value with, none for a value callers give. */
    readonly fill: Configuration["fill"];
    /** How the value refers to another object: not, by identifier, or by object reference. */
    readonly reference: Configuration["reference"];
}

/** The flags of a required, written, unguarded field. */
const WRITTEN = {
    required: true,
    isDefault: false,
    guarded: false,
    written: true,
    isSensitive: false,
    fill: undefined,
    reference: "none",
} as const;

/** The signature of a required, written, unguarded field, each absent flag at its default. */
type FieldConfigurationOf<
    Options extends Partial<FieldConfiguration> & { readonly value: ColumnValue },
> = {
    readonly type: Options extends { readonly type: infer Type } ? Type : FieldType;
    readonly value: Options["value"];
    readonly required: Options extends { readonly required: infer Flag } ? Flag : true;
    readonly nullable: false;
    readonly default: Options extends { readonly default: infer Flag } ? Flag : false;
    readonly guarded: Options extends { readonly guarded: infer Flag } ? Flag : false;
    readonly written: Options extends { readonly written: infer Flag } ? Flag : true;
    readonly sensitive: Options extends { readonly sensitive: infer Flag } ? Flag : false;
    readonly fill: Options extends { readonly fill: infer Fill } ? Fill : undefined;
    readonly reference: Options extends { readonly reference: infer Kind } ? Kind : "none";
    readonly relation: never;
    readonly inverse: never;
    readonly open: Options extends { readonly open: infer Flag } ? Flag : false;
    readonly local: Options extends { readonly local: infer Flag } ? Flag : false;
    readonly machine: Options extends { readonly machine: infer Machine extends StateMachine }
        ? Machine
        : undefined;
    readonly patched: Options extends { readonly patched: infer Flag } ? Flag : false;
    readonly parts: Options extends { readonly parts: infer Parts extends FieldParts } ? Parts : {};
    readonly record: Options extends { readonly record: infer Record extends JsonObject }
        ? Record
        : undefined;
    readonly input: Options extends { readonly input: infer Input extends JsonObject }
        ? Input
        : undefined;
    readonly leaves: Options extends { readonly leaves: infer Leaves } ? Leaves : never;
};

/** The members of a union as one intersection, none for no members. */
type Joined<Union> = (Union extends unknown ? (each: Union) => void : never) extends (
    each: infer All,
) => void
    ? All & {}
    : never;

/** Whether both flags are true. */
type Both<Left extends boolean, Right extends boolean> = Left extends true ? Right : false;

/** The columns a member is stored in under a property: its own parts, a reference's, else one. */
type MemberParts<Member, Property extends string, Required extends boolean> =
    Member extends Field<infer Configuration>
        ? Configuration["record"] extends JsonObject
            ? {
                  readonly [
                      Suffix in keyof Configuration["parts"] & string as `${Property}${Suffix}`
                  ]: {
                      readonly value: Configuration["parts"][Suffix]["value"];
                      readonly required: Both<
                          Both<Required, Configuration["required"]>,
                          Configuration["parts"][Suffix]["required"]
                      >;
                  };
              }
            : Configuration["reference"] extends "none"
              ? {
                    readonly [Key in Property]: {
                        readonly value: Configuration["value"];
                        readonly required: Both<Required, Configuration["required"]>;
                    };
                }
              : {
                    readonly [Key in `${Property}${Capitalize<ReferenceKey<Member>>}`]: {
                        readonly value: Configuration["value"];
                        readonly required: Both<Required, Configuration["required"]>;
                    };
                } & {
                    readonly [Key in `${Property}${ReferenceSuffix<Configuration>}`]: {
                        readonly value: string;
                        readonly required: Both<Required, Configuration["required"]>;
                    };
                }
        : never;

/** The columns a struct stores its members in, by suffix after its property. */
type StructParts<Members> = Joined<
    {
        [Name in keyof Members & string]: MemberParts<Members[Name], Capitalize<Name>, true>;
    }[keyof Members & string]
>;

/** The members of one kind of a variant. */
type MembersOf<Kind> = Kind extends { readonly members: infer Members } ? Members : never;

/** The columns a variant stores its kind and members in, by suffix after its property. */
type VariantParts<Kinds> = {
    readonly Kind: { readonly value: keyof Kinds & string; readonly required: true };
} & Joined<
    {
        [Kind in keyof Kinds & string]: {
            [Name in keyof MembersOf<Kinds[Kind]> & string]: MemberParts<
                MembersOf<Kinds[Kind]>[Name],
                `${Capitalize<Kind>}${Capitalize<Name>}`,
                false
            >;
        }[keyof MembersOf<Kinds[Kind]> & string];
    }[keyof Kinds & string]
>;

/** A member's value: a struct's, variant's or reference's whole value, else its column's. */
export type MemberValue<Member, Mode extends "select" | "insert"> =
    Member extends Field<infer Configuration>
        ? Configuration["record"] extends JsonObject
            ? Mode extends "select"
                ? Configuration["record"]
                : Configuration["input"]
            : Configuration["reference"] extends "none"
              ? Configuration["value"]
              : ReferenceParts<Member, Mode> & {
                    readonly [Part in ReferenceKey<Member>]: NonNullable<Configuration["value"]>;
                }
        : never;

/** Whether a member is required. */
type IsRequired<Member> =
    Member extends Field<infer Configuration> ? Configuration["required"] : false;

/** Whether a creation must give a member: a required one without a default. */
type IsGiven<Member> =
    Member extends Field<infer Configuration>
        ? Configuration["default"] extends true
            ? false
            : Configuration["required"]
        : false;

/** Whether a value always has a member: a required one, written without a default. */
type IsPresent<Member, Mode extends "select" | "insert"> = Mode extends "insert"
    ? IsGiven<Member>
    : IsRequired<Member>;

/** The members' values by name, absent where a value may leave them out. */
type MemberValues<Members, Mode extends "select" | "insert"> = {
    readonly [
        Name in keyof Members & string as IsPresent<Members[Name], Mode> extends true ? Name : never
    ]: MemberValue<Members[Name], Mode>;
} & {
    readonly [
        Name in keyof Members & string as IsPresent<Members[Name], Mode> extends true ? never : Name
    ]?: MemberValue<Members[Name], Mode>;
};

/** The fields within some members, nested ones too, as one union. */
type LeavesOf<Members> = {
    [Name in keyof Members & string]: Members[Name] extends Field<infer Configuration>
        ? Configuration["record"] extends JsonObject
            ? Configuration["leaves"]
            : Members[Name]
        : never;
}[keyof Members & string];

/** A type's properties as one object. */
type Flat<Value> = { [Key in keyof Value]: Value[Key] } & {};

/** A struct's value as reads give it or writes take it: its members' values by name. */
export type StructValue<Members, Mode extends "select" | "insert" = "select"> = Flat<
    MemberValues<Members, Mode>
>;

/** A variant's value as reads give it or writes take it: its kind and its members' values. */
export type VariantValue<Kinds, Mode extends "select" | "insert" = "select"> = {
    [Kind in keyof Kinds & string]: Flat<
        { readonly kind: Kind } & MemberValues<MembersOf<Kinds[Kind]>, Mode>
    >;
}[keyof Kinds & string];

/** A struct field's signature: its members' columns, values and fields. */
type StructConfiguration<Members> = FieldConfigurationOf<{
    value: never;
    patched: true;
    parts: StructParts<Members>;
    record: StructValue<Members>;
    input: StructValue<Members, "insert">;
    leaves: LeavesOf<Members>;
}>;

/** A variant field's signature: its kind's and members' columns, values and fields. */
type VariantConfiguration<Kinds> = FieldConfigurationOf<{
    value: never;
    patched: true;
    parts: VariantParts<Kinds>;
    record: VariantValue<Kinds>;
    input: VariantValue<Kinds, "insert">;
    leaves: {
        [Kind in keyof Kinds & string]: LeavesOf<MembersOf<Kinds[Kind]>>;
    }[keyof Kinds & string];
}>;

/** The value a field defaults to: a struct's or variant's as writes give it, else its column's. */
type DefaultOf<Configuration extends FieldConfiguration> =
    Configuration["record"] extends JsonObject
        ? NonNullable<Configuration["input"]>
        : Configuration["value"];

/** A field of a declared signature, each absent flag at its default. */
export type FieldOf<Options extends Partial<FieldConfiguration> & { readonly value: ColumnValue }> =
    Field<FieldConfigurationOf<Options>>;

/** A field's signature with some properties changed. */
type Override<
    Configuration extends FieldConfiguration,
    Changes extends Partial<FieldConfiguration>,
> = {
    readonly [Key in keyof FieldConfiguration]: Key extends keyof Changes
        ? Changes[Key]
        : Configuration[Key];
};

/** A field's signature with its value and relation, its flags the types of the stored values. */
type FlagConfiguration<Configuration extends FieldConfiguration, Flags extends FieldFlags> = {
    readonly type: Configuration["type"];
    readonly value: Configuration["value"];
    readonly relation: Configuration["relation"];
    readonly inverse: Configuration["inverse"];
    readonly required: Flags["required"];
    readonly nullable: Configuration["nullable"];
    readonly default: Flags["isDefault"];
    readonly guarded: Flags["guarded"];
    readonly written: Flags["written"];
    readonly sensitive: Flags["isSensitive"];
    readonly fill: Flags["fill"];
    readonly reference: Flags["reference"];
    readonly open: Configuration["open"];
    readonly local: Configuration["local"];
    readonly machine: Configuration["machine"];
    readonly patched: Configuration["patched"];
    readonly parts: Configuration["parts"];
    readonly record: Configuration["record"];
    readonly input: Configuration["input"];
    readonly leaves: Configuration["leaves"];
};

/** What a structured value keeps alive. */
export interface JsonOptions {
    /** The dotted path to the digests of blobs, such as `file.parts`. */
    readonly blobs: string;
    /** The media types and sizes of the file whose parts they are. */
    readonly limits: ObjectFileLimits;
}

/** How a field refers to something: not, to an object by identifier or reference, or to a type. */
export type ReferenceKind = "none" | "identifier" | "object" | "type";

/** What creation fills a field with: the calling principal, or the call's time. */
export type FieldFill = "caller" | "now";

/** The fields keyed by column, each reference expanded into its columns. */
export type FieldsByColumn<Fields> = {
    readonly [
        Key in keyof Fields & string as Fields[Key] extends Field<infer Configuration>
            ? Configuration["record"] extends JsonObject
                ? never
                : Configuration["reference"] extends "identifier" | "object"
                  ? `${Key}Id`
                  : Configuration["reference"] extends "type"
                    ? `${Key}Type`
                    : Key
            : Key
    ]: Fields[Key] extends Field<infer Configuration>
        ? Configuration["reference"] extends "identifier" | "object"
            ? Field<Override<Configuration, { readonly relation: Key }>>
            : Configuration["reference"] extends "type"
              ? Field<Override<Configuration, { readonly reference: "none" }>>
              : Fields[Key]
        : Fields[Key];
} & {
    readonly [Entry in ReferenceColumnOf<Fields> as `${Entry["key"]}${Entry["suffix"]}`]: Field<
        Override<
            Entry["configuration"],
            {
                readonly value: Entry["suffix"] extends "PackageId" ? PackageId : string;
                readonly reference: "none";
            }
        >
    >;
} & {
    readonly [Key in OpenFieldOf<Fields> as `${Key}Relation`]: Fields[Key] extends Field<
        infer Configuration
    >
        ? Field<
              Override<
                  Configuration,
                  { readonly value: string; readonly reference: "none"; readonly required: false }
              >
          >
        : never;
} & {
    readonly [Entry in RecordPartOf<Fields> as Entry["column"]]: Field<
        FieldConfigurationOf<{ value: Entry["value"]; required: Entry["required"] }>
    >;
};

/** Each column a struct or variant stores a member in, its value, and whether every row has one. */
type RecordPartOf<Fields> = {
    [Key in keyof Fields & string]: Fields[Key] extends Field<infer Configuration>
        ? Configuration["record"] extends JsonObject
            ? {
                  [Suffix in keyof Configuration["parts"] & string]: {
                      readonly column: `${Key}${Suffix}`;
                      readonly value: Configuration["parts"][Suffix]["value"];
                      readonly required: Both<
                          Configuration["required"],
                          Configuration["parts"][Suffix]["required"]
                      >;
                  };
              }[keyof Configuration["parts"] & string]
            : never
        : never;
}[keyof Fields & string];

/** The name of each struct or variant field. */
type RecordName<Fields> = {
    [Key in keyof Fields & string]: Fields[Key] extends Field<infer Configuration>
        ? Configuration["record"] extends JsonObject
            ? Key
            : never
        : never;
}[keyof Fields & string];

/** Each struct's or variant's value under its name, null where an optional one has none. */
type RecordValues<Fields, Mode extends "select" | "insert"> = Mode extends "select"
    ? {
          readonly [Key in RecordName<Fields>]: Fields[Key] extends Field<infer Configuration>
              ? Configuration["required"] extends true
                  ? Configuration["record"]
                  : Configuration["record"] | null
              : never;
      }
    : {
          readonly [
              Key in RecordName<Fields> as IsGiven<Fields[Key]> extends true ? Key : never
          ]: Fields[Key] extends Field<infer Configuration> ? Configuration["input"] : never;
      } & {
          readonly [
              Key in RecordName<Fields> as IsGiven<Fields[Key]> extends true ? never : Key
          ]?: Fields[Key] extends Field<infer Configuration>
              ? Configuration["input"] | (Configuration["required"] extends true ? never : null)
              : never;
      };

/** The name of each reference field. */
type ReferenceName<Fields> = {
    [Key in keyof Fields & string]: Fields[Key] extends Field<infer Configuration>
        ? Configuration["reference"] extends "none"
            ? never
            : Key
        : never;
}[keyof Fields & string];

/** The part of a reference absent when its value is: an object's identifier, or a type. */
type ReferenceKey<Reference> =
    Reference extends Field<infer Configuration>
        ? Configuration["reference"] extends "type"
            ? "type"
            : "id"
        : never;

/** Each reference field's key column, its field's name as the value. */
type ReferenceKeyColumn<Fields> = {
    readonly [
        Key in ReferenceName<Fields> as `${Key}${Capitalize<ReferenceKey<Fields[Key]>>}`
    ]: Key;
};

/** The columns a reference field stores beside its identifier. */
type ReferencePartColumn<Fields> =
    | `${ReferenceColumnOf<Fields>["key"]}${ReferenceColumnOf<Fields>["suffix"]}`
    | `${OpenFieldOf<Fields>}Relation`;

/** The parts of a reference's value beside its key, as reads give and writes take them. */
type ReferenceParts<Reference, Mode extends "select" | "insert"> =
    Reference extends Field<infer Configuration>
        ? Configuration["reference"] extends "type"
            ? Pick<ObjectTypeReference, "packageId">
            : Configuration["open"] extends true
              ? Omit<Subject, "id">
              : Mode extends "select"
                ? Omit<ObjectReference, "id">
                : (Configuration["reference"] extends "object"
                      ? Pick<ObjectReference, "packageId" | "type">
                      : Partial<Pick<ObjectReference, "packageId" | "type">>) &
                      (Configuration["local"] extends true
                          ? Partial<Pick<ObjectReference, "scope">>
                          : Pick<ObjectReference, "scope">)
        : never;

/** A table's row as records read or write it: each reference field as one value under its name. */
export type RecordOf<Fields, Columns, Mode extends "select" | "insert" = "select"> = {
    [
        Name in keyof Columns as Name extends keyof ReferenceKeyColumn<Fields>
            ? ReferenceKeyColumn<Fields>[Name] & string
            : Name extends ReferencePartColumn<Fields> | RecordPartOf<Fields>["column"]
              ? never
              : Name
    ]: Name extends keyof ReferenceKeyColumn<Fields>
        ? ReferenceRecord<
              Columns[Name],
              ReferenceParts<Fields[ReferenceKeyColumn<Fields>[Name] & keyof Fields], Mode>,
              ReferenceKey<Fields[ReferenceKeyColumn<Fields>[Name] & keyof Fields]>
          >
        : Columns[Name];
} & RecordValues<Fields, Mode>;

/** A reference's value under its key column's type: null where the column is null. */
type ReferenceRecord<Value, Parts, Key extends string> =
    | (Parts & { readonly [Part in Key]: NonNullable<Value> })
    | Extract<Value, null | undefined>;

/** The subject fields open to contributed subject sets, by key. */
type OpenFieldOf<Fields> = {
    [Key in keyof Fields & string]: Fields[Key] extends Field<infer Configuration>
        ? Configuration["open"] extends true
            ? Key
            : never
        : never;
}[keyof Fields & string];

/** Each reference field's columns beside its identifier, as key, suffix and signature. */
type ReferenceColumnOf<Fields> = {
    [Key in keyof Fields & string]: Fields[Key] extends Field<infer Configuration>
        ? {
              readonly key: Key;
              readonly suffix: ReferenceSuffix<Configuration>;
              readonly configuration: Configuration;
          }
        : never;
}[keyof Fields & string];

/** The columns a reference stores beside its identifier: none for a local scope or a fixed type. */
type ReferenceSuffix<Configuration extends FieldConfiguration> =
    | (Configuration["reference"] extends "object" ? "PackageId" | "Type" : never)
    | (Configuration["reference"] extends "type" ? "PackageId" : never)
    | (Configuration["reference"] extends "identifier" | "object"
          ? Configuration["local"] extends true
              ? never
              : "Scope"
          : never);

/** Build the column of a field of a value. */
type BuildColumn<Value extends ColumnValue> = (
    name: string,
    owner: string,
    storage: ObjectStorage,
) => ColumnBuilder<ColumnDefinition<Value>>;

/** What a field has beside its flags. */
interface FieldOptions<Configuration extends FieldConfiguration> {
    /** The builder call the field came from. */
    readonly source: FieldSource;
    /** Create the nullable column storing the field. */
    readonly build: (name: string, owner: string, storage: ObjectStorage) => ColumnBuilder;
    /** The relation a reference declares. */
    readonly relation?: Configuration["relation"];
    /** The relation a reference's targets read its referrers by. */
    readonly inverse?: Configuration["inverse"];
    /** The value creation supplies when the caller omits the field. */
    readonly initial?: { readonly value: ColumnValue };
    /** Whether the value is personal data. */
    readonly isPersonal?: boolean;
    /** The field's name as people read it, translated or in a person's own words. */
    readonly label?: Message | string;
    /** The icon beside the field's name. */
    readonly icon?: IconName;
    /** One sentence on what the field stores and when to change it. */
    readonly description?: Message;
    /** What heads the objects without a value, such as No project. */
    readonly none?: Message;
    /** The activity's lines for changes of the field, such as "marked as duplicate of X". */
    readonly revisions?: FieldRevisionMessages;
    /** The field of the type's objects whose value this one holds, such as a span's parent. */
    readonly referenced?: string;
    /** How people read a number field's values. */
    readonly format?: NumberFormat;
    /** Whether a subject field accepts the subjects and sets other types contribute. */
    readonly isOpen?: boolean;
    /** Whether a reference points into its object's own scope, storing no scope of its own. */
    readonly isLocal?: boolean;
    /** Whether no input shows the value. */
    readonly isHidden?: boolean;
    /** Whether an input requires a value or null. */
    readonly isNullable?: Configuration["nullable"];
    /** How a sensitive value is encrypted at rest, randomly unless a lookup finds it by value. */
    readonly encryption?: Encryption;
    /** Which of the sensitive values a space's file has, none by default. */
    readonly restore?: ColumnRestore;
    /** The permissions reading or writing the value requires. */
    readonly access?: FieldAccess;
}

/** A field of an object. */
export class Field<Configuration extends FieldConfiguration = FieldConfiguration> {
    /** The builder call the field came from, which sets its meaning, target and storage. */
    readonly source: FieldSource;
    /** The relation a reference declares, absent until its object keys it. */
    readonly relation: Configuration["relation"] | undefined;
    /** The relation a reference's targets read its referrers by, absent for none. */
    readonly inverseRelation: Configuration["inverse"] | undefined;
    /** Whether every object must have a value. */
    readonly required: Configuration["required"];
    /** Whether creation supplies a value the caller omits. */
    readonly isDefault: Configuration["default"];
    /** Whether reading the value requires a separate permission. */
    readonly guarded: Configuration["guarded"];
    /** Whether callers write the value. */
    readonly written: Configuration["written"];
    /** Whether the value is sensitive. */
    readonly isSensitive: Configuration["sensitive"];
    /** What creation fills the value with, none for a value callers give. */
    readonly fill: Configuration["fill"];
    /** How the value refers to another object: not, by identifier, or by object reference. */
    readonly reference: Configuration["reference"];
    /** The value creation supplies when the caller omits the field. */
    readonly initial: { readonly value: ColumnValue } | undefined;
    /** Whether the value is personal data, exported and erased with its subject. */
    readonly isPersonal: boolean;
    /** The field's name as people read it, translated or in a person's own words, else absent. */
    readonly label: Message | string | undefined;
    /** The icon beside the field's name, absent for none. */
    readonly icon: IconName | undefined;
    /** One sentence on what the field stores and when to change it, absent for none. */
    readonly description: Message | undefined;
    /** What heads the objects without a value, such as No project, absent for the plain one. */
    readonly none: Message | undefined;
    /** The activity's lines for changes of the field, absent for the plain ones. */
    readonly revisions: FieldRevisionMessages | undefined;
    /** The field of the type's objects whose value this one holds, absent for none. */
    readonly referenced: string | undefined;
    /** How people read a number field's values, absent for plain numbers and other fields. */
    readonly format: NumberFormat | undefined;
    /** The schema of the field's merge patches once built, null for values writes replace whole. */
    #patch: schema.Schema<JsonValue> | null | undefined;
    /** The field's choices as plain data once read, null for a field without choices. */
    #choices: readonly FieldChoice[] | null | undefined;
    /** What the field's values are once read. */
    #valueType: ValueType | undefined;
    /** The schema of the field's values in JSON once built. */
    #json: schema.Schema | undefined;
    /** Whether a subject field accepts contributed subjects and sets. */
    readonly isOpen: boolean;
    /** Whether a reference points into its object's own scope, storing no scope of its own. */
    readonly isLocal: boolean;
    /** Whether no input shows the value. */
    readonly isHidden: boolean;
    /** Whether an input requires a value or null. */
    readonly isNullable: Configuration["nullable"];
    /** How a sensitive value is encrypted at rest, randomly unless a lookup finds it by value. */
    readonly encryption: Encryption;
    /** Which of the sensitive values a space's file has. */
    readonly restore: ColumnRestore;
    /** The permissions reading or writing the value requires. */
    readonly access: FieldAccess | undefined;
    /** Create the nullable column storing the field. */
    readonly #build: (name: string, owner: string, storage: ObjectStorage) => ColumnBuilder;
    /** What a reference refers to, absent for other fields. */
    readonly #reference: ReferenceTarget | undefined;
    /** The referenced object type, resolved on each call, absent for other fields. */
    readonly #target: (() => ObjectType) | undefined;

    /** Retain the field's meaning, storage and flags. */
    constructor(definition: FieldOptions<Configuration> & FieldFlags<Configuration>) {
        // retain the source, the modifiers and the column builder
        this.source = definition.source;
        this.relation = definition.relation;
        this.inverseRelation = definition.inverse;
        this.initial = definition.initial;
        this.isPersonal = definition.isPersonal ?? false;
        this.label = definition.label;
        this.icon = definition.icon;
        this.description = definition.description;
        this.none = definition.none;
        this.revisions = definition.revisions;
        this.referenced = definition.referenced;
        this.format = definition.format;
        this.isOpen = definition.isOpen ?? false;
        this.isLocal = definition.isLocal ?? false;
        this.isHidden = definition.isHidden ?? false;
        this.isNullable = definition.isNullable ?? false;
        this.encryption = definition.encryption ?? "randomized";
        this.restore = definition.restore ?? "none";
        this.access = definition.access;
        this.#build = definition.build;

        // read what a reference refers to once
        this.#reference = ReferenceTarget.of(definition.source);
        this.#target = this.#reference?.kind === "object" ? this.#reference.target : undefined;

        // retain the flags
        this.required = definition.required;
        this.isDefault = definition.isDefault;
        this.guarded = definition.guarded;
        this.written = definition.written;
        this.isSensitive = definition.isSensitive;
        this.fill = definition.fill;
        this.reference = definition.reference;
    }

    /** The field's meaning, as its builder declares it. */
    get type(): FieldType {
        return BUILDER_TYPES[this.source.builder];
    }

    /** Whether a value is the one an object starts with: its default, else none. */
    isInitial(value: JsonValue): boolean {
        const initial = schema.json().safeParse(this.initial?.value ?? null).data;

        return initial !== undefined && canonicalize(initial) === canonicalize(value);
    }

    /** The relation and column of a value rollup. */
    get valueRollup():
        | { readonly measure: Rollup; readonly via: string; readonly column: string }
        | undefined {
        // read a value rollup's column
        const { source } = this;
        if (source.builder !== "rollup" || !VALUE_ROLLUPS.has(source.arguments[0])) {
            return undefined;
        }
        const [measure, via, options] = source.arguments;
        const column = present(options?.column, `the column of a ${measure} rollup`);

        return { measure, via, column };
    }

    /** The expression a rollup computes on each read, none for another field. */
    get expression(): Expression | undefined {
        // measure the relation's objects of a rollup
        if (this.source.builder !== "rollup") {
            return undefined;
        }
        const [measure, via, options] = this.source.arguments;
        const where = options?.where === undefined ? {} : { where: options.where };

        // build the measure's expression
        if (measure === "first" || measure === "last") {
            const column = present(options?.column, `a ${measure} rollup's column`);
            const by = present(options?.by, `a ${measure} rollup's order`);

            return Expression.rollup(measure, via, { column, by, ...where });
        } else if (measure === "count") {
            return Expression.rollup(measure, via, where);
        }
        const column = present(options?.column, `a ${measure} rollup's column`);

        return Expression.rollup(measure, via, { column, ...where });
    }

    /** The referenced object type, for references to objects. */
    get target(): (() => ObjectType) | undefined {
        return this.#target;
    }

    /** The field a reference's target shares with the row, absent for none. */
    get within(): string | undefined {
        const { source } = this;

        return source.builder === "reference" ? source.arguments[1]?.within : undefined;
    }

    /** Whether the row's changes belong to the history of the object it refers to. */
    get isContent(): boolean {
        const { source } = this;

        return source.builder === "reference" && source.arguments[1]?.history === true;
    }

    /** The types a reference to several types takes, empty for any type, absent otherwise. */
    get types(): readonly (ObjectType | Policy)[] | undefined {
        // read the listed targets, none for any type
        const { source } = this;
        if (source.builder !== "reference") {
            return undefined;
        }
        const [targets] = source.arguments;

        return targets === undefined ? [] : ReferenceTargets.isList(targets) ? targets : undefined;
    }

    /** Whether the store sets the value, callers never writing it. */
    get isReadOnly(): boolean {
        return this.written === false;
    }

    /** Whether people see the field beside its object's title. */
    get isShown(): boolean {
        // hide a field the server derives: read-only, without a fill
        const isDerived = this.isReadOnly && this.fill === undefined;

        return !this.isHidden && !UNSHOWN_TYPES.has(this.type) && !isDerived;
    }

    /** Whether a foreign key checks the reference: one type, unless deleting it keeps the row. */
    get isForeignKey(): boolean {
        const { source } = this;

        return (
            this.target !== undefined &&
            source.builder === "reference" &&
            source.arguments[1]?.delete !== "keep"
        );
    }

    /** The principal kinds a principal reference or subject field accepts. */
    get principals(): readonly Policy[] | undefined {
        // accept a subject field's kinds, or a principal reference's kind
        const { source } = this;
        if (source.builder === "subject") {
            return source.arguments.length === 0
                ? undefined
                : source.arguments.map((kind) => Field.principal(kind));
        }

        return this.#reference?.kind === "principal" ? [this.#reference.target] : undefined;
    }

    /** What the field's values are: their kind, and what reading and taking one need. */
    get valueType(): ValueType {
        this.#valueType ??= this.#readValueType();

        return this.#valueType;
    }

    /** Read what the field's values are, as declared. */
    #readValueType(): ValueType {
        // take objects of a reference's type or types, one of the field's choices, or a number
        const { source } = this;
        const target = this.type === "reference" ? this.target?.() : undefined;
        const id = source.builder === "string" ? source.arguments[0].meta()?.id : undefined;
        const named = id === undefined ? undefined : NAMED_TEXT[id];
        if (target !== undefined) {
            return { kind: "object", types: [target.typeReference] };
        } else if (this.types !== undefined) {
            return { kind: "object", types: Field.#objectTypes(this.types) };
        } else if (this.choices !== undefined) {
            return { kind: "choice", choices: this.choices, machine: this.machine };
        } else if (source.builder === "integer" || source.builder === "number") {
            return { kind: "number", ...Field.numbers(source, this.format) };
        }
        // take JSON its schema takes, and a person
        else if (source.builder === "json") {
            const described = toJsonSchema(source.arguments[0], OBJECT_SCHEMAS);

            return { kind: "json", schema: JsonValue.object(described) };
        } else if (source.builder === "subject" || this.principals !== undefined) {
            return { kind: "person" };
        }
        // take a struct's members, and one of a variant's kinds with its members
        else if (source.builder === "struct") {
            return { kind: "struct", members: Field.#inputs(source.arguments[0]) };
        } else if (source.builder === "variant") {
            const kinds = Object.entries(source.arguments[0]).map(
                ([value, { members, ...look }]) => ({
                    value,
                    ...look,
                    members: Field.#inputs(members),
                }),
            );

            return { kind: "variant", tag: VARIANT_TAG, kinds, times: undefined };
        }
        // take a stored file by its named schema
        else if (source.builder === "file") {
            return {
                kind: "json",
                schema: JsonValue.object(toJsonSchema(ObjectFile, OBJECT_SCHEMAS)),
            };
        }
        // take a time to the minute, a duration in its unit, a count, a date and a truth
        else if (source.builder === "time") {
            return { kind: "time", unit: "millisecond", precision: "minute" };
        } else if (source.builder === "duration") {
            return { kind: "duration", unit: source.arguments[0] };
        }
        // refuse a value rollup: RelationGraph types it
        else if (source.builder === "rollup" && VALUE_ROLLUPS.has(source.arguments[0])) {
            throw new TypeError("RelationGraph.valueType types a value rollup");
        } else if (this.type === "rollup") {
            return {
                kind: "number",
                ...(this.format === undefined ? {} : { format: this.format }),
            };
        } else if (this.type === "date" || this.type === "boolean") {
            return { kind: this.type };
        }
        // take a language, a time zone or a web address by its schema
        else if (named !== undefined) {
            return { kind: named };
        }
        // take a message and a text's spans
        else if (this.type === "message") {
            return { kind: "message" };
        } else if (this.type === "text") {
            return {
                kind: "text",
                form: "spans",
                schema: present(this.textSchema, "a text's schema"),
            };
        }
        // take an identifier by its prefix, else plain text
        else if (PLAIN_TEXT.has(this.type)) {
            const pattern =
                source.builder === "string"
                    ? toJsonSchema(source.arguments[0])["pattern"]
                    : undefined;
            const identity = typeof pattern === "string" ? Identifier.identity(pattern) : undefined;

            return identity === undefined
                ? { kind: "text", form: "plain" }
                : { kind: "text", form: "identifier", identity };
        }

        // take any JSON
        return ValueType.any;
    }

    /** The field targets share with the row: their own of the same name, else their parent. */
    get shared(): ActionWithin | undefined {
        // share nothing outside a reference within a field
        const { within } = this;
        const target = this.type === "reference" ? this.target?.() : undefined;
        if (within === undefined || target === undefined) {
            return undefined;
        }
        // share the field the target has of the same name
        else if (Object.hasOwn(target.fields, within)) {
            return { field: within, as: within };
        }
        // share the target's parent where it nests, else nothing for its type to refuse
        else {
            return target.parent === undefined ? undefined : { field: within, as: "parent" };
        }
    }

    /** Build the action input the field takes: objects picked, else a value of its type. */
    actionInput(
        name: string,
        presence?: InputPresence,
        valueType: ValueType = this.valueType,
    ): ActionInput {
        // pick objects of a reference's type within the field's scope, or of its types anywhere
        const within = this.shared;
        const type: ActionType =
            valueType.kind === "object"
                ? {
                      ...valueType,
                      source: "picked",
                      where: undefined,
                      within,
                      isSeveral: false,
                      typesByChoice: undefined,
                      under: undefined,
                      initial: undefined,
                      permission: undefined,
                  }
                : valueType;
        const declared = this.isDefault ? "default" : this.required ? "required" : "optional";
        const target = this.type === "reference" ? this.target?.() : undefined;

        return new ActionInput({
            name,
            label: this.label ?? target?.title,
            presence: presence ?? declared,
            type,
            icon: this.icon,
            description: this.description,
            default: this.initial === undefined ? undefined : JsonValue.of(this.initial.value),
            isHidden: this.isHidden,
            isNullable: !this.required,
            none: this.none,
        });
    }

    /** Read a stored value as a choice, titled as stored where the field lists it no more. */
    choice(value: ChoiceValue, localization: Localization): Choice {
        const listed = this.choices?.find((each) => each.value === value);

        return Choice.of(listed ?? { value }, localization);
    }

    /** The values an enum, a state, an integer or a truth with choices takes, as each looks. */
    get choices(): readonly FieldChoice[] | undefined {
        // read them once as plain data
        if (this.#choices === undefined) {
            const choices = this.#readChoices();
            this.#choices = choices === undefined ? null : FieldChoice.array().parse(choices);
        }

        return this.#choices ?? undefined;
    }

    /** Read the values an enum, a state, an integer or a truth with choices takes, as declared. */
    #readChoices(): readonly FieldChoice[] | undefined {
        // read the builder's values, a machine's states, or an integer's or a truth's choices
        const { machine, source } = this;
        const [chosen] = source.builder === "integer" ? source.arguments : [];

        // read an enum's values
        if (source.builder === "enum") {
            const looks = source.arguments[1];

            return source.arguments[0].map((value) => ({ value, ...looks?.[value] }));
        }
        // read a machine's states from the initial one as they are reached
        else if (machine !== undefined) {
            const looks = machine.states;

            return StateMachine.states(machine).map((value) => ({ value, ...looks?.[value] }));
        }
        // read an integer's declared choices, each by its number
        else if (chosen !== undefined && !(chosen instanceof schema.Schema)) {
            return Object.entries(chosen).map(([key, look]) => ({ value: Number(key), ...look }));
        }
        // read a truth's declared choices, false then true
        else if (source.builder === "boolean" && source.arguments[0] !== undefined) {
            const looks = source.arguments[0];

            return [
                { value: false, ...looks.false },
                { value: true, ...looks.true },
            ];
        }

        return undefined;
    }

    /** The schema of a merge patch of the field's value, none for a value writes replace whole. */
    get patch(): schema.Schema<JsonValue> | undefined {
        // build the patch schema once
        const { source } = this;
        if (this.#patch !== undefined) {
            return this.#patch ?? undefined;
        }

        // patch a JSON object by merge patch
        if (source.builder === "json") {
            this.#patch = MergePatch.schema(source.arguments[0]) ?? null;
        }
        // patch a struct by its members
        else if (source.builder === "struct") {
            this.#patch = Field.#patchObject(source.arguments[0]);
        }
        // patch a variant by its kinds' members
        else if (source.builder === "variant") {
            this.#patch = Field.#patchUnion(source.arguments[0]);
        }
        // replace any other value whole
        else {
            this.#patch = null;
        }

        return this.#patch ?? undefined;
    }

    /**
     * Apply a merge patch to a stored value by member, replacing a variant of another kind.
     *
     * A variant of the same kind merges, as each member is a column and the stored kind is known.
     * A union in a JSON field is one value, which a patch replaces whole.
     */
    merge(stored: JsonValue, patch: JsonValue): JsonValue {
        // merge a JSON object by its patch
        const { source } = this;
        if (source.builder === "json") {
            return MergePatch.apply(source.arguments[0], stored, patch);
        }
        // replace a value without members whole
        else if (!JsonValue.isObject(stored) || !JsonValue.isObject(patch)) {
            return patch;
        }

        // start another kind from the given members
        const members = this.#membersOf(stored, patch);
        if (members === undefined) {
            return source.builder === "variant"
                ? Object.fromEntries(JsonValue.entries(patch).filter(([, value]) => value !== null))
                : patch;
        }

        // merge each given member
        const merged: Record<string, JsonValue> = Object.fromEntries(JsonValue.entries(stored));
        for (const [name, value] of JsonValue.entries(patch)) {
            const member = members[name];
            if (value === null) {
                delete merged[name];
            } else {
                merged[name] =
                    member === undefined ? value : member.merge(stored[name] ?? null, value);
            }
        }

        return merged;
    }

    /** Build the merge patch that turns a stored value into another. */
    diff(before: JsonValue, after: JsonValue): JsonValue {
        // compare a JSON object by its schema
        const { source } = this;
        if (source.builder === "json") {
            return MergePatch.diff(source.arguments[0], before, after);
        }

        // write a value without members and another kind whole
        const isObject = JsonValue.isObject(before) && JsonValue.isObject(after);
        const members = isObject ? this.#membersOf(before, after) : undefined;
        if (!isObject || members === undefined) {
            return after;
        }

        // remove the members that go, and patch those that change
        const removed = JsonValue.entries(before)
            .filter(([name]) => after[name] === undefined)
            .map(([name]): [string, JsonValue] => [name, null]);
        const changed = JsonValue.entries(after)
            .filter(([name, value]) => !JsonValue.equals(before[name], value))
            .map(([name, value]): [string, JsonValue] => [
                name,
                members[name]?.diff(before[name] ?? null, value) ?? value,
            ]);

        return Object.fromEntries([...removed, ...changed]);
    }

    /** Read the members two values share, none for two kinds and for a value without members. */
    #membersOf(stored: JsonObject, value: JsonObject): FieldMembers | undefined {
        // take a struct's members
        const { source } = this;
        if (source.builder === "struct") {
            return source.arguments[0];
        }
        // take the kind's members where both are of it
        else if (source.builder === "variant") {
            const kind = value[VARIANT_TAG] ?? stored[VARIANT_TAG];

            return typeof kind === "string" && kind === stored[VARIANT_TAG]
                ? source.arguments[0][kind]?.members
                : undefined;
        } else {
            return undefined;
        }
    }

    /** List the issues of a JSON value the field does not take, at a path. */
    issues(value: unknown, path: readonly string[]): SchemaIssue[] {
        // validate it as the field's column reads JSON, building that schema once
        this.#json ??= this.json;
        const parsed = this.#json.safeParse(value);

        return parsed.success
            ? []
            : parsed.error.issues.map((issue) => ({
                  path: [...path, ...issue.path.map(String)],
                  message: issue.message,
              }));
    }

    /** Report whether a value is one of the field's choices that people no longer choose. */
    isArchived(value: unknown): boolean {
        return (this.choices ?? []).some(
            (choice) => choice.archivedAt !== undefined && choice.value === value,
        );
    }

    /** Whether the field groups objects: by its choices, its ordered references, or by subject. */
    get isGrouping(): boolean {
        return (
            this.choices !== undefined ||
            this.target?.().order !== undefined ||
            this.type === "subject"
        );
    }

    /** Whether the values have an order: states, numbered choices or ordered objects. */
    get isOrdered(): boolean {
        const isNumbered = this.type === "integer" && this.choices !== undefined;

        return isNumbered || this.machine !== undefined || this.target?.().order !== undefined;
    }

    /** The marks and nodes a text field allows beside characters, absent for other fields. */
    get textSchema(): TextSchema | undefined {
        const { source } = this;

        return source.builder === "text"
            ? TextSchema.of(...(source.arguments[0] ?? []))
            : undefined;
    }

    /** The state machine the value follows, none for a field that follows none. */
    get machine(): Configuration["machine"] {
        return this.source.builder === "state" ? this.source.arguments[0] : undefined;
    }

    /** The unit a duration field counts in, absent for another field. */
    get unit(): TimeUnit | undefined {
        return this.source.builder === "duration" ? this.source.arguments[0] : undefined;
    }

    /** The media types and sizes of the file the field stores, absent for a field without one. */
    get limits(): ObjectFileLimits | undefined {
        // read a file field's limits, else those of a structured field's file
        const { source } = this;

        return source.builder === "file"
            ? source.arguments[0]
            : source.builder === "json"
              ? source.arguments[1]?.limits
              : undefined;
    }

    /** Whether this field can store a signed object file. */
    get hasFile(): boolean {
        return (
            this.source.builder === "file" ||
            (this.source.builder === "json" && this.source.arguments[1] !== undefined)
        );
    }

    /** Find the file in a value of the field, with the limits it keeps to. */
    file(
        value: unknown,
    ): { readonly file: ObjectFile; readonly limits: ObjectFileLimits } | undefined {
        // read a file field's value, else the file whose parts a structured value's path leads to
        const { source } = this;
        const options =
            source.builder === "file"
                ? { blobs: PARTS, limits: source.arguments[0] }
                : source.builder === "json"
                  ? source.arguments[1]
                  : undefined;
        const steps = options?.blobs.split(".").slice(0, -1) ?? [];
        const found = steps.reduce<unknown>(
            (each, name) => STRUCTURE.safeParse(each).data?.[name],
            value,
        );

        return options === undefined || found === undefined || found === null
            ? undefined
            : { file: ObjectFile.parse(found), limits: options.limits };
    }

    /** Create the column storing the field, its definition following the field's flags. */
    column(name: string, owner: string, storage: ObjectStorage): ColumnBuilder {
        // build the nullable column
        let column: ColumnBuilder = this.#build(name, owner, storage);

        // mark sensitive and personal values
        if (this.isSensitive) {
            column = column.sensitive(this.encryption, { restore: this.restore });
        } else if (this.isPersonal) {
            column = column.personal();
        }

        // supply the default
        if (this.initial) {
            column = column.default(this.initial.value);
        }

        // require a value, except where replicas store a guarded value concealed
        if (this.required && !this.guarded) {
            column = column.notNull();
        }

        return column;
    }

    /** Allow the field to be absent. */
    optional(): Field<Override<Configuration, { readonly required: false }>> {
        return this.#with({ ...this.#flags, required: false });
    }

    /** Require a value or null, for a field of a method's input. */
    nullable(): Field<
        Override<Configuration, { readonly required: false; readonly nullable: true }>
    > {
        return new Field<
            Override<Configuration, { readonly required: false; readonly nullable: true }>
        >({ ...this.#options, ...this.#flags, required: false, isNullable: true });
    }

    /** Supply a value when creation omits the field. */
    default(
        value: DefaultOf<Configuration>,
    ): Field<Override<Configuration, { readonly default: true }>> {
        return this.#with({ ...this.#flags, isDefault: true }, { initial: { value } });
    }

    /** Replace the default by a value, or by none. */
    #defaulted(value: JsonValue | undefined): Field {
        const { initial: _initial, ...options } = this.#options;

        return new Field({
            ...options,
            ...this.#flags,
            isDefault: value !== undefined,
            ...(value === undefined ? {} : { initial: { value } }),
        });
    }

    /**
     * Encrypt the value at rest, out of logs, audit details, sync and fingerprints.
     *
     * A space's file lacks the value unless the field restores "all".
     */
    sensitive(
        encryption: Encryption = "randomized",
        { restore = "none" }: { readonly restore?: ColumnRestore } = {},
    ): Field<Override<Configuration, { readonly sensitive: true }>> {
        return this.#with({ ...this.#flags, isSensitive: true }, { encryption, restore });
    }

    /** Mark the value as personal data, exported and erased with its subject. */
    personal(): Field<Configuration> {
        return new Field<Configuration>({ ...this.#options, ...this.#flags, isPersonal: true });
    }

    /** Label the field as people read it, such as Due at, with an icon beside the label. */
    labeled(label: Message, icon?: IconName): Field<Configuration> {
        return new Field<Configuration>({
            ...this.#options,
            ...this.#flags,
            label,
            ...(icon === undefined ? {} : { icon }),
        });
    }

    /** Label the objects without a value, such as No project. */
    labeledNone(none: Message): Field<Configuration> {
        return new Field<Configuration>({ ...this.#options, ...this.#flags, none });
    }

    /** Phrase the activity's lines for the field's changes, each taking `before` and `after`. */
    labeledRevisions(revisions: FieldRevisionMessages): Field<Configuration> {
        return new Field<Configuration>({ ...this.#options, ...this.#flags, revisions });
    }

    /** Hold the value of a field of another object of the type, such as a span's parent span. */
    references(key: string): Field<Configuration> {
        // refuse a key on anything but words
        if (this.type !== "string") {
            throw new TypeError("only string fields hold the key of another object");
        }

        return new Field<Configuration>({ ...this.#options, ...this.#flags, referenced: key });
    }

    /** Describe in one sentence what the field stores and when to change it. */
    described(description: Message): Field<Configuration> {
        return new Field<Configuration>({ ...this.#options, ...this.#flags, description });
    }

    /** Leave the field out of the inputs people see, as they never set it by hand. */
    hidden(): Field<Configuration> {
        return new Field<Configuration>({ ...this.#options, ...this.#flags, isHidden: true });
    }

    /** Write the field's numbers as people read them, such as a share or an amount. */
    formatted(format: NumberFormat): Field<Configuration> {
        // refuse a format of no number
        if (this.type !== "integer" && this.type !== "number") {
            throw new TypeError("only number fields have a number format");
        }

        // refuse a currency or a unit no language writes
        if (!NumberFormat.safeParse(format).success) {
            throw new TypeError(
                `format ${JSON.stringify(format)} is not supported by any language`,
            );
        }

        return new Field<Configuration>({ ...this.#options, ...this.#flags, format });
    }

    /** Accept what other types contribute: subjects and subject sets, or an enum's values. */
    open(): Field<Override<Configuration, { readonly open: true }>> {
        // refuse a field no type contributes to
        if (this.type !== "subject" && this.type !== "enum") {
            throw new TypeError("only subject and enum fields are open to other types");
        }

        // store any contributed value of an enum
        const options = this.#options;
        const build: BuildColumn<ColumnValue> =
            this.type === "enum"
                ? (name) => Field.validated(name, ContributedValue)
                : options.build;

        return new Field<Override<Configuration, { readonly open: true }>>({
            ...options,
            ...this.#flags,
            build,
            isOpen: true,
        });
    }

    /** Point into the object's own scope, its scope read from the object's and stored nowhere. */
    local(): Field<Override<Configuration, { readonly local: true }>> {
        if (this.reference === "none" || this.isOpen) {
            throw new TypeError("only references to objects are local to their object's scope");
        }

        return new Field<Override<Configuration, { readonly local: true }>>({
            ...this.#options,
            ...this.#flags,
            isLocal: true,
        });
    }

    /** Write the value only at creation, leaving it out of updates. */
    immutable(): Field<Override<Configuration, { readonly written: "create" }>> {
        return this.#with({ ...this.#flags, written: "create" });
    }

    /** Fill the field with the principal creating the object. */
    caller(): Field<
        Override<
            Configuration,
            { readonly default: true; readonly written: false; readonly fill: "caller" }
        >
    > {
        if (this.principals === undefined && this.type !== "subject") {
            throw new TypeError(
                "only principal references and subject fields can default to the calling principal",
            );
        }

        return this.#with({ ...this.#flags, isDefault: true, written: false, fill: "caller" });
    }

    /** Fill the field with the time of the call creating the object. */
    now(): Field<
        Override<
            Configuration,
            { readonly default: true; readonly written: false; readonly fill: "now" }
        >
    > {
        if (this.type !== "time") {
            throw new TypeError("only time fields can default to the call's time");
        }

        return this.#with({ ...this.#flags, isDefault: true, written: false, fill: "now" });
    }

    /** Declare the field holding the time this state field last changed, read as the field is. */
    changeTime(): Field {
        // leave the time to the store, guarding its reads by this field's own read permission
        const time = field.time().optional().readOnly();
        const read = this.access?.read;

        return read === undefined ? time : time.guard({ read });
    }

    /** Leave the value to the store, which sets it, callers never writing it. */
    readOnly(): Field<
        Override<Configuration, { readonly default: true; readonly written: false }>
    > {
        return this.#with({ ...this.#flags, isDefault: true, written: false });
    }

    /** Require a permission to read the value, and optionally another to write it. */
    guard(access: {
        readonly read: string;
        readonly write?: string;
    }): Field<Override<Configuration, { readonly guarded: true }>> {
        return this.#with(
            { ...this.#flags, guarded: true },
            { access: { ...this.access, ...access } },
        );
    }

    /** Require a permission to write the value, leaving reads to the object's permissions. */
    guardWrite(permission: string): Field<Configuration> {
        return new Field<Configuration>({
            ...this.#options,
            ...this.#flags,
            access: { ...this.access, write: permission },
        });
    }

    /** Build the field a builder call makes alone, before any modifier. */
    static #replay(source: FieldSource): Field {
        // refuse a builder call making no field
        const built: unknown = Reflect.apply(field[source.builder], field, source.arguments);
        if (!Field.is(built)) {
            throw new TypeError(`field builder '${source.builder}' does not make a field`);
        }

        return built;
    }

    /** Decide whether a value is a field. */
    static is(value: unknown): value is Field {
        return value instanceof Field;
    }

    /** Describe the field as builder calls: its builder's, then each effective modifier's. */
    describe(): readonly [FieldSource, ...BuilderCall[]] {
        // compare with the field the builder call makes alone
        const plain = Field.#replay(this.source);
        const { initial, access } = this;
        const isDefaulted =
            initial !== undefined &&
            this.fill === undefined &&
            (plain.initial === undefined || !JsonValue.equals(initial.value, plain.initial.value));
        const restored = this.restore === "none" ? [] : [{ restore: this.restore }];
        const isPlain = this.encryption === "randomized" && restored.length === 0;
        const modifiers: BuilderCall[] = [
            ...(plain.required && !this.required ? [{ builder: "optional", arguments: [] }] : []),
            ...(isDefaulted ? [{ builder: "default", arguments: [initial.value] }] : []),
            ...(this.isSensitive && !plain.isSensitive
                ? [
                      {
                          builder: "sensitive",
                          arguments: isPlain ? [] : [this.encryption, ...restored],
                      },
                  ]
                : []),
            ...(this.isPersonal && !plain.isPersonal
                ? [{ builder: "personal", arguments: [] }]
                : []),
            ...(this.label === undefined
                ? []
                : [
                      {
                          builder: "labeled",
                          arguments:
                              this.icon === undefined ? [this.label] : [this.label, this.icon],
                      },
                  ]),
            ...(this.none === undefined
                ? []
                : [{ builder: "labeledNone", arguments: [this.none] }]),
            ...(this.revisions === undefined
                ? []
                : [{ builder: "labeledRevisions", arguments: [this.revisions] }]),
            ...(this.referenced === undefined
                ? []
                : [{ builder: "references", arguments: [this.referenced] }]),
            ...(this.description === undefined
                ? []
                : [{ builder: "described", arguments: [this.description] }]),
            ...(this.isHidden && !plain.isHidden ? [{ builder: "hidden", arguments: [] }] : []),
            ...(this.format === undefined
                ? []
                : [{ builder: "formatted", arguments: [this.format] }]),
            ...(this.isOpen && !plain.isOpen ? [{ builder: "open", arguments: [] }] : []),
            ...(this.isLocal && !plain.isLocal ? [{ builder: "local", arguments: [] }] : []),
            ...(this.written === "create" && plain.written !== "create"
                ? [{ builder: "immutable", arguments: [] }]
                : []),
            ...(this.written === false && this.fill === undefined && plain.written !== false
                ? [{ builder: "readOnly", arguments: [] }]
                : []),
            ...(this.fill !== undefined && plain.fill === undefined
                ? [{ builder: this.fill, arguments: [] }]
                : []),
        ];

        // guard reads and writes, and declare the reference's relation
        const guarded =
            access?.read !== undefined
                ? [{ builder: "guard", arguments: [access] }]
                : access?.write !== undefined
                  ? [{ builder: "guardWrite", arguments: [access.write] }]
                  : [];
        const related =
            this.relation === undefined ? [] : [{ builder: "relate", arguments: [this.relation] }];
        const inverted =
            this.inverseRelation === undefined
                ? []
                : [{ builder: "inverse", arguments: [this.inverseRelation] }];

        return [this.source, ...modifiers, ...guarded, ...related, ...inverted];
    }

    /** Whether people set the field's JSON as a whole: a list, or a value of a named schema. */
    get isInputSchema(): boolean {
        // read the shape of the stored JSON
        const { source } = this;
        const [stored] = source.arguments;
        if (source.builder !== "json" || this.isHidden || !(stored instanceof schema.Schema)) {
            return false;
        }

        return stored.def.type === "array" || stored.meta()?.id !== undefined;
    }

    /** Whether the field refers to an object, by identifier or by reference. */
    get isObjectReference(): boolean {
        return this.reference === "identifier" || this.reference === "object";
    }

    /** Read the relation under a property: a reference's declared one, else the property. */
    relationAt(property: string): string {
        return this.relation ?? property;
    }

    /** Declare the relation a reference has, as its object keys it under `<relation>Id`. */
    relate<const Relation extends string>(
        relation: Relation,
    ): Field<Override<Configuration, { readonly relation: Relation }>> {
        return new Field<Override<Configuration, { readonly relation: Relation }>>({
            ...this.#options,
            ...this.#flags,
            relation,
        });
    }

    /** Name the relation the reference's targets read the objects referring to them by. */
    inverse<const Inverse extends string>(
        inverse: Inverse,
    ): Field<Override<Configuration, { readonly inverse: Inverse }>> {
        return new Field<Override<Configuration, { readonly inverse: Inverse }>>({
            ...this.#options,
            ...this.#flags,
            inverse,
        });
    }

    /** Read the column of the field's value under a property, a reference's its identifier. */
    key(property: string): string {
        // key an identifier reference by its identifier column
        if (this.reference === "identifier") {
            return `${property}Id`;
        }
        // key an object reference by its object's identifier column, a type reference by its type
        else if (this.reference === "object") {
            return Field.columnsOf(property).id;
        } else if (this.reference === "type") {
            return Field.columnsOf(property).type;
        }
        // key a plain value by the property
        else {
            return property;
        }
    }

    /** List the columns identifying the field's value under a property: a type's two, else one. */
    keys(property: string): readonly string[] {
        // identify a type by its package and name
        if (this.reference === "type") {
            const { packageId, type } = Field.columnsOf(property);

            return [packageId, type];
        }

        return [this.key(property)];
    }

    /** Read the default of each required member that has one, by name. */
    static #defaults(members: FieldMembers): Readonly<Record<string, JsonValue>> {
        return Object.fromEntries(
            Object.entries(members).flatMap(([name, { required, initial }]) =>
                required && initial !== undefined ? [[name, JsonValue.of(initial.value)]] : [],
            ),
        );
    }

    /** Describe how a reference, struct or variant is one value over its columns. */
    composite(property: string): Composite | Variant | undefined {
        // store a struct's members each under its own name, keyed by the first one every value has
        const { source } = this;
        if (source.builder === "struct") {
            const [members] = source.arguments;
            const [key] = present(
                Object.entries(members).find(([, member]) => member.required),
                "a required member of a struct",
            );

            return new Composite({
                schema: Field.#object(members),
                parts: Field.#parts(property, members),
                defaults: Field.#defaults(members),
                key,
            });
        }
        // store a variant's kind under its own name, and each kind's members under the kind's
        else if (source.builder === "variant") {
            const [kinds] = source.arguments;

            return new Variant({
                schema: Field.#union(kinds),
                tag: VARIANT_TAG,
                column: Field.#member(property, VARIANT_TAG),
                members: Object.fromEntries(
                    Object.entries(kinds).map(([kind, { members }]) => [
                        kind,
                        new Composite({
                            schema: Field.#object(members),
                            parts: Field.#parts(Field.#member(property, kind), members),
                            defaults: Field.#defaults(members),
                        }),
                    ]),
                ),
            });
        }

        // store a type as its package and name
        if (this.reference === "type") {
            const { packageId, type } = Field.columnsOf(property);

            return new Composite({
                schema: ObjectTypeReference,
                parts: { packageId, type },
                key: "type",
            });
        }
        // store a subject with its relation, and a reference to several types with its package and type
        else if (this.reference === "object" && this.isOpen) {
            return Subject.composite(property);
        } else if (this.reference === "object") {
            const { packages, types } = this.#referred();
            const { scope, ...columns } = Field.columnsOf(property);
            const whole = schema.object({
                packageId: packages,
                type: types,
                scope: schema.string().min(1),
                id: schema.string().min(1),
            });

            return new Composite({
                schema: whole,
                ...(this.isLocal
                    ? {
                          parts: columns,
                          shared: { scope: "scope" },
                      }
                    : { parts: { ...columns, scope } }),
                key: "id",
            });
        }

        // store a reference to one type by its scope and identifier, its package and type fixed
        const target = this.#reference;
        if (this.reference !== "identifier" || target === undefined) {
            return undefined;
        }

        // take the target's identifier, or its key, which a call resolves to the identifier
        const address = schema.lazy(() =>
            target.kind === "object"
                ? target.target().address.schema
                : schema.identifier(target.target.name),
        );

        return new Composite({
            schema: ObjectReference.extend({ id: address }),
            ...(this.isLocal
                ? {
                      parts: { id: `${property}Id` },
                      shared: { scope: "scope" },
                  }
                : {
                      parts: { scope: `${property}Scope`, id: `${property}Id` },
                      completed: ["scope"],
                  }),
            constants: {
                packageId: () => ReferenceTarget.policy(target).definition.packageId,
                type: () => ReferenceTarget.policy(target).name,
            },
            key: "id",
        });
    }

    /** List the fields an object has for this one under a property. */
    expand(property: string): Readonly<Record<string, Field>> {
        // refuse a modifier of inputs
        if (this.isNullable) {
            throw new TypeError(`field '${property}' is invalid: only an input is nullable`);
        }

        // store a struct's or variant's members each in their own columns
        if (this.source.builder === "struct" || this.source.builder === "variant") {
            return Object.fromEntries(
                Object.entries(this.leaves(property)).flatMap(([path, leaf]) =>
                    Object.entries(leaf.expand(path)),
                ),
            );
        }

        // store an identifier under `<property>Id`, beside its target's scope
        if (this.reference === "identifier") {
            return {
                ...(this.isLocal
                    ? {}
                    : { [`${property}Scope`]: this.#column(schema.string().min(1)) }),
                [`${property}Id`]: this.relate(property),
            };
        }
        // store a type reference as its package and type
        else if (this.reference === "type") {
            const { packageId, type } = Field.columnsOf(property);

            return {
                [packageId]: this.#column(ObjectTypeReference.shape.packageId),
                [type]: this.#column(ObjectTypeReference.shape.type),
            };
        }
        // store an object reference as its package, type, scope and identifier
        else if (this.reference === "object") {
            const { packages, types } = this.#referred();
            const columns = Field.columnsOf(property);

            return {
                [columns.packageId]: this.#column(packages),
                [columns.type]: this.#column(types),
                ...(this.isLocal ? {} : { [columns.scope]: this.#column(schema.string().min(1)) }),
                [columns.id]: this.relate(property),
                ...(this.isOpen
                    ? {
                          [Field.relationColumnOf(property)]: this.#column(
                              schema.string().min(1),
                              false,
                          ),
                      }
                    : {}),
            };
        }

        return { [property]: this };
    }

    /** The schema of the field's values: a struct, variant or reference whole, else a column. */
    get json(): schema.Schema<JsonValue> {
        return (
            this.composite("value")?.schema ??
            this.column("value", "value", "durable").definition.json
        );
    }

    /** Read the schema of written values: a composite's input, else its column's. */
    get input(): schema.Schema<JsonValue> {
        return (
            this.composite("value")?.input ??
            this.column("value", "value", "durable").definition.json
        );
    }

    /** List the fields a value is made of under a property: a struct's or variant's by path. */
    leaves(property: string): Readonly<Record<string, Field>> {
        // read the default of a struct or variant by member
        const { source } = this;
        const isStructured = source.builder === "struct" || source.builder === "variant";
        const initial =
            isStructured && this.initial !== undefined
                ? schema.record(schema.string(), schema.json()).parse(this.initial.value)
                : undefined;

        // take each member of a struct, as optional as the struct, at the struct's default
        if (source.builder === "struct") {
            const members = Object.fromEntries(
                Object.entries(source.arguments[0]).flatMap(([name, member]) =>
                    Object.entries(
                        (initial === undefined ? member : member.#defaulted(initial[name])).leaves(
                            Field.#member(property, name),
                        ),
                    ),
                ),
            );

            return this.required ? members : Field.#loose(members);
        }
        // take a variant's kind as a choice, as optional as the variant
        else if (source.builder === "variant") {
            const [kinds] = source.arguments;
            const looks = Object.fromEntries(
                Object.entries(kinds).map(([name, { members: _members, ...look }]) => [name, look]),
            );

            // take each kind's members, which only it has, defaulting those of a default's kind
            const kind = initial?.[VARIANT_TAG];
            const members = Object.entries(kinds).flatMap(([name, { members: each }]) =>
                Object.entries(each).flatMap(([part, member]) =>
                    Object.entries(
                        (initial === undefined
                            ? member
                            : member.#defaulted(name === kind ? initial[part] : undefined)
                        ).leaves(Field.#member(Field.#member(property, name), part)),
                    ),
                ),
            );
            const tag = field.enum(looks);
            const leaves = {
                [Field.#member(property, VARIANT_TAG)]:
                    kind === undefined ? tag : tag.default(schema.string().parse(kind)),
                ...Field.#loose(Object.fromEntries(members)),
            };

            return this.required ? leaves : Field.#loose(leaves);
        }

        return { [property]: this };
    }

    /** Make each of some fields optional, as the members of an optional struct are. */
    static #loose(fields: Readonly<Record<string, Field>>): Readonly<Record<string, Field>> {
        return Object.fromEntries(
            // oxlint-disable-next-line destack/exact-optional -- a field's optional makes its column nullable, unlike a schema's
            Object.entries(fields).map(([path, each]) => [path, each.optional()]),
        );
    }

    /** Join a member to a property, as `formBoxGeo` for `geo` of `formBox`. */
    static #member(property: string, name: string): string {
        return `${property}${name.charAt(0).toUpperCase()}${name.slice(1)}`;
    }

    /** Read the inputs of a struct's or a kind's members. */
    static #inputs(members: FieldMembers): ActionInput[] {
        return Object.entries(members).map(([name, member]) => member.actionInput(name));
    }

    /** Build the schema of a variant's values: each kind's tag, then its members. */
    static #union(kinds: VariantKinds): schema.Schema<JsonObject> {
        const [first, ...rest] = Object.entries(kinds).map(([kind, { members }]) =>
            schema
                .object({ [VARIANT_TAG]: schema.literal(kind) })
                .extend(Field.#object(members).shape),
        );

        return schema.discriminatedUnion(VARIANT_TAG, [present(first, "a kind"), ...rest]);
    }

    /** Build the schema of a variant's patches: each kind's members, under an optional tag. */
    static #patchUnion(kinds: VariantKinds): schema.Schema<JsonObject> {
        const [first, ...rest] = Object.entries(kinds).map(([kind, { members }]) =>
            schema
                .object({ [VARIANT_TAG]: schema.literal(kind).exactOptional() })
                .extend(Field.#patchObject(members).shape),
        );

        return schema.union([present(first, "a kind"), ...rest]);
    }

    /** Build the schema of a struct's patches: members optional, null clearing an optional one. */
    static #patchObject(
        members: FieldMembers,
    ): schema.Object<Record<string, schema.Schema<JsonValue | null | undefined>>> {
        return schema.object(
            Object.fromEntries(
                Object.entries(members).map(([name, member]) => {
                    const value = member.patch ?? member.input;

                    return [name, (member.required ? value : value.nullable()).exactOptional()];
                }),
            ),
        );
    }

    /** Build the schema of a struct's members, an optional member absent from its values. */
    static #object(
        members: FieldMembers,
    ): schema.Object<Record<string, schema.Schema<JsonValue | undefined>>> {
        return schema.object(
            Object.fromEntries(
                Object.entries(members).map(([name, member]) => [
                    name,
                    member.required ? member.json : member.json.exactOptional(),
                ]),
            ),
        );
    }

    /** Read where a struct's members are stored under a property: a column or a value within. */
    static #parts(
        property: string,
        members: FieldMembers,
    ): Readonly<Record<string, string | Composite | Variant>> {
        return Object.fromEntries(
            Object.entries(members).map(([name, member]) => {
                const path = Field.#member(property, name);

                return [name, member.composite(path) ?? path];
            }),
        );
    }

    /** Name the column holding the relation of a subject set a field names. */
    static relationColumnOf(property: string): string {
        return `${property}Relation`;
    }

    /** Read the object types a reference to several types names, any type for none. */
    static #objectTypes(
        declared: readonly (ObjectType | Policy)[],
    ): readonly ObjectTypeReference[] | "any" {
        // refuse a type known only by its policy, whose objects an input cannot read
        const types = declared.map((each) => {
            if (each instanceof Policy) {
                throw new TypeError(
                    `object input of '${each.name}' is invalid: missing object type`,
                );
            }

            return each.typeReference;
        });

        return types.length === 0 ? "any" : types;
    }

    /** List the columns of an object reference under a property. */
    static columnsOf(property: string): {
        readonly packageId: string;
        readonly type: string;
        readonly scope: string;
        readonly id: string;
    } {
        return {
            packageId: `${property}PackageId`,
            type: `${property}Type`,
            scope: `${property}Scope`,
            id: `${property}Id`,
        };
    }

    /** List a reference's constraints under a property: its index, and an object's pairs. */
    constraints(property: string): Readonly<Record<string, ObjectConstraint>> {
        // constrain a struct's or variant's members by their own constraints
        if (this.source.builder === "struct" || this.source.builder === "variant") {
            return Object.fromEntries(
                Object.entries(this.leaves(property)).flatMap(([path, leaf]) =>
                    Object.entries(leaf.constraints(path)),
                ),
            );
        }

        // index a type reference's columns
        if (this.reference === "type") {
            const { packageId, type } = Field.columnsOf(property);

            return { [property]: { kind: "index", on: [packageId, type] } };
        }
        // constrain no value without a reference
        else if (this.reference === "none") {
            return {};
        }

        // index a reference by its identifier
        const id = this.key(property);
        const index: Readonly<Record<string, ObjectConstraint>> = {
            [id]: { kind: "index", on: [id] },
        };

        // allow only the declared types' package and type pairs, or no reference when optional
        const pairs: Condition[] = this.#pairs().map(([pairPackage, pairType]) => ({
            [property]: { packageId: pairPackage, type: pairType },
        }));
        const absent: Condition = {
            [property]: {
                packageId: { isNull: true },
                type: { isNull: true },
                ...(this.isLocal ? {} : { scope: { isNull: true } }),
                id: { isNull: true },
            },
        };
        const pair: ObjectConstraint = {
            kind: "check",
            condition: { OR: this.required ? pairs : [...pairs, absent] },
        };

        return pairs.length > 1 ? { ...index, [`${property}Pair`]: pair } : index;
    }

    /** List the package and type pairs an object reference allows, none for any type. */
    #pairs(): readonly (readonly [string, string])[] {
        const { source } = this;
        const kinds =
            source.builder === "subject"
                ? source.arguments.map((kind) => Field.principal(kind))
                : this.types !== undefined
                  ? this.types.map((kind) => (kind instanceof Policy ? kind : kind.policy))
                  : [];

        return kinds.map((kind) => [kind.definition.packageId, kind.name]);
    }

    /** Read the packages and types an object reference allows, any for none. */
    #referred(): {
        readonly packages: schema.Schema<string>;
        readonly types: schema.Schema<string>;
    } {
        // allow any package and type without declared types
        const pairs = this.#pairs();
        const [first, ...others] = pairs;
        if (first === undefined) {
            return { packages: PackageId, types: schema.string().min(1) };
        }

        // allow the declared packages and types
        const packages = [...new Set([first[0], ...others.map(([pairPackage]) => pairPackage)])];
        const types = [...new Set([first[1], ...others.map(([, pairType]) => pairType)])];

        return { packages: schema.enum(packages), types: schema.enum(types) };
    }

    /** Derive a column of an object reference beside its identifier, with its flags. */
    #column(validator: schema.Schema<string>, isRequired: boolean = this.required): Field {
        return new Field({
            source: { builder: "string", arguments: [validator] },
            build: (name) => Field.validated(name, validator),
            isPersonal: this.isPersonal,
            ...(this.access === undefined ? {} : { access: this.access }),
            ...this.#flags,
            required: isRequired,
            reference: "none",
        });
    }

    /** Read what the field has beside its flags. */
    get #options(): FieldOptions<Configuration> {
        return {
            source: this.source,
            build: this.#build,
            ...(this.relation === undefined ? {} : { relation: this.relation }),
            ...(this.inverseRelation === undefined ? {} : { inverse: this.inverseRelation }),
            ...(this.initial === undefined ? {} : { initial: this.initial }),
            isPersonal: this.isPersonal,
            ...(this.label === undefined ? {} : { label: this.label }),
            ...(this.icon === undefined ? {} : { icon: this.icon }),
            ...(this.description === undefined ? {} : { description: this.description }),
            ...(this.none === undefined ? {} : { none: this.none }),
            ...(this.revisions === undefined ? {} : { revisions: this.revisions }),
            ...(this.referenced === undefined ? {} : { referenced: this.referenced }),
            ...(this.format === undefined ? {} : { format: this.format }),
            isOpen: this.isOpen,
            isLocal: this.isLocal,
            isHidden: this.isHidden,
            isNullable: this.isNullable,
            encryption: this.encryption,
            restore: this.restore,
            ...(this.access === undefined ? {} : { access: this.access }),
        };
    }

    /** Read the field's flags. */
    get #flags(): FieldFlags<Configuration> {
        return {
            required: this.required,
            isDefault: this.isDefault,
            guarded: this.guarded,
            written: this.written,
            isSensitive: this.isSensitive,
            fill: this.fill,
            reference: this.reference,
        };
    }

    /** Derive a field with the given flags, its signature the types of those flags. */
    #with<const Flags extends FieldFlags>(
        flags: Flags,
        change: Pick<
            FieldOptions<Configuration>,
            "initial" | "access" | "encryption" | "restore"
        > = {},
    ): Field<FlagConfiguration<Configuration, Flags>> {
        return new Field<FlagConfiguration<Configuration, Flags>>({
            ...this.#options,
            ...change,
            required: flags.required,
            isDefault: flags.isDefault,
            guarded: flags.guarded,
            written: flags.written,
            isSensitive: flags.isSensitive,
            fill: flags.fill,
            reference: flags.reference,
        });
    }

    /** Refuse a member without a column of its own, as a text or a rollup. */
    static requireStorable(members: FieldMembers): void {
        for (const [name, member] of Object.entries(members)) {
            // refuse a member outside camelCase, or without a column
            Field.requireIdentifier("member", name);
            if (member.type === "text" || member.type === "rollup") {
                throw new TypeError(`member '${name}' is invalid: a ${member.type} has no column`);
            }

            // refuse a member whose stored value differs from its JSON form, as bytes do
            const isComposite = member.composite(name) !== undefined;
            const kind = isComposite
                ? undefined
                : member.column(name, name, "durable").definition.kind;
            if (kind === "binary" || kind === "bigint") {
                throw new TypeError(
                    `member '${name}' is invalid: a ${member.type} is stored apart from its JSON form`,
                );
            }
        }
    }

    /** Refuse a kind's or member's key outside camelCase, since its columns' names join it. */
    static requireIdentifier(noun: "kind" | "member", key: string): void {
        if (!IDENTIFIER.test(key)) {
            throw new TypeError(`${noun} '${key}' is invalid: must be a camelCase identifier`);
        }
    }

    /** Refuse to build one column for a struct or variant, whose members have their own. */
    static refuseColumn(): never {
        throw new TypeError("a struct or variant stores its members in their own columns");
    }

    /** Build a required, written field of one type from a nullable column. */
    static required<Value extends ColumnValue>(
        source: FieldSource,
        build: BuildColumn<Value>,
    ): FieldOf<{ value: Value }> {
        return new Field<FieldConfigurationOf<{ value: Value }>>({ source, build, ...WRITTEN });
    }

    /** Define an integer field taking some numbers, each with how it looks. */
    static chosen(choices: Readonly<Record<string, ChoiceDefinition>>): FieldOf<{ value: number }> {
        // refuse a key that is no whole number
        const values = Object.keys(choices).map(Number);
        if (values.length === 0 || values.some((value) => !Number.isInteger(value))) {
            throw new TypeError("an integer field's choices are keyed by whole numbers");
        }

        // store only the numbers chosen from, as JSON Schema's enum writes them
        const chosen = schema.literal(values);

        return new Field<FieldConfigurationOf<{ value: number }>>({
            source: { builder: "integer", arguments: [choices] },
            build: (name) => integer(name).validate(chosen),
            ...WRITTEN,
        });
    }

    /** Read the numbers a number field takes, and how people read them. */
    static numbers(
        source: Extract<FieldSource, { readonly builder: "integer" | "number" }>,
        format: NumberFormat | undefined,
    ): NumberInput {
        const [validator] = source.arguments;
        const plain = source.builder === "integer" ? schema.number().int() : schema.number();

        return NumberInput.of(validator instanceof schema.Schema ? validator : plain, format);
    }

    /** Key an identifier column to its type's table, unkeyed in memory and in the event log. */
    static keyed<Definition extends ColumnDefinition>(
        column: ColumnBuilder<Definition>,
        target: () => ObjectType,
        storage: ObjectStorage,
        options: ReferenceOptions,
    ): ColumnBuilder<Definition> {
        // leave references in memory, in the event log and to replicas that come and go without a foreign key
        if (storage === "ephemeral" || storage === "events" || options.delete === "keep") {
            return column;
        }

        return column.references(() => idColumn(target().table), {
            onDelete:
                options.delete === "cascade"
                    ? "cascade"
                    : options.delete === "null"
                      ? "set null"
                      : "no action",
        });
    }

    /** Read a subject's principal kind: the kind, or the kind an object type represents. */
    static principal(kind: Policy | ObjectType): Policy {
        // take a kind as named
        if (kind instanceof Policy) {
            return kind;
        }
        // refuse an object type representing no principal kind
        else if (kind.represents === undefined) {
            throw new TypeError(`object '${kind.name}' has no principal kind to represent`);
        }

        return kind.policy;
    }

    /** Define the nullable text column a string schema validates, typed by the schema's output. */
    static validated<Validator extends schema.Schema<string>>(
        name: string,
        validator: Validator,
    ): ColumnBuilder<ColumnDefinition<schema.Output<Validator>, string>> {
        return text(name).validate(validator);
    }

    /** Read the value a condition's entry keeps the field at: the one set, or a choice's first. */
    fixed(entry: JsonValue): JsonValue | undefined {
        // read the entry's operators, and the values it chooses among
        const isObject = typeof entry === "object" && entry !== null && !Array.isArray(entry);
        const operators = isObject ? JsonValue.object(entry) : {};
        const choices = schema.array(schema.json()).min(1).safeParse(operators["in"]);

        // a whole reference, else none
        if (this.reference !== "none" && isObject) {
            return ObjectReference.safeParse(entry).success ? entry : undefined;
        }
        // a value set by equality
        else if (operators["eq"] !== undefined) {
            return operators["eq"];
        }
        // a literal
        else if (!isObject && !Array.isArray(entry)) {
            return entry;
        }
        // a choice, by its first value
        else if (choices.success) {
            return choices.data[0];
        }
        // a range or a presence, which keeps no one value
        else {
            return undefined;
        }
    }
}

/** The options of a reference field. */
interface ReferenceOptions {
    /** What deleting the referenced object does to this one, or nothing for a replicated target. */
    readonly delete?: "restrict" | "cascade" | "null" | "keep";
    /** The field the target shares with the row, such as a milestone's project, absent for none. */
    readonly within?: string;
    /** Whether changes of this object belong to the history of the referenced one. */
    readonly history?: boolean;
}

/** The identifier of an object type's objects. */
export type IdentifierOf<Target extends ObjectType> = Identifier<IdentityOf<Target>>;

/** The value identifying an object of a type: its natural key or generated identifier. */
export type ReferenceOf<Target extends ObjectType> = Table extends Target["table"]
    ? IdentifierOf<Target>
    : Select<Target["table"]> extends { readonly id: infer Id extends string }
      ? Id
      : IdentifierOf<Target>;

/** The value a reference stores: a principal's identifier, else an object's identifier or key. */
type ReferenceValue<Target> =
    Target extends Policy<string, infer Kind>
        ? Identifier<Kind>
        : Target extends ObjectType
          ? ReferenceOf<Target>
          : never;

/** What a reference points at: one type now or later, else several types or none for any type. */
type ReferenceTargets =
    | ObjectType
    | Policy
    | (() => ObjectType | Policy)
    | readonly (ObjectType | Policy)[];

/** What references point at. */
const ReferenceTargets = {
    /** Report whether a reference lists several types, or none for any type. */
    isList(targets: ReferenceTargets): targets is readonly (ObjectType | Policy)[] {
        return Array.isArray(targets);
    },
};

/** The value a reference stores: its one type's identifier, else text. */
type ReferenceValueOf<Targets> = Targets extends ObjectType | Policy
    ? ReferenceValue<Targets>
    : Targets extends () => infer Target
      ? ReferenceValue<Target>
      : string;

/** How a reference stores its target: one type by identifier, several or any types whole. */
type ReferenceKindOf<Targets> = Targets extends readonly unknown[] | undefined
    ? "object"
    : "identifier";

/** Reference an object of one type, a global principal, or an object of several or any types. */
function reference<const Targets extends ReferenceTargets | undefined = undefined>(
    targets?: Targets,
    options?: ReferenceOptions,
): FieldOf<{ value: ReferenceValueOf<Targets>; reference: ReferenceKindOf<Targets> }> {
    // refuse a principal kind living in scopes, which a subject field stores
    if (targets instanceof Policy && targets.definition.isGlobal !== true) {
        throw new TypeError(
            `principal kind '${targets.name}' belongs to scopes: use field.subject(principal.'${targets.name}')`,
        );
    }

    // store several or any types whole, refusing the options only a foreign key keeps
    const isWhole = targets === undefined || ReferenceTargets.isList(targets);
    if (isWhole && options !== undefined) {
        throw new TypeError("a reference to several or any types takes no options");
    }

    return new Field<
        FieldConfigurationOf<{
            value: ReferenceValueOf<Targets>;
            reference: ReferenceKindOf<Targets>;
        }>
    >({
        source: {
            builder: "reference",
            arguments:
                targets === undefined ? [] : options === undefined ? [targets] : [targets, options],
        },
        build: (name, _owner, storage) => {
            // store several or any types as text
            if (targets === undefined || ReferenceTargets.isList(targets)) {
                return text(name).validate(schema.string().min(1));
            }

            // store a principal's global identifier, else key the object's identifier to its table
            const given: ObjectType | Policy | (() => ObjectType | Policy) = targets;
            if (given instanceof Policy) {
                return text(name).validate(schema.identifier(given.name));
            }
            const resolve = ReferenceTarget.object(given);

            // store the target's identifier, to which its store resolves a key
            return Field.keyed(
                Field.validated(
                    name,
                    schema.lazy(() => resolve().idSchema),
                ),
                resolve,
                storage,
                options ?? {},
            );
        },
        ...WRITTEN,
        // oxlint-disable-next-line typescript/consistent-type-assertions, typescript/no-unsafe-type-assertion -- the targets decide the kind as ReferenceKindOf does
        reference: (isWhole ? "object" : "identifier") as ReferenceKindOf<Targets>,
    });
}

/** A reference target: a global principal kind, an object type now or later, or any scope. */
type ReferenceTarget =
    | { readonly kind: "principal"; readonly target: Policy }
    | { readonly kind: "object"; readonly target: () => ObjectType };

/** Read what a reference's arguments refer to. */
const ReferenceTarget = {
    /** Read what a field's builder call refers to, absent for a field of another builder. */
    of(source: FieldSource): ReferenceTarget | undefined {
        const [target] = source.builder === "reference" ? source.arguments : [];
        if (target === undefined || ReferenceTargets.isList(target)) {
            return undefined;
        }

        return target instanceof Policy
            ? { kind: "principal", target }
            : { kind: "object", target: ReferenceTarget.object(target) };
    },

    /** Read the policy a reference points at, resolving a later target. */
    policy(target: ReferenceTarget): Policy {
        return target.kind === "object" ? target.target().policy : target.target;
    },

    /** Resolve an object type now or later, refusing a principal kind resolved later. */
    object(target: ObjectType | (() => ObjectType | Policy)): () => ObjectType {
        // resolve a later target on each call
        if (typeof target !== "function") {
            return () => target;
        }

        return () => {
            const resolved = target();
            if (resolved instanceof Policy) {
                throw new TypeError(
                    `a reference to principal kind '${resolved.name}' must take the kind, not its policy`,
                );
            }

            return resolved;
        };
    },
};

/** Read the identifier column of an object type's table, which its references point at. */
export function idColumn(table: Table): Column {
    return table[TABLE].column("id");
}

/** Declare text a string schema validates, typed by the schema's output, any string without one. */
function string<Validator extends schema.Schema<string> = schema.Schema<string>>(
    validator?: Validator,
): FieldOf<{ value: schema.Output<Validator> }> {
    const validated = validator ?? schema.string();

    return new Field<FieldConfigurationOf<{ value: schema.Output<Validator> }>>({
        source: { builder: "string", arguments: [validated] },
        build: (name) => Field.validated(name, validated),
        ...WRITTEN,
    });
}

/** A field following a state machine, with the machine it follows. */
export class StateField<Machine extends StateMachine = StateMachine> extends Field<
    FieldConfigurationOf<{
        value: StateOf<Machine>;
        default: true;
        written: true;
        machine: Machine;
    }>
> {
    /** Declare the field, listing every state the machine has, the initial one first. */
    constructor(machine: Machine) {
        // list the states, refusing to describe one no transition reaches
        const names = StateMachine.states(machine);
        const unknown = Object.keys(machine.states ?? {}).find((name) => !names.includes(name));
        if (machine.moves === "any" && machine.states === undefined) {
            throw new TypeError("state machine is invalid: moving freely, it describes its states");
        }
        if (unknown !== undefined) {
            throw new TypeError(`state '${unknown}' is invalid: no transition reaches it`);
        }

        // refuse to start in a state the machine never reaches
        const unstarted = Object.keys(machine.starts ?? {}).find((name) => !names.includes(name));
        if (unstarted !== undefined) {
            throw new TypeError(`start state '${unstarted}' is invalid: no transition reaches it`);
        }

        // refuse to end in a state the machine never reaches
        const unreached = machine.final.find((name) => !names.includes(name));
        if (unreached !== undefined) {
            throw new TypeError(`final state '${unreached}' is invalid: no transition reaches it`);
        }

        // refuse to complete in a state that ends nothing
        const state = machine.completed;
        if (state !== undefined && !machine.final.includes(state)) {
            throw new TypeError(`completed state '${state}' is invalid: not a final state`);
        }

        // start in the initial state, or one a transition reaches from it, and move through the transitions
        super({
            source: { builder: "state", arguments: [machine] },
            initial: { value: machine.initial },
            build: (name) => textEnum(name, names),
            ...WRITTEN,
            isDefault: true,
            written: true,
        });
    }
}

/** The configuration of a text stored in chunks and changed by edits. */
type TextConfiguration = FieldConfigurationOf<{
    type: "text";
    value: readonly TextSpan[];
    default: true;
    written: "create";
}>;

/** A text stored in chunks and changed by edits, guarded or not. */
export type TextField =
    | Field<TextConfiguration>
    | Field<Override<TextConfiguration, { readonly guarded: true }>>;

/** The configuration of a field computed on each read from related objects. */
type RollupConfiguration<
    Required extends boolean,
    Value extends ColumnValue,
> = FieldConfigurationOf<{
    type: "rollup";
    value: Value;
    required: Required;
    default: true;
    written: false;
}>;

/** A field computed on each read from related objects, stored nowhere. */
export type RollupField<
    Required extends boolean = boolean,
    Value extends ColumnValue = number | string | boolean,
> = Field<RollupConfiguration<Required, Value>>;

/** The value of a rollup measure. */
type RollupValue<Measure extends Rollup> = Measure extends "min" | "max" | RollupEnd
    ? number | string | boolean
    : number;

/** What a rollup measures of its related objects. */
export type RollupOptions = {
    /** The measured field, absent for a count. */
    readonly column?: string;
    /** The field that orders the objects of a first or last rollup. */
    readonly by?: string;
    /** The values the measured objects' fields have. */
    readonly where?: JsonCondition;
};

/** Declare a rollup field: a count is a number, another measure absent without related objects. */
function rollup<const Measure extends Rollup>(
    measure: Measure,
    via: string,
    ...[options]: RollupOptionsOf<Measure>
): RollupField<(typeof ROLLUP_REQUIRED)[Measure], RollupValue<Measure>> {
    return new Field<RollupConfiguration<(typeof ROLLUP_REQUIRED)[Measure], RollupValue<Measure>>>({
        source: {
            builder: "rollup",
            arguments: options === undefined ? [measure, via] : [measure, via, options],
        },
        build: () => {
            throw new TypeError("a rollup field is computed on each read and has no column");
        },
        ...WRITTEN,
        required: ROLLUP_REQUIRED[measure],
        isDefault: true,
        written: false,
    });
}

/** Declare the fields of objects. */
export const field = {
    /** Text a string schema validates. */
    string,

    /** A whole number within the exactly representable range, or that a schema validates. */
    integer(
        validator?: schema.Schema<number> | Readonly<Record<string, ChoiceDefinition>>,
    ): FieldOf<{ value: number }> {
        // take some numbers, each with how it looks, as an enum takes strings
        if (validator !== undefined && !(validator instanceof schema.Schema)) {
            return Field.chosen(validator);
        }

        // refuse a schema of other numbers
        if (validator !== undefined && toJsonSchema(validator).type !== "integer") {
            throw new TypeError("an integer field takes a schema of whole numbers");
        }

        return Field.required(
            { builder: "integer", arguments: validator === undefined ? [] : [validator] },
            (name) => (validator === undefined ? integer(name) : integer(name).validate(validator)),
        );
    },

    /** A whole number of 64 bits, beyond the exact range of a double. */
    bigint() {
        return Field.required({ builder: "bigint", arguments: [] }, bigint);
    },

    /** A double-precision number, or one a schema validates. */
    number(validator?: schema.Schema<number>): FieldOf<{ value: number }> {
        return Field.required(
            { builder: "number", arguments: validator === undefined ? [] : [validator] },
            (name) => (validator === undefined ? real(name) : real(name).validate(validator)),
        );
    },

    /** A measure of related objects: their count, or a sum, average, least or greatest value. */
    rollup,

    /** Bytes. */
    binary() {
        return Field.required({ builder: "binary", arguments: [] }, binary);
    },

    /** The digest of a blob in the partition's blob store, kept alive by the row. */
    blob(options: BlobDescription = {}) {
        return Field.required({ builder: "blob", arguments: [options] }, (name) =>
            blob(name, options),
        );
    },

    /** The digests of blobs in the partition's blob store, kept alive by the row. */
    blobs(options: Extract<BlobDescription, { onDelete?: "restrict" }> = {}) {
        return Field.required({ builder: "blobs", arguments: [options] }, (name) =>
            blobs(name, options),
        );
    },

    /** The digests of blobs in the partition's blob store by key, kept alive by the row. */
    blobMap(options: Extract<BlobDescription, { onDelete?: "restrict" }> = {}) {
        return Field.required({ builder: "blobMap", arguments: [options] }, (name) =>
            blobMap(name, options),
        );
    },

    /** A position in the space's log, whose rows its history keeps while the row has it. */
    position() {
        return Field.required({ builder: "position", arguments: [] }, (name) =>
            LogPosition.column(name),
        );
    },

    /** True or false, each value with how it looks when given. */
    boolean(choices?: { readonly false: ChoiceDefinition; readonly true: ChoiceDefinition }) {
        return Field.required(
            { builder: "boolean", arguments: choices === undefined ? [] : [choices] },
            boolean,
        );
    },

    /** An instant in UTC epoch milliseconds. */
    time() {
        return Field.required({ builder: "time", arguments: [] }, integer);
    },

    /** A length of time, as a whole number of a unit, such as a span's microseconds. */
    duration(unit: TimeUnit) {
        return Field.required({ builder: "duration", arguments: [unit] }, integer);
    },

    /** A calendar date without a time zone, written YYYY-MM-DD so text order is date order. */
    date(): FieldOf<{ value: PlainDate }> {
        return Field.required({ builder: "date", arguments: [] }, (name) =>
            Field.validated(name, PlainDate),
        );
    },

    /** One of a fixed set of strings: a list, or each value with how it looks. */
    enum<
        const Values extends
            | readonly [string, ...string[]]
            | Readonly<Record<string, ChoiceDefinition>>,
    >(
        values: Values,
        choices?: Readonly<Record<string, ChoiceDefinition>>,
    ): EnumField<EnumValueOf<Values>> {
        // read the values in order, of a map by its keys, none yet for a select people fill
        const isList = Array.isArray(values);
        const names = isList ? values.map(String) : Object.keys(values);
        const given = isList ? choices : values;
        const looks =
            given === undefined
                ? undefined
                : schema.record(schema.string(), ChoiceDefinition).parse(given);

        return new Field<FieldConfigurationOf<{ value: EnumValueOf<Values> }>>({
            source: { builder: "enum", arguments: looks === undefined ? [names] : [names, looks] },
            build: (name) => {
                // refuse a column that takes no value
                const [first, ...rest] = names;
                if (first === undefined) {
                    throw new TypeError(`enum column '${name}' needs a value`);
                }

                return textEnum(name, [first, ...rest]);
            },
            ...WRITTEN,
        });
    },

    /** A state machine changed by its transition methods. */
    state<const Machine extends StateMachine>(machine: Machine): StateField<Machine> {
        return new StateField(machine);
    },

    /** A structured value validated by a schema, which an update merge patches. */
    json<Value extends JsonValue>(
        validator: schema.Schema<Value>,
        options?: JsonOptions,
    ): FieldOf<{ value: Value; patched: true }> {
        // build the column, keeping alive the blobs at a path in it
        const source: FieldSource = {
            builder: "json",
            arguments: options === undefined ? [validator] : [validator, options],
        };
        const build: BuildColumn<Value> = (name) =>
            options === undefined
                ? json(name, validator)
                : json(name, validator, { blobs: options.blobs });

        return new Field<FieldConfigurationOf<{ value: Value; patched: true }>>({
            source,
            build,
            ...WRITTEN,
        });
    },

    /** A message the declaring package's catalogs translate, or text a person wrote. */
    message() {
        return Field.required({ builder: "message", arguments: [] }, (name) =>
            json(name, Message.or(schema.string().min(1))),
        );
    },

    /** A file of given media types and sizes, its bytes kept alive by the row. */
    file(limits: ObjectFileLimits = {}): FieldOf<{ value: ObjectFile }> {
        return new Field<FieldConfigurationOf<{ value: ObjectFile }>>({
            source: { builder: "file", arguments: [limits] },
            build: (name) => json(name, ObjectFile, { blobs: PARTS }),
            ...WRITTEN,
        });
    },

    /** A principal of given kinds, or kinds object types represent, stored as its reference. */
    subject(
        ...kinds: readonly (Policy | ObjectType)[]
    ): FieldOf<{ value: string; reference: "object" }> {
        // refuse an object type representing no principal kind
        kinds.forEach((kind) => Field.principal(kind));

        return new Field<FieldConfigurationOf<{ value: string; reference: "object" }>>({
            source: { builder: "subject", arguments: kinds },
            build: (name) => text(name).validate(schema.string().min(1)),
            ...WRITTEN,
            reference: "object",
        });
    },

    /** An object type, stored as its package and name. */
    type(): FieldOf<{ value: string; reference: "type" }> {
        return new Field<FieldConfigurationOf<{ value: string; reference: "type" }>>({
            source: { builder: "type", arguments: [] },
            build: (name) => text(name).validate(schema.string().min(1)),
            ...WRITTEN,
            reference: "type",
        });
    },

    /** An object in the same space, a global principal, or objects anywhere. */
    reference,

    /** A fractional index ordering objects among their siblings. */
    fractionalIndex() {
        return Field.required({ builder: "fractionalIndex", arguments: [] }, (name) =>
            text(name).validate(FractionalIndex),
        );
    },

    /** A text stored in chunks and changed by edits, allowing some marks and nodes. */
    text(types: readonly (TextMarkType | TextNodeType)[] = []): Field<TextConfiguration> {
        return new Field<TextConfiguration>({
            source: { builder: "text", arguments: types.length === 0 ? [] : [types] },
            initial: { value: [] },
            build: () => {
                throw new TypeError(
                    "a text field stores its characters in chunks and has no column",
                );
            },
            ...WRITTEN,
            isDefault: true,
            written: "create",
        });
    },

    /** A value of several members, each stored in a column, which an update merge patches. */
    struct<const Members extends FieldMembers>(
        members: Members,
    ): Field<StructConfiguration<Members>> {
        // refuse a struct whose absence no required member keys
        if (!Object.values(members).some((member) => member.required)) {
            throw new TypeError("a struct needs a required member");
        }
        Field.requireStorable(members);

        return new Field<StructConfiguration<Members>>({
            source: { builder: "struct", arguments: [members] },
            build: () => Field.refuseColumn(),
            ...WRITTEN,
        });
    },

    /** A value of one of several kinds, each member in a column, which an update merge patches. */
    variant<const Kinds extends VariantKinds>(kinds: Kinds): Field<VariantConfiguration<Kinds>> {
        // refuse a variant without kinds, a kind outside camelCase, and a member in the kind's place
        if (Object.keys(kinds).length === 0) {
            throw new TypeError("a variant needs a kind");
        }
        for (const [kind, { members }] of Object.entries(kinds)) {
            Field.requireIdentifier("kind", kind);
            if (Object.hasOwn(members, VARIANT_TAG)) {
                throw new TypeError(
                    `member '${VARIANT_TAG}' is invalid: a variant stores its kind there`,
                );
            }
            Field.requireStorable(members);
        }

        return new Field<VariantConfiguration<Kinds>>({
            source: { builder: "variant", arguments: [kinds] },
            build: () => Field.refuseColumn(),
            ...WRITTEN,
        });
    },
};

/** The field of a time that every record has, such as `createdAt`. */
export const RECORD_TIME = field.time();
