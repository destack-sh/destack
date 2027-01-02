import type { FamilyFailure } from "@destack/error";
import type { SharePermission } from "@destack/access";
import type { RelationGraph } from "../query/query.ts";
import { RelationName } from "../query/name.ts";
import {
    type FieldRevision,
    REVISION_MESSAGES,
    RevisionShare,
    type RevisionLine,
} from "../history/line.ts";
import type { Revision } from "../history/revision.ts";
import type { IconName } from "@destack/icon";
import {
    argument,
    type Localization,
    type Message,
    plural,
    SOURCE_LOCALIZATION,
    t,
} from "@destack/locale";
import { ObjectAppearance } from "../presentation/appearance.ts";
import { ValueType } from "../presentation/value.ts";
import { ObjectChartForm } from "../display/chart.ts";
import { ObjectDisplay } from "../display/display.ts";
import { ObjectLifecycle, type ObjectPhase, PHASE_REASONS } from "./lifecycle.ts";
import { Preset, type PresetDefinition } from "./preset.ts";
import {
    type ObjectCompleted,
    Initial,
    ObjectGroup,
    type ObjectGroupListing,
    type ObjectRow,
    type Period,
    Layout,
} from "../presentation/layout.ts";
import { AuditTarget } from "../audit/execution.ts";
import { ObjectError, type ObjectReason, refuseInput } from "../error/error.ts";
import { Issues } from "../error/detail.ts";
import { CallError } from "../error/call.ts";
import {
    isPrincipal,
    Manager,
    Policy,
    none,
    type AccessExpression,
    type Elevation,
    type RelationInput,
    type PolicySubject,
    universe,
    type Permission,
    type TableMapping,
} from "@destack/access";
import {
    Scope,
    ObjectReference,
    ObjectTypeReference,
    Subject,
    Call,
    type Mutation,
    RequestId,
} from "@destack/sync";
import {
    type Moment,
    Expression,
    Condition,
    type InsertRecord,
    type JsonCondition,
    type JsonOf,
    eq,
    inArray,
    DatabaseError,
    Key,
    Namespace,
    Predicate,
    type Row,
    type RowImage,
    type Select,
    type TableRestore,
    sql,
    type SQL,
    TABLE,
    Composite,
    type Scalar,
    Table,
    type TreeColumns,
    type RecordImage,
    type Search,
    type SelectRecord,
    type TableCondition,
    type TableStorage,
    JsonKey,
    now,
} from "@destack/db";
import type { Cursor, RowChange, Snapshot } from "@destack/db/database";
import {
    type DigestCrypto,
    Duration,
    Identifier,
    type JsonObject,
    type TimeScale,
    type MergePatch,
    JsonValue,
    canonicalize,
    mapValues,
    nth,
    present,
    Edition,
    schema,
    toJsonSchema,
    toJsonSchemas,
    type Uuid,
    type UuidEnvironment,
    zip,
    Version,
} from "@destack/schema";

import type { AuditAction } from "../audit/action.ts";
import { Action, type MainActionsOptions } from "../declare/action.ts";
import { type ActionKeysDefinition, METHOD_KEYBINDINGS } from "../declare/keybinding.ts";
import { ActionCall } from "../declare/call.ts";
import { ActionInput, type ActionWithin } from "../declare/input.ts";
import { current } from "../declare/variable.ts";
import { Comparison } from "../filter/comparison.ts";
import { FilterField } from "../filter/filter.ts";
import { QuickFilter } from "../filter/quick.ts";
import { ActionContext, Template } from "../declare/template.ts";
import {
    type ActionInputs,
    type ActionTemplate,
    Variable,
    type VariableInput,
} from "../declare/variable.ts";
import { ModuleMetadata, type PackageId, PackageVersion } from "@destack/package";
import { DeclarationReference } from "@destack/package/declare";
import { type Delivery, EventKind, EventTable } from "@destack/event";
import {
    ContributedValue,
    Field,
    type FieldFill,
    type FieldType,
    RECORD_TIME,
    type ReferenceOf,
    type RollupField,
    type TextField,
    StateMachine,
    VALUE_ROLLUPS,
} from "../field/field.ts";
import type { Handler, TypesOf } from "../method/call.ts";
import { CallSite } from "../method/site.ts";
import {
    COLLECTION_ONLY_READS,
    COLLECTION_ONLY_WRITES,
    Method,
    METHOD_KINDS,
    type MethodKind,
    type MethodPhase,
} from "../method/method.ts";
import { MethodBuilder } from "../method/builder.ts";
import {
    KIND_ALIASES,
    EMPTY_MESSAGES,
    KIND_MESSAGES,
    STATE_SUCCESS,
    type MessageKind,
    OUTCOME_KINDS,
    type MethodMessage,
    TITLE_MESSAGES,
} from "../method/message.ts";
import { InputSchema } from "../method/input.ts";
import { ProcedureMetadata } from "../procedure/procedure.ts";
import { EVERY_SCOPE } from "../method/kind.ts";
import {
    callableProcedures,
    objectProcedures,
    objectSchema,
    scopeRoute,
    type CallInput,
    type MethodOutput,
    type MethodName,
    type MethodProcedure,
    type ScopeInput,
    type TargetInput,
    type ObjectProcedures,
    type ScopeRoute,
    type ObjectSchema,
} from "../method/procedure.ts";
import {
    EPHEMERAL_PUBLICATION,
    EXTERNAL_PUBLICATION,
    DURABLE_PUBLICATION,
    type ObjectPublication,
    type ObjectQueryInput,
    type PermissionCheck,
    WriterId,
} from "../replica/replica.ts";
import { record, type ManagedTable } from "../trait/record.ts";
import { series, type SeriesMethodMap } from "../trait/series.ts";
import {
    StackTarget,
    StackObjectReference,
    StackReference,
    StackSubject,
} from "../stack/reference.ts";
import {
    controlled,
    Controlled,
    type ControlledDeclaration,
    type ControlledDefinition,
    type ControlledMethodMap,
} from "../trait/controlled.ts";
import { type Progress, type Standing, Status } from "./status.ts";
import { Declarable } from "../trait/declarable.ts";
import { Undoable } from "../trait/undoable.ts";
import { AttachmentOn, nested, type NestedDefinition } from "../trait/nested.ts";
import { movable, type MoveMethodMap } from "../trait/move.ts";
import { transitions, type TransitionMethodMap } from "../trait/transition.ts";
import {
    trashable,
    type TrashableDefinition,
    type TrashableMethodMap,
} from "../trait/trashable.ts";
import { Merge, mergeable, type MergeableMethodMap } from "../trait/mergeable.ts";
import { expiring, type ExpiryRule } from "../trait/expiring.ts";
import { addressable, type AddressableDefinition } from "../trait/addressable.ts";
import { Timed, timed, type TimedDefinition, type TimedMethodMap } from "../trait/timed.ts";
import type { ObjectNesting } from "../display/nesting.ts";
import type { ChoiceDefinition, ChoiceValue, FieldChoice, Outcome } from "../field/choice.ts";
import { published, type PublishedDefinition } from "../trait/published.ts";
import {
    type ShareFieldsOf,
    type SharePermissionsOf,
    type Sharing,
    shareable,
    Shareable,
    type ShareableDefinition,
} from "../trait/shareable.ts";
import {
    suspendable,
    type SuspendableDefinition,
    type SuspendableMethodMap,
} from "../trait/suspendable.ts";
import {
    verifiable,
    type VerifiableDefinition,
    type VerifiableMethodMap,
} from "../trait/verifiable.ts";
import {
    snoozable,
    type SnoozableDefinition,
    type SnoozableMethodMap,
} from "../trait/snoozable.ts";
import { archivable, type ArchivableMethodMap } from "../trait/archivable.ts";
import { authored } from "../trait/authored.ts";
import { Templated, type TemplatedMethodMap, templated } from "../trait/templated.ts";
import {
    numbered,
    Numbered,
    type NumberedDefinition,
    type NumberedFieldsOf,
    type Numbering,
} from "../trait/numbered.ts";
import { fencing, type FencingMethodMap } from "../trait/fencing.ts";
import { readable, type ReadableMethodMap } from "../trait/readable.ts";
import { bindable, type BindableMethodMap } from "../trait/bindable.ts";
import {
    Provisioned,
    type ProvisionedDefinition,
    type ProvisionedFieldsOf,
    type ProvisionedMethodsOf,
    type ProvisionedPermissionOf,
    type ProvisionedSharingOf,
    type ProvisionedTraitsOf,
} from "../trait/provisioned.ts";
import { attachments } from "../trait/attachment.ts";
import { tracked, type TrackedDefinition, type TrackedMethodMap } from "../trait/tracked.ts";
import { text, type TextMethodMap } from "../trait/text.ts";
import {
    OBJECT_SCHEMAS,
    Presentable,
    type PresentableDefinition,
    type PresentationFieldsOf,
    Presentation,
    presentableTrait,
} from "../trait/presentable.ts";
import {
    Orderable,
    orderable,
    type OrderableDefinition,
    type OrderedFieldsOf,
    type Ordering,
} from "../trait/orderable.ts";
import {
    type SearchFields,
    searchable,
    Searchable,
    type SearchableDefinition,
} from "../trait/searchable.ts";
import { textChunkTable, textNodeTable } from "../text/table.ts";
import {
    customizable,
    Customizable,
    type CustomizableDefinition,
    type CustomizedFieldsOf,
} from "../trait/customizable.ts";
import {
    type TraitPermissionOf,
    TraitPermission,
    type TraitBehavior,
    MEMBERS_CAPABILITY,
    type TraitCapability,
    type Trait,
    type TraitOptionsOf,
} from "../trait/trait.ts";
import { eventTables } from "@destack/event/stack";
import type { ObjectController } from "./controller.ts";
import type { ObjectDescription } from "./description.ts";
import { type CursorRead, ObjectCursor, type CursorOptions } from "./cursor.ts";
import type { ObjectStore } from "../server/store.ts";

import type { DeclarationHandler } from "../server/stack.ts";
import { Casing } from "./name.ts";
import type { BrandedId, PermissionScope } from "@destack/access";
import { ObjectPolicy } from "./access.ts";
import { ObjectGuard } from "./guard.ts";
import { type ConstraintColumn, ObjectTable, type TraitOf, type TraitTable } from "./table.ts";
import { FormerKey } from "./former.ts";
import { ObjectAddress } from "./address.ts";
import type { ObjectConstraint } from "./constraint.ts";

import { TextSpan } from "../sequence/index.ts";

/** The methods callers call, by name, with the schema parts they share. */
interface MethodDescriptions {
    /** The methods, by name. */
    readonly methods: Readonly<Record<string, MethodDescription>>;
    /** The schema parts the methods' payloads share, by name. */
    readonly schemas: Readonly<Record<string, JsonObject>>;
}

/** The values an object type builds once from its declaration, which its implementations share. */
interface ObjectCache<Self extends ObjectType = ObjectType> {
    /** The schemas of the objects' rows and method inputs. */
    schema?: ObjectSchema;
    /** The procedures of the methods, by method. */
    readonly procedure: Map<string, MethodProcedure>;
    /** The callable procedures of the routed methods, as clients and routers take them. */
    procedures?: ObjectProcedures<Self>;
    /** The inputs of the methods as clients call them, by method. */
    readonly input: Map<string, InputSchema>;
    /** The sensitive values of the methods' inputs, by method. */
    readonly redaction: Map<string, schema.Redaction>;
    /** Whether the methods' results and steps have secrets, by method. */
    readonly secret: Map<string, { readonly result: boolean; readonly step: boolean }>;
    /** The audit actions recording the methods, by method. */
    readonly audit: Map<string, AuditAction>;
    /** The table mapping access reads the objects through. */
    mapping?: TableMapping;
    /** The traits the objects take. */
    traits?: readonly TraitInstance[];
    /** The fields the objects have: their traits', their declaration's, and their states' times. */
    fields?: Readonly<Record<string, Field>>;
    /** The read permission each guarded column needs, in column order. */
    guards?: Readonly<Record<string, string>>;
    /** The conditions and finalizers its controlled trait declares. */
    controlled?: ControlledDeclaration;
    /** The schema of one stack declaration, derived from the create input. */
    declaration?: schema.Schema;
    /** The references a declaration gives, by created field. */
    stackTargets?: Readonly<Record<string, StackTarget>>;
    /** The create input fields beyond reference fields that declare what they refer to. */
    inputTargets?: Readonly<Record<string, StackTarget>>;
    /** The fields a declaration sets, which a managed record's manager owns. */
    declaredFields?: ReadonlySet<string>;
    /** The object types of plain reference relations, read by the type's permissions. */
    related?: readonly ObjectType[];
    /** The methods callers call, described with the schema parts they share. */
    methods?: MethodDescriptions;
    /** The description the type is declared from, absent for a type declared in code. */
    description?: ObjectDescription;
    /** The callable procedures of the object's routed methods, shared across stores. */
    callable?: ReturnType<typeof callableProcedures>;
    /** The references held within a field their row shares with their target, by reference. */
    withinFields?: ReadonlyMap<string, ActionWithin>;
    /** The type with the attachments a store last composed onto it, shared across stores. */
    composed?: ObjectType;
}

/** What a change of an object sets: one field, by its name or path, or what a method changes. */
export type ObjectChange = { readonly field: string } | { readonly method: string };

/** How far back each window of finished objects goes, a month as 30 days. */
const COMPLETED_WINDOWS: Readonly<Record<Exclude<ObjectCompleted, "all">, Duration | undefined>> = {
    day: { days: 1 },
    week: { weeks: 1 },
    month: { days: 30 },
    none: undefined,
};

/** The caches of object types. */
const ObjectCache = {
    /** Start a type's cache empty. */
    empty<Self extends ObjectType>(): ObjectCache<Self> {
        return {
            procedure: new Map(),
            input: new Map(),
            redaction: new Map(),
            secret: new Map(),
            audit: new Map(),
        };
    },
};

/** The scope and identifier of an object's row, read from a row of any object table. */
export const ObjectKey = schema.looseObject({ scope: schema.string(), id: schema.string() });

/** The title of the quick filter for unfinished objects without a person. */
const UNFINISHED = t.context("option")`${argument("none")}, unfinished`;

/** The text people search searchable objects by, under the name conditions search with. */
const SEARCH_INPUT = new ActionInput({
    name: "SEARCH",
    label: t.context("label")`text`,
    presence: "optional",
    type: { kind: "text", form: "plain" },
});

/** The times every record has, as people sort by them. */
export const RECORD_TIMES: readonly ActionInput[] = [
    new ActionInput({
        name: "createdAt",
        label: t.context("label")`created`,
        presence: "optional",
        type: { kind: "time", unit: "millisecond", precision: "minute" },
    }),
    new ActionInput({
        name: "updatedAt",
        label: t.context("label")`updated`,
        presence: "optional",
        type: { kind: "time", unit: "millisecond", precision: "minute" },
    }),
];

/** The time a trashable record was deleted, as its trash sorts by it. */
const DELETED_TIME = new ActionInput({
    name: "deletedAt",
    label: t.context("label")`deleted`,
    presence: "optional",
    type: { kind: "time", unit: "millisecond", precision: "minute" },
});

/** A JSON object, as validated call inputs read. */
const JSON_OBJECT = schema.jsonObject();

/** The columns that mark the root of a deleted or template tree. */
const ROOT_COLUMNS = ["isTrashedWithParent", "isTemplateRoot"] as const;

/** The phase marks a history records, with the methods that set and clear each. */
const PHASE_CHANGES: Readonly<
    Record<string, Readonly<Record<"set" | "clear", Extract<RevisionLine["kind"], MethodKind>>>>
> = {
    deletedAt: { set: "delete", clear: "restore" },
    archivedAt: { set: "archive", clear: "unarchive" },
};

/** The most groups a limit counts for: 2,000 of 50 objects are the 100,000 rows of a feed. */
const MAX_LIMIT_GROUPS = 2000;

/** The most fields a card shows when its type names none. */
const CARD_FIELDS = 3;

/** The input field naming a change's request, which a mutation's identifier takes. */
const REQUEST_FIELD = "requestId";

/** The titles of the built-in methods people run on objects from a list. */
const METHOD_TITLES: Readonly<Partial<Record<MethodKind, Message>>> = {
    update: t.context("action")`Edit`,
    copy: t.context("action")`Duplicate`,
    delete: t.context("action")`Delete`,
    archive: t.context("action")`Archive`,
    unarchive: t.context("action")`Unarchive`,
    restore: t.context("action")`Restore`,
    purge: t.context("action")`Delete forever`,
};

/** The methods of objects a declaration manages, and whether it lets go of them first. */
const MANAGED_METHODS: Readonly<Record<string, boolean>> = { attach: true, detach: false };

/** The kinds of values a person sets by one pick. */
const PICKED_KINDS: ReadonlySet<string> = new Set([
    "boolean",
    "choice",
    "date",
    "duration",
    "object",
    "person",
    "time",
]);

/** The kinds of the methods that change a text field. */
const TEXT_KINDS: ReadonlySet<string> = new Set(["edit", "replace", "splice"]);

/** The input fields an action never asks for: the request, and the revision a change expects. */
const FILLED_FIELDS: ReadonlySet<string> = new Set(["requestId", "revision"]);

/** The input field of the object a method acts on. */
const TARGET_FIELD = "id";

/** The field of an attachment that takes the kinds its hosts add. */
const KIND_FIELD = "kind";

/** The field a customizable type keeps the values of its properties in. */
const PROPERTIES_FIELD = "properties";

/** A reference input as one value, whose identifier may be its target's key. */
const REFERENCE_KEY = schema.looseObject({ id: schema.string() });

/** The method kinds whose input writes the object's fields by name. */
const WRITING_KINDS: ReadonlySet<MethodKind> = new Set(["create", "update", "move"]);

/** The fields people set one value of: words, numbers, choices, times, objects, structures. */
const SET_TYPES: ReadonlySet<FieldType> = new Set([
    "string",
    "integer",
    "number",
    "boolean",
    "time",
    "duration",
    "date",
    "enum",
    "state",
    "reference",
    "subject",
    "struct",
    "variant",
]);

/** The verb an action's variable of an object prepares calls by, beside the object's fields. */
const PREPARE = "prepare";

/** The method kinds that remove their target, for good unless its type has a trash. */
const DELETING_KINDS: ReadonlySet<string> = new Set(["delete", "deleteMany"]);

/** The options an object type over another package's table takes none of. */
const FOREIGN_REFUSED = [
    "identity",
    "trashable",
    "archivable",
    "mergeable",
    "templated",
    "numbered",
    "controlled",
    "shareable",
    "suspendable",
    "fencing",
    "tracked",
    "authored",
    "attachments",
    "constraints",
    "predefined",
] as const;

/** The namespace of the identifiers objects derive from their keys. */
const DERIVED_NAMESPACE: Uuid = "9b6e4f12-7a3c-8d51-b2e8-4c0f6a9d3e57";

/** The columns every event has beside its keys: scope, identity, time and data. */
const EVENT_COLUMN_NAMES = ["scope", "id", "time", "data"] as const;

/** A column every event has beside its keys. */
type EventColumn = (typeof EVENT_COLUMN_NAMES)[number];

/** The columns every event has beside its keys, as a set. */
const EVENT_COLUMNS: ReadonlySet<string> = new Set(EVENT_COLUMN_NAMES);

/** The relation to an object's scope of any scope type, read as `through("scope", permission)`. */
export const SCOPE = "scope";

/** The permission on a scope's object that shows the scope. */
export const SCOPE_READ = "read";

/** The permission finding a scope without reading it, such as a guest's of a space. */
export const SCOPE_LIST = "list";

/** The name of every object type's list method. */
export const LIST_METHOD = "list";

/** The permission to replicate the access rows of the scopes above a scope. */
export const REPLICATE = "replicate";

/** The permission to follow replicas on a principal's behalf, decided for the principal. */
export const FOLLOW = "follow";

/** A trait an object type takes, with the options its definition gives it. */
export interface TraitInstance {
    /** The trait. */
    readonly trait: TraitBehavior<unknown>;
    /** The trait's options from the definition. */
    readonly options: unknown;
}

/** A relation an object type declares, with object types as subjects. */
export interface ObjectRelationInput {
    /** The subject types the relation accepts. */
    readonly subjects: readonly (RelationInput["subjects"][number] | ObjectType)[];
    /** The permission granting the relation, the object's when absent, none when null. */
    readonly grantedBy?: string | null;
    /** Whether the relation's relationships show only to holders of the permission granting it. */
    readonly concealed?: true;
    /** Whether each object keeps at least one relationship of the relation, as its owners. */
    readonly isRequired?: true;
    /** Whether other types add themselves as subject types, as they contribute to it. */
    readonly open?: true;
}

/** The scope objects live in: a scope type, a principal's policy, or the universe. */
export type ObjectScope = typeof Scope.universe.id | ObjectType | Policy;
/** The scope objects live in: a scope type, or the universe. */
export const ObjectScope = {
    /** Decide whether objects live in several scopes. */
    isList(scope: ObjectScope | readonly ObjectScope[]): scope is readonly ObjectScope[] {
        return Array.isArray(scope);
    },

    /** List the policies of the scope types objects live in, leaving out the universe. */
    policies(scope: ObjectScope | readonly ObjectScope[]): Policy[] {
        return [scope]
            .flat()
            .flatMap((type) =>
                type === Scope.universe.id ? [] : [type instanceof ObjectType ? type.policy : type],
            );
    },

    /** Decide whether two scope declarations share a scope type, by policy. */
    isBeside(
        scope: ObjectScope | readonly ObjectScope[],
        other: ObjectScope | readonly ObjectScope[],
    ): boolean {
        const keys = (declared: ObjectScope | readonly ObjectScope[]) =>
            ObjectScope.policies(declared).map((policy) =>
                ObjectTypeReference.key(policy.typeReference),
            );
        const others = keys(other);

        return keys(scope).some((key) => others.includes(key));
    },
};

/** The permission names an object type grants. */
export type PermissionOf<Type extends ObjectType> =
    Type extends ObjectType<infer Configuration> ? Configuration["permissions"] : never;

/** The prefix of an object type's identifiers, as other types' signatures refer to it. */
export type IdentityOf<Type> = Type extends { readonly identity: infer Identity extends string }
    ? Identity
    : never;

/** A scope in signatures: "universe", its scope type's identity, or any string for several. */
export type ScopeIdentityOf<Scope> = Scope extends readonly unknown[]
    ? string
    : Scope extends ObjectType
      ? IdentityOf<Scope>
      : Scope extends Policy<string, infer Kind>
        ? Kind
        : Scope;

/** The permissions of an object type: role-granted names, or relation-derived expressions. */
export type ObjectPermissions<Permissions extends string = string> =
    | readonly Permissions[]
    | Readonly<Record<Permissions, AccessExpression>>;
/** The permissions an object type declares. */
export const ObjectPermissions = {
    /** Decide whether permissions are declared as a list of names. */
    isList(permissions: ObjectPermissions): permissions is readonly string[] {
        return Array.isArray(permissions);
    },

    /** Read declared permissions as expressions by name, a listed permission granted by nothing. */
    expressions(permissions: ObjectPermissions): Readonly<Record<string, AccessExpression>> {
        return ObjectPermissions.isList(permissions)
            ? Object.fromEntries(permissions.map((name) => [name, none()]))
            : permissions;
    },
};

/** An open relation of another type that a type's objects, or a set of their members, join. */
export interface ObjectContribution {
    /** The type with the open relation. */
    readonly object: () => ObjectType;
    /** The open relation. */
    readonly relation: string;
    /** The relation or permission whose members join, for a subject set. */
    readonly members?: string;
}

/** The traits an object opts into. */
export interface ObjectTraits<Permissions extends string = string> {
    /** The parent object type, or "self" for a tree. */
    readonly nested?: NestedDefinition<Permissions>;
    /** Deleted objects stay restorable for a window. */
    readonly trashable?: TrashableDefinition<Permissions>;
    /** Holders of the permission archive the objects, read-only until unarchived. */
    readonly archivable?: TraitPermission<Permissions>;
    /** Holders of the permission merge duplicates into one object. */
    readonly mergeable?: TraitPermission<Permissions>;
    /** Holders of the permission save the objects as templates, out of everyday lists. */
    readonly templated?: TraitPermission<Permissions>;
    /** The rules after which their store removes the objects. */
    readonly expiring?: readonly ExpiryRule[];
    /** Where their home publishes the objects up their chain, and the fields the target reads. */
    readonly published?: PublishedDefinition;
    /** The column callers and sources also address the objects by, unique within a scope. */
    readonly key?: string | ObjectKeyDefinition;
    /** The objects the scopes inside each object's scope replicate, matching any condition. */
    readonly propagated?: { readonly where?: Condition };
    /** A controller reconciles the objects. */
    readonly controlled?: ControlledDefinition;
    /** Installations bind to the objects, becoming their consumers. */
    readonly bindable?: true | TraitPermission<Permissions>;
    /** The objects are a kind's resources, which its providers provision. */
    readonly provisioned?: ProvisionedDefinition;
    /** The create input fields a stack fills for each declaration, beside its identity. */
    readonly declarable?: readonly string[];
    /** Holders of the permission share the objects. */
    readonly shareable?: ShareableDefinition<Permissions>;
    /** Holders of the permission suspend and resume an object. */
    readonly suspendable?: SuspendableDefinition<Permissions>;
    /** Holders of the permissions verify the objects until a time, and flag them as outdated. */
    readonly verifiable?: VerifiableDefinition<Permissions>;
    /** Holders of the permission snooze the objects until a time or their next news. */
    readonly snoozable?: SnoozableDefinition<Permissions>;
    /** Holders of the permission fence the objects' scope while it moves, and lift the fence. */
    readonly fencing?: TraitPermission<Permissions>;
    /** Every change stays in the log, grouped into revisions. */
    readonly tracked?: TrackedDefinition<Permissions>;
    /** Objects people author: tracked, trashable, presentable and searchable. */
    readonly authored?: TraitPermission<Permissions>;
    /** Whether the audit also records reads. */
    readonly audited?: { readonly reads: true };
    /** How pickers, mentions and titles show the objects: title, subtitle, icon, accent, cover. */
    readonly presentable?: PresentableDefinition;
    /** How the objects are ordered among their siblings. */
    readonly orderable?: OrderableDefinition<Permissions>;
    /** How the store numbers the objects: across the scope, or within one column's value. */
    readonly numbered?: NumberedDefinition;
    /** Whether the objects hold the properties people define for the type in their space. */
    readonly customizable?: CustomizableDefinition;
    /** The fields full-text search ranks, lists filter and lists order the objects by. */
    readonly searchable?: SearchableDefinition;
    /** The address by which others find the objects, or the parents they are nested in. */
    readonly addressable?: AddressableDefinition;
    /** When the objects start, and when they end or how long they last. */
    readonly timed?: TimedDefinition;
}

/** The definition of an object type. */
export interface ObjectDefinition<
    Permissions extends string = string,
    Methods extends Readonly<Record<string, Method>> = {},
    Scope extends ObjectScope | readonly ObjectScope[] = ObjectScope | readonly ObjectScope[],
    Granted extends string = Permissions,
> extends ObjectTraits<NoInfer<Granted>> {
    /** The singular name, unique within the declaring package. */
    readonly name: string;
    /** The prefix of the objects' identifiers, the name when absent. */
    readonly identity?: string;
    /** The plural name. */
    readonly plural: string;
    /** The type's name as people read it, plural by the objects' count. */
    readonly title: Message<"count">;
    /** The icon beside the type's name, such as in a sidebar or a picker. */
    readonly icon?: IconName;
    /** One sentence on what the objects are, such as when creating one. */
    readonly description?: Message;
    /** Where the objects live in another package's table, absent to derive the type's table. */
    readonly mapping?: Omit<TableMapping, "policy">;
    /** The scope types the objects live in, any scope when absent. */
    readonly scope?: Scope;
    /** The reference relation to each object's owner when it lives in another scope. */
    readonly owner?: string;
    /** Attributes permission expressions read. */
    readonly attributes?: Readonly<Record<string, "string" | "number" | "boolean">>;
    /** The attribute with the package of each object, the type's own package when absent. */
    readonly package?: string;
    /** Further relations stored in relationships. */
    readonly relations?: Readonly<Record<string, ObjectRelationInput>>;
    /** The open relations of other types the objects, or sets of their members, join. */
    readonly contributes?: readonly ObjectContribution[];
    /** Permission names roles grant, or named expressions derived from relations. */
    readonly permissions?: ObjectPermissions<Permissions>;
    /** The permission a caller sees the relationships with, the one to share by default. */
    readonly relationships?: { readonly read: NoInfer<Granted> };
    /** Permissions excluded from role wildcards. */
    readonly reserved?: readonly NoInfer<Granted>[];
    /** The objects that take only the roles bound on themselves, not their containers'. */
    readonly private?: Condition;
    /** Sensitive permissions that apply only after the authentication each requires. */
    readonly elevated?: Readonly<Partial<Record<NoInfer<Granted>, Elevation>>>;
    /** The permission every column but the identity and the shown columns needs. */
    readonly guard?: ObjectGuard<NoInfer<Granted>>;
    /** What a permission covers, for one that its name does not say. */
    readonly descriptions?: Readonly<Partial<Record<NoInfer<Granted>, Message>>>;
    /** Permissions available while the object's scope is suspended. */
    readonly suspended?: readonly NoInfer<Granted>[];
    /** Permissions available while the object's scope moves to another machine. */
    readonly moving?: readonly NoInfer<Granted>[];
    /** An access type whose identity the objects take. */
    readonly represents?: Policy;
    /** Whether the objects are scopes containing other objects. */
    readonly isScope?: boolean;
    /** Whether each object is a partition, as only a scope type is. */
    readonly partition?: true;
    /** The operations callers may execute, keyed by method name. */
    readonly methods?: Methods;
    /** The fields each object has, for objects declared by fields. */
    readonly fields?: Readonly<Record<string, Field>>;
    /** The named values people set several fields to at once, such as the sizes of a frame. */
    readonly presets?: Readonly<Record<string, PresetDefinition>>;
    /** The attachments the objects take. */
    readonly attachments?: readonly Attachment[];
    /** The names of the actions people run on an object most, the most frequent first. */
    readonly actions?: readonly string[];
    /** The hosts the objects attach to, by trait or type. */
    readonly on?: readonly AttachmentOn[];
    /** Whether each object joins two other types, which relate to each other through these. */
    readonly isJunction?: true;
    /** Checks, indexes, unique constraints and foreign keys over the columns, by name. */
    readonly constraints?: Readonly<Record<string, ObjectConstraint>>;
    /** Derive a created object's identifier from its input in its scope, the same on every side. */
    readonly identify?: (input: JsonObject, scope: string, crypto: DigestCrypto) => Promise<string>;
    /** Unique indexes the key index has across databases, by name. */
    readonly indexes?: Readonly<Record<string, ObjectIndex>>;
    /** Where the objects live: a kind, or the event log with its settings. */
    readonly storage?: Exclude<ObjectStorage, "events"> | EventStorage;
    /** Keep every change in the log, so a read at a past time sees the objects as they were. */
    readonly retention?: "history";
    /** What a restore writes: "history" for events, "missing" for resources, else "all". */
    readonly restore?: TableRestore;
    /** The fields each release computes from stored rows and earlier inputs, by release. */
    readonly convert?: Readonly<Record<number, Readonly<Record<string, Expression>>>>;
    /** The rows every database has identical, which no call writes. */
    readonly predefined?: readonly Row[];
}

/**
 * Where objects live: durable, ephemeral, external, local, or the event log.
 *
 * An ephemeral object ends with its writer: the connection or, in a browser, the whole page.
 */
export type ObjectStorage = "durable" | "ephemeral" | "external" | "local" | "events";

/** The event log with a type's objects, with when its events flush and how long they stay. */
export interface EventStorage {
    /** The event log. */
    readonly kind: "events";
    /** When a scope's hot events flush into a segment: at an age of the oldest, or at a count. */
    readonly flush: { readonly maxAge: Duration; readonly maxRows: number };
    /** How long segments stay. */
    readonly retention: Duration;
    /** Whether each event is recorded exactly once, or at most once outside the caller's work. */
    readonly delivery: Delivery;
    /** Where events wait before they flush: a table by default, or the log. */
    readonly buffer?: TableStorage;
    /** Whether segments are locked and chained for the retention, as audit trails are. */
    readonly isLocked?: boolean;
    /** The subject field of the person whose key encrypts personal values, such as an actor. */
    readonly subject?: string;
    /** The data entry recording a distribution of values, which quantile folds merge. */
    readonly distribution?: string;
    /** The fields events are looked up by alone, indexed by scope and time. */
    readonly indexes?: readonly string[];
}

/** The storage kind of a written storage: its name, or the kind of the settings it gives. */
export type StorageKind<Written> = Written extends { readonly kind: infer Kind } ? Kind : Written;

/** What a type derives from its declaration: its table, methods, field lists and event kind. */
export interface ObjectAssembly<Configuration extends ObjectConfiguration = ObjectConfiguration> {
    /** The table with one record per object. */
    readonly table: Configuration["table"];
    /** The methods, with those its traits derive. */
    readonly methods: Configuration["methods"];
    /** The fields callers write at creation. */
    readonly created: readonly string[];
    /** The fields callers write, at creation, after it, or both. */
    readonly written: readonly string[];
    /** The fields callers write after creation. */
    readonly updated: readonly string[];
    /** The state fields an update moves through their transitions. */
    readonly states: readonly string[];
    /** The columns with sensitive values. */
    readonly sensitive: readonly string[];
    /** The text fields, stored in chunks. */
    readonly text: readonly string[];
    /** The expressions of the rollup fields, by field name. */
    readonly rollups: Readonly<Record<string, Expression>>;
    /** The event log's kind of an events type. */
    readonly events: Configuration["events"];
}

/** The parent of nested objects, absent for objects that nest under none. */
type ObjectParent =
    | {
          /** The owner object type, or "any" for attachments. */
          readonly object: ObjectType | "any";
          /** Whether an object may have no parent. */
          readonly optional: boolean;
          /** Whether a parent has at most one, which extends it. */
          readonly once: boolean;
          /** What an object is called under it, the type's title by default. */
          readonly title: Message;
          /** The parent permission a caller needs to create or move an object under it. */
          readonly add: string;
          /** Delete objects with their parent, trash them with it, or refuse deleting it. */
          readonly delete: "cascade" | "trash" | "restrict";
          /** The types a host takes with these objects, by the same permission. */
          readonly with: readonly ObjectType[];
          /** The traits whose values make these objects on any host. */
          readonly from: readonly "text"[];
      }
    | undefined;

/** How a type derives its members: the methods first, then the table and field lists over them. */
interface ObjectAssembler<Configuration extends ObjectConfiguration> {
    /** Derive the declared methods with the traits' methods. */
    readonly methods: () => Configuration["methods"];
    /** Derive the table, field lists and event kind over the methods. */
    readonly definition: (
        methods: Readonly<Record<string, Method>>,
    ) => ObjectAssembly<Configuration>;
}

/** Decide whether a record meets a method's condition. */
type Matcher = (record: JsonObject) => boolean;

/** The members a type derives from its definition, each on first use. */
type ObjectDerived<Configuration extends ObjectConfiguration> = {
    /** The table, methods, field lists and event kind. */
    readonly definition: () => ObjectAssembly<Configuration>;
    /** The methods with their handlers. */
    readonly methods: () => Configuration["methods"];
    /** The permission names and the policy. */
    readonly access: () => { readonly permissions: readonly string[]; readonly policy: Policy };
    /** How stack declarations become managed records. */
    readonly declaration: () => DeclarationHandler | undefined;
    /** The scope types. */
    readonly scopes: () => readonly ObjectType[];
    /** The parent of nested objects. */
    readonly parent: () => ObjectParent;
    /** The roles the objects are shared through. */
    readonly roles: () => Sharing | undefined;
    /** How pickers, mentions and titles show the objects. */
    readonly presentation: () => Presentation;
    /** How the objects are ordered among their siblings. */
    readonly ordering: () => Ordering | undefined;
    /** How the store numbers the objects. */
    readonly numbering: () => Numbering | undefined;
    /** The fields search ranks and lists filter and order by. */
    readonly search: () => SearchFields | undefined;
    /** The schema of the objects' identifiers. */
    readonly idSchema: () => schema.Schema<string>;
    /** How the objects' addresses are written and read. */
    readonly address: () => ObjectAddress;
    /** The tables of the objects' rows: their own and their text's, or the event log's. */
    readonly tables: () => readonly Table[];
    /** The presets, by name. */
    readonly presets: () => ReadonlyMap<string, Preset>;
    /** The update setting each input people set one value of, by input. */
    readonly setterMethods: () => ReadonlyMap<string, string>;
    /** The action setting each input people set one value of, by the input. */
    readonly setters: () => ReadonlyMap<string, Action>;
    /** The action of each titled method clients call, by the method. */
    readonly methodActions: () => ReadonlyMap<string, Action>;
    /** The actions of the titled methods, setters and attachers, by key. */
    readonly actions: () => ReadonlyMap<string, Action>;
    /** The update clients call to set the properties people define, absent without one. */
    readonly propertyUpdate: () => string | undefined;
    /** The compiled conditions of the methods that declare one, by the condition. */
    readonly matchers: () => ReadonlyMap<NonNullable<Method["where"]>, Matcher>;
};

/** A definition as declared: expanded by traits and lists present, without its derived methods. */
type ObjectDeclared<Configuration extends ObjectConfiguration = ObjectConfiguration> = Omit<
    ObjectDefinition<Configuration["permissions"], Configuration["methods"]>,
    "methods"
> & {
    readonly name: Configuration["name"];
    readonly identity: Configuration["identity"];
    readonly plural: Configuration["plural"];
    readonly source: ObjectDefinition;
    readonly scope: ObjectScope | readonly ObjectScope[];
    readonly fields: Configuration["fields"];
    readonly attachments: readonly Attachment[];
    readonly indexes: Readonly<Record<string, ObjectIndex>>;
};

/** The code of an object type only its server runs: methods, controllers and its declaration. */
export interface ObjectServer<Self extends ObjectType = ObjectType> {
    /** The handler of each method, by method name. */
    readonly methods?: {
        readonly [Name in keyof Self["methods"]]?: Handler<
            TypesOf<Self["methods"][Name], Self["table"]>
        >;
    };
    /** Call, reconcile or follow the objects meeting each condition, as the store's principal. */
    readonly controllers?: readonly ObjectController<Self>[];
    /** Fold other types' events into the objects, each event once, over the store. */
    readonly cursors?: readonly ((store: ObjectStore) => Cursor)[];
    /** How a stack's declarations of the objects become their managed records. */
    readonly declaration?: ObjectType extends Self
        ? DeclarationHandler<Self>
        : Self["table"] extends ManagedTable
          ? DeclarationHandler<Self>
          : never;
}

/** The key the objects are also addressed by within a scope, and what a rename does to it. */
export interface ObjectKeyDefinition {
    /** The key column. */
    readonly on: string;
    /** What a rename does to the old key: keep it resolving as former, or release it. */
    readonly renamed?: "former" | "released";
}

/** A unique key of an object type: its columns, and the rows a partial one covers. */
export interface UniqueKey {
    /** The key's columns, in key order. */
    readonly on: readonly string[];
    /** The rows a partial unique index covers, every row when absent. */
    readonly where?: Condition;
}

/** A unique index the key index has across databases. */
export interface ObjectIndex {
    /** The indexed fields, in key order. */
    readonly on: readonly string[];
    /** The scope type of the keys' uniqueness: the universe or an enclosing type, read lazily. */
    readonly across: () => ObjectType | typeof universe;
    /** The namespace shared with other types' same-named indexes, the type's name if absent. */
    readonly namespace?: string;
    /** The characters keys leave out, so values differing only in them claim one name. */
    readonly fold?: "hyphens";
    /** What a rename does to the old name: keep it resolving as former, or release it. */
    readonly renamed?: "former" | "released";
}

/** A method as callers call it: kind, permission, route, payloads and input conversions. */
export const MethodDescription = schema.object({
    /** The method's kind. */
    kind: schema.enum(METHOD_KINDS),
    /** The permission the caller needs. */
    permission: schema.string().min(1),
    /** Whether the method changes state. */
    mutates: schema.boolean(),
    /** What callers call the method on: one object, or the scope without an object. */
    target: schema.enum(["object", "scope"]),
    /** The HTTP method and path callers call the method at. */
    route: schema.object({
        /** The HTTP method. */
        method: schema.string().min(1),
        /** The path. */
        path: schema.string().min(1),
    }),
    /** The input as JSON Schema, without the request a change replays under. */
    input: schema.jsonObject(),
    /** The output as JSON Schema, such as a `$ref` to the type's row. */
    output: schema.jsonObject(),
    /** The input fields each edition computes from an earlier input's fields, by edition. */
    convert: schema.record(
        schema.string().regex(/^[1-9]\d*$/u),
        schema.record(schema.string().min(1), Expression.schema),
    ),
});
/** A method as callers call it. */
export type MethodDescription = schema.Infer<typeof MethodDescription>;

/** An object as readers see it: logged fields and texts, without guarded fields they lack. */
export type InstanceOf<Type extends ObjectType> =
    Type extends ObjectType<infer Configuration>
        ? Omit<
              RecordImage<Configuration["table"]>,
              GuardedField<Configuration["fields"]> | GuardedColumn<Type>
          > &
              Partial<
                  Pick<
                      RecordImage<Configuration["table"]>,
                      (GuardedField<Configuration["fields"]> | GuardedColumn<Type>) &
                          keyof RecordImage<Configuration["table"]>
                  >
              > & {
                  readonly [
                      Name in Exclude<
                          TextFieldName<Configuration["fields"]>,
                          GuardedField<Configuration["fields"]>
                      >
                  ]: readonly TextSpan[];
              } & {
                  readonly [
                      Name in TextFieldName<Configuration["fields"]> &
                          GuardedField<Configuration["fields"]>
                  ]?: readonly TextSpan[];
              } & RollupValues<Configuration["fields"]>
        : never;

/** An object type's signature: table, fields, methods, permissions, scope, parent, storage. */
export interface ObjectConfiguration {
    /** The singular name. */
    readonly name: string;
    /** The plural name, also the name of the relation from a parent or referenced type. */
    readonly plural: string;
    /** The prefix of the objects' identifiers. */
    readonly identity: string;
    /** The table with one record per object. */
    readonly table: Table;
    /** The create input fields a stack fills for each declaration, beside its identity. */
    readonly supplied: string;
    /** The permissions the type grants. */
    readonly permissions: string;
    /** The methods, by name. */
    readonly methods: Readonly<Record<string, Method>>;
    /** The objects' scope: "universe", its scope type's identity, or any string for several. */
    readonly scope: string;
    /** Where the objects live. */
    readonly storage: ObjectStorage;
    /** The event log's kind of an events type, undefined for every other storage. */
    readonly events: EventKind | undefined;
    /** The fields, by name, whose signatures say which are guarded, written, sensitive or text. */
    readonly fields: Readonly<Record<string, Field>>;
    /** The columns the type's guard conceals from callers without its permission. */
    readonly guardedColumns: string;
    /** The parent type's identity, "self" for a tree, "any" for attachments, undefined for none. */
    readonly parent: string | undefined;
    /** The reference field to the objects' owner, undefined for objects without an owner. */
    readonly owner: string | undefined;
    /** The identities of the attachment types the objects take, never for none. */
    readonly attachments: string;
    /** The plurals of the labeled attachments a creation takes, never for none. */
    readonly attached: string;
    /** Whether a parent has at most one of the objects, which then extends it. */
    readonly isOnce: boolean;
    /** Whether the objects join two other types, which relate to each other through them. */
    readonly isJunction: boolean;
}

/** An object type of a declared signature, each absent member at its widest. */
export type ObjectOf<Configuration extends Partial<ObjectConfiguration>> = ObjectType<{
    readonly [Key in keyof ObjectConfiguration]: Configuration extends {
        readonly [Name in Key]: infer Value extends ObjectConfiguration[Key];
    }
        ? Value
        : ObjectConfiguration[Key];
}>;

/** The brand of a call's object type, which exists in types alone. */
declare const CALLED_OBJECT: unique symbol;

/** A method call of an object type, typed by the type it calls and the result it answers. */
export type ObjectCall<Type extends ObjectType = ObjectType, Result = unknown> = Call<Result> & {
    /** The called object type, in types alone. */
    readonly [CALLED_OBJECT]?: Type;
};

/** A declared object type with its storage, permissions, methods and declaration schema. */
export class ObjectType<Configuration extends ObjectConfiguration = ObjectConfiguration> {
    /** The declaring package, supplied by the module transform. */
    readonly package: PackageVersion;
    /** The definition as declared: expanded by traits, lists present, members not yet derived. */
    readonly declared: ObjectDeclared<Configuration>;
    /** The controllers the type's code implements, none until implemented with some. */
    readonly controllers: readonly ObjectController[];
    /** The cursors folding events into the type, none until implemented with some. */
    readonly cursors: readonly ((store: ObjectStore) => Cursor)[];
    /** Derive the methods, then the table and field lists over them, as the first use asks. */
    private readonly assembler: ObjectAssembler<Configuration>;
    /** The members derived from the definition, each on first use. */
    private readonly derived: ObjectDerived<Configuration>;
    /** The fields by column path, struct and variant members among them, built on first use. */
    #leaves: Readonly<Record<string, Field>> | undefined;
    /** How the objects are deleted, archived, expired and templated, built on first use. */
    #lifecycle: ObjectLifecycle<Configuration["permissions"]> | undefined;
    /** Action inputs derived by method name, cached on first use. */
    readonly #inputs = new Map<string, readonly ActionInput[]>();
    /** The values built once from the declaration, which implementations share. */
    private cache: ObjectCache<ObjectType<Configuration>> = ObjectCache.empty();
    /** The declared type this one implements, absent for a declared one. */
    private readonly origin: ObjectType<Configuration> | undefined;
    /** Whether the authored members and traits were validated, which copies inherit. */
    private isValid = false;

    /** Keep a declared definition, deriving its table, methods and policy on first use. */
    constructor(
        owner: PackageVersion,
        declared: ObjectDeclared<Configuration>,
        assembler: ObjectAssembler<Configuration>,
    ) {
        // keep what was declared, deriving the rest on first use
        this.package = owner;
        this.declared = declared;
        this.assembler = assembler;
        this.controllers = [];
        this.cursors = [];
        this.origin = undefined;
        this.derived = ObjectType.#derive(this, {});
    }

    /** What the type derives from its declaration: its table, methods and field lists. */
    get definition(): ObjectAssembly<Configuration> {
        return this.derived.definition();
    }

    /** The executable operations by method name: the definition's, with their handlers. */
    get methods(): Configuration["methods"] {
        return this.derived.methods();
    }

    /** The object's relations and permissions, evaluated by access. */
    get policy(): Policy {
        return this.derived.access().policy;
    }

    /** Read the scope that decides an object's access: its own for a scope, else its row's. */
    governingScope(reference: ObjectReference): string {
        return this.policy.definition.scope === true ? reference.id : reference.scope;
    }

    /** The permission names callers may have on the object. */
    get permissions(): readonly string[] {
        return this.derived.access().permissions;
    }

    /** How stack declarations become managed records, absent for types they cannot declare. */
    get declaration(): DeclarationHandler | undefined {
        return this.derived.declaration();
    }

    /** The scope types the objects live in, none for universe objects and objects in any scope. */
    get scopes(): readonly ObjectType[] {
        return this.derived.scopes();
    }

    /** Whether the objects live in the universe, outside every scope. */
    get isGlobal(): boolean {
        return this.scope === Scope.universe.id;
    }

    /** Read every scope for a universe reference to objects that live elsewhere. */
    scopeRead(scope: string): { readonly scope?: typeof EVERY_SCOPE } {
        return scope === Scope.universe.id && !this.isGlobal ? { scope: EVERY_SCOPE } : {};
    }

    /** Report whether the objects live in scopes of a type: in any scope, or in that type's. */
    livesInType(type: ObjectType): boolean {
        return this.scopes.length === 0 || this.scopes.some((each) => each.same(type));
    }

    /** The parent of nested objects. */
    get parent(): ObjectParent {
        return this.derived.parent();
    }

    /** The roles the objects are shared through, if they are shared through roles. */
    get roles(): Sharing | undefined {
        return this.derived.roles();
    }

    /** How pickers, mentions and titles show the objects. */
    get presentation(): Presentation {
        return this.derived.presentation();
    }

    /** How the objects are ordered among their siblings, absent for a type ordering none. */
    get ordering(): Ordering | undefined {
        return this.derived.ordering();
    }

    /** The order the objects list in by default: by group and place, by number, else none. */
    get order(): Readonly<Record<string, "asc">> | undefined {
        // by sibling group, then by place
        const { ordering } = this;
        if (ordering !== undefined) {
            const within = Object.fromEntries(ordering.within.map((column) => [column, "asc"]));

            return { ...within, position: "asc", id: "asc" };
        }
        // by the number the store issues each
        else if (this.numbering !== undefined) {
            return { number: "asc", id: "asc" };
        }
        // in no order
        else {
            return undefined;
        }
    }

    /** How the store numbers the objects, absent for a type numbering none. */
    get numbering(): Numbering | undefined {
        return this.derived.numbering();
    }

    /** Report whether people read the objects by an identifier, such as TRK-214. */
    get isIdentified(): boolean {
        return this.numbering?.identifier !== undefined || this.numbering?.prefix !== undefined;
    }

    /** The fields search ranks and lists filter and order the objects by, if any. */
    get search(): SearchFields | undefined {
        return this.derived.search();
    }

    /** The schema of the objects' identifiers: natural key, or generated typed identifiers. */
    get idSchema(): schema.Schema<string> {
        return this.derived.idSchema();
    }

    /** The tables of the object's rows: its own and its text's, or the event log's. */
    get tables(): readonly Table[] {
        return this.derived.tables();
    }

    /** The event log's kind of an events type, none for another storage. */
    private get events(): Configuration["events"] {
        return this.definition.events;
    }

    /** The definition as written, its methods built, which descriptions encode. */
    get source(): ObjectDefinition {
        return this.declared.source;
    }

    /** The table with one record per object. */
    get table(): Configuration["table"] {
        return this.definition.table;
    }

    /** The singular name. */
    get name(): Configuration["name"] {
        return this.declared.name;
    }

    /** The prefix of the objects' identifiers. */
    get identity(): Configuration["identity"] {
        return this.declared.identity;
    }

    /** The plural name. */
    get plural(): Configuration["plural"] {
        return this.declared.plural;
    }

    /** The scope types the objects live in, none for any scope. */
    get scope(): ObjectScope | readonly ObjectScope[] {
        return this.declared.scope;
    }

    /** The scope a grant on the objects applies in: the universe, an account, else a space. */
    get within(): PermissionScope {
        const [scope] = [this.scope].flat();

        // grant on the universe's objects in the universe
        if (scope === "universe") {
            return "universe";
        }
        // grant on an account's objects in the account
        else if (scope?.name === "account") {
            return "account";
        }
        // grant on every other object in its space
        else {
            return "space";
        }
    }

    /** Whether the objects live in any scope, their definition declaring none. */
    get isAnyScope(): boolean {
        return [this.scope].flat().length === 0;
    }

    /** Whether the objects live in the universe: listed there, or living in any scope. */
    get isInUniverse(): boolean {
        return this.isAnyScope || [this.scope].flat().includes(Scope.universe.id);
    }

    /** Whether the objects live only in the universe, being no scopes themselves. */
    get isUniverseOnly(): boolean {
        return ObjectType.isUniverseOnly(this.declared);
    }

    /** Report whether a definition's objects live only in the universe, being no scopes. */
    static isUniverseOnly(
        definition: Pick<ObjectDefinition, "scope" | "isScope" | "represents">,
    ): boolean {
        return (
            definition.scope === Scope.universe.id &&
            definition.isScope !== true &&
            definition.represents?.definition.scope !== true
        );
    }

    /** The reference relation to each object's owner, absent if the scope is the owner. */
    get owner(): string | undefined {
        return this.declared.owner;
    }

    /** Whether each object is a partition: by its definition, or as the principal it stands for. */
    get isPartition(): boolean {
        const { partition, represents } = this.declared;

        return partition === true || represents?.definition.partition === true;
    }

    /** Read what creating an object takes: adding to its parent, else the method's permission. */
    creationCheck(scope: string, parent?: ObjectReference, method = "create"): PermissionCheck {
        // add to the parent
        if (parent !== undefined) {
            const { add } = present(this.parent, `the parents of '${this.name}'`);

            return { ...parent, permission: add, child: this.typeReference };
        }

        return {
            ...this.typeReference,
            scope,
            id: null,
            permission: this.method(method).permission,
        };
    }

    /** Name the scope that decides access to an object: a partition itself, else its scope. */
    accessScope(row: { readonly id: string; readonly scope: string }): string {
        return this.isPartition ? row.id : row.scope;
    }

    /** The principal kind each object stands for, absent for objects standing for none. */
    get represents(): Policy | undefined {
        return this.declared.represents;
    }

    /** Where the objects live. */
    get storage(): Configuration["storage"] {
        return ObjectType.storageKind(this.declared.storage);
    }

    /** The publication the objects replicate through: their own for ephemeral and external ones. */
    get publication(): ObjectPublication {
        // ephemeral objects
        if (this.storage === "ephemeral") {
            return EPHEMERAL_PUBLICATION;
        }
        // external objects
        else if (this.storage === "external") {
            return EXTERNAL_PUBLICATION;
        }
        // durable objects, events and local objects, each from the store serving them
        else {
            return DURABLE_PUBLICATION;
        }
    }

    /** The declared type, which builds the values the implementations share. */
    get #owner(): ObjectType<Configuration> {
        return this.origin ?? this;
    }

    /** The fields each object has: its traits', its declaration's, and its states' times. */
    get fields(): Configuration["fields"] {
        // describe the type to its traits once, as its table does
        if (this.cache.fields === undefined) {
            const owner = this.#owner;
            const packageId = (owner.declared.represents?.package ?? owner.package).id;
            const object = ObjectTable.object(
                owner.declared,
                packageId,
                () => owner.table,
                () => owner,
            );
            this.cache.fields = ObjectTable.fields(owner.declared, owner.traits, object);
        }

        return this.cache.fields;
    }

    /** Read the fields by column path, each struct's and variant's members by their own path. */
    get leaves(): Readonly<Record<string, Field>> {
        this.#leaves ??= Object.fromEntries(
            Object.entries(this.fields).flatMap(([name, field]) =>
                Object.entries(field.leaves(name)),
            ),
        );

        return this.#leaves;
    }

    /** List the guarded columns and texts, but those a permission reads. */
    concealable(permission: string | undefined): readonly string[] {
        return Object.entries(this.guards).flatMap(([column, guard]) =>
            guard === permission ? [] : [column],
        );
    }

    /** The read permission each guarded column needs, in column order, then each guarded text. */
    get guards(): Readonly<Record<string, string>> {
        if (this.cache.guards === undefined) {
            const owner = this.#owner;
            this.cache.guards = ObjectType.#guards(
                owner,
                owner.guard,
                Object.entries(owner.fields),
            );
        }

        return this.cache.guards;
    }

    /** The type's guard: declared, else a presentable type's showing its presentation and place. */
    get guard(): ObjectGuard | undefined {
        // take the declared guard, else none for a type without one
        const guard = ObjectGuard.of(this.declared, this.methods);
        if (guard === undefined || this.declared.guard !== undefined) {
            return guard;
        }

        // show the presentation and the columns that find and order
        const parent = this.parent === undefined ? [] : ["parent"];
        const place = this.ordering === undefined ? [] : [...this.ordering.within, "position"];
        const attributes = Object.values(this.mapping.attributes);
        const key = this.numbering === undefined ? [] : Numbered.fields(this.numbering);
        const roots = ROOT_COLUMNS.filter((name) => Object.hasOwn(this.table[TABLE].columns, name));
        const marks = [...this.lifecycle.marks, ...roots];
        const shown = [...guard.except, ...key, ...parent, ...place, ...marks, ...attributes];

        return { read: guard.read, except: [...new Set(shown)] };
    }

    /** Report whether rows show a reader a guarded field with personal values, unconcealed. */
    reveals(rows: readonly Row[], hidden: readonly (readonly string[])[]): boolean {
        const personal = Object.keys(this.guards).filter((name) =>
            this.table[TABLE].personal.has(name),
        );

        return zip(rows, hidden).some(([row, fields]) =>
            personal.some((name) => row[name] !== undefined && !fields.includes(name)),
        );
    }

    /** The fields callers write at creation. */
    get created(): readonly string[] {
        return this.definition.created;
    }

    /** List the fields a write changed, besides unfilled read-only ones. */
    changed(before: Row | undefined, after: Row): string[] {
        // compare each column as JSON before and after
        const encoded = Table.json(this.table, after);
        const prior = before === undefined ? {} : Table.json(this.table, before);
        const differs = (name: string) =>
            prior[name] !== encoded[name] &&
            canonicalize(prior[name] ?? null) !== canonicalize(encoded[name] ?? null);

        // list the written fields, then the phase marks a history records
        const fields = Object.entries(this.fields)
            .filter(
                ([name, field]) => !(field.isReadOnly && field.fill === undefined) && differs(name),
            )
            .map(([name]) => name);
        const marks = this.recordedMarks.filter(differs);

        return [...fields, ...marks];
    }

    /** The phase marks the type's history records, such as `deletedAt` in a trash. */
    get recordedMarks(): readonly string[] {
        // add the removal of an object whose history outlives it
        const { marks } = this.lifecycle;
        const removal = this.declared.tracked?.isPermanent === true ? ["deletedAt"] : [];

        return Object.keys(PHASE_CHANGES).filter((mark) => [...marks, ...removal].includes(mark));
    }

    /** The fields callers write, at creation, after it, or both. */
    get written(): readonly string[] {
        return this.definition.written;
    }

    /** The fields callers write after creation, the states moving through their transitions. */
    get updated(): readonly string[] {
        return this.definition.updated;
    }

    /** The state fields an update moves through their transitions. */
    get states(): readonly string[] {
        return this.definition.states;
    }

    /** The columns with sensitive values. */
    get sensitive(): readonly string[] {
        return this.definition.sensitive;
    }

    /** The text fields, stored in chunks. */
    get text(): readonly string[] {
        return this.definition.text;
    }

    /** The expressions of the rollup fields, which every read computes, by field name. */
    get rollups(): Readonly<Record<string, Expression>> {
        return this.definition.rollups;
    }

    /** The attachments the objects take. */
    get attachments(): readonly Attachment[] {
        return this.declared.attachments;
    }

    /** The types each object takes at most one of, which are then part of it. */
    get extensions(): readonly ObjectType[] {
        return this.attachments.flatMap(({ object }) => (object.isExtension ? [object] : []));
    }

    /** The relations reading an object with its extensions, by each extension's name. */
    get extended(): Readonly<Record<string, true>> {
        return Object.fromEntries(this.extensions.map((extension) => [extension.name, true]));
    }

    /** Whether the objects join two other types, which relate to each other through them. */
    get isJunction(): boolean {
        return this.declared.isJunction === true;
    }

    /** The unique indexes the key index has across databases, by name. */
    get indexes(): Readonly<Record<string, ObjectIndex>> {
        return this.declared.indexes;
    }

    /** Read a unique key's columns, the identifier's or a unique constraint's, and its rows. */
    uniqueKey(this: ObjectType, key: string): UniqueKey {
        // take the identifier
        if (key === "id") {
            return { on: ["id"] };
        }

        // take a unique constraint or index, refusing another key
        const declared = this.declared.constraints?.[key];
        const isUnique =
            declared?.kind === "unique" || (declared?.kind === "index" && declared.unique === true);
        if (declared === undefined || !isUnique || !("on" in declared)) {
            throw new TypeError(`object '${this.name}' has no unique key '${key}'`);
        }
        const covered = declared.kind === "index" ? declared.where : undefined;
        const definition = this.table[TABLE];

        return {
            on: definition.stored(declared.on),
            ...(covered === undefined ? {} : { where: definition.condition(covered) }),
        };
    }

    /** The field with the objects' address, and which of them have one, undefined for none. */
    get addressKey(): { readonly field: string; readonly where: Condition } | undefined {
        // take the text after the scope
        const { addressable: definition } = this.declared;
        if (definition === undefined) {
            return undefined;
        }
        const { on, where = {} } = this.uniqueKey(definition.key);
        const [, field] = on;

        return { field: present(field, `the address of object '${this.name}'`), where };
    }

    /** Find the unique key some fields form, each reference as its columns. */
    keyOf(this: ObjectType, fields: readonly string[]): UniqueKey {
        // read the fields' columns, each reference's from its composite, the scope aside
        const stored = this.table[TABLE].stored(fields);
        const columns = new Set(stored);

        // take a key with the identifier as unique
        if (columns.has("id")) {
            return { on: stored };
        }

        // take the unique constraint on exactly those columns
        const constraints = Object.keys(this.declared.constraints ?? {}).map((name) =>
            this.#uniqueKeyMaybe(name),
        );
        const found = constraints.find((key) => {
            const on = key?.on.filter((each) => each !== "scope") ?? [];

            return on.length === columns.size && on.every((each) => columns.has(each));
        });
        if (found === undefined) {
            throw new TypeError(
                `object '${this.name}' has no unique key on '${fields.join(", ")}'`,
            );
        }

        return found;
    }

    /** Read a constraint as a unique key, none for a constraint that is no unique one. */
    #uniqueKeyMaybe(this: ObjectType, name: string): UniqueKey | undefined {
        const declared = this.declared.constraints?.[name];
        const isUnique =
            declared?.kind === "unique" || (declared?.kind === "index" && declared.unique === true);

        return isUnique && declared !== undefined && "on" in declared
            ? this.uniqueKey(name)
            : undefined;
    }

    /** The rows every database has identical, which no call writes. */
    get predefined(): readonly Row[] {
        return this.table[TABLE].predefined;
    }

    /** Read an object's scope by its identifier: a predefined one's own, else the one given. */
    scopeOf(id: string, scope: string): string {
        const row = this.predefined.find((each) => each["id"] === id);

        return row === undefined ? scope : schema.string().parse(row["scope"]);
    }

    /** Build the refusal of a change in a phase, with the method that exits it. */
    refusal(id: string, phase: ObjectPhase): FamilyFailure<ObjectReason> {
        // find this type's method that exits the phase
        const kind = this.lifecycle.exit(phase);
        const back = Object.entries(this.methods).find(([, method]) => method.kind === kind);
        const detail = PHASE_REASONS[phase];
        const type = this.name;

        return back === undefined
            ? ObjectError.of("OBJECT_BLOCKED", `cannot change ${type} '${id}': ${detail}`)
            : ObjectError.of(
                  phase === "trashed" ? "TRASH_BLOCKED" : "OBJECT_BLOCKED",
                  `cannot change ${type} '${id}': ${detail}, so call '${back[0]}' first`,
              );
    }

    /**
     * Refuse a method an object's phase does not take, but the package's own.
     *
     * A prediction has no measures, so it leaves a condition on them to the server.
     */
    refuseBlocked(method: Method, target: Row, measures: JsonObject | undefined, at: number): void {
        // read the target's phase, and whether the package's own method calls
        const kind = this.name;
        const isOwn = method.visibility === "package";
        const phase = this.lifecycle.phase(target, at);

        // refuse an expired object as gone
        if (phase === "expired" && !isOwn) {
            const id = schema.string().parse(target["id"]);
            throw CallError.missing(kind, id);
        }
        // refuse a method the phase does not allow
        else if (!isOwn && !this.lifecycle.allows(method, phase)) {
            throw this.refusal(schema.string().parse(target["id"]), phase);
        }
        // refuse a target outside the method's condition
        const row = { ...Table.json(this.table, target), ...measures };
        const isLeftToServer = measures === undefined && this.#lacksMeasure(method, row);
        if (!isLeftToServer && !this.#isMet(method, row)) {
            throw ObjectError.of(
                "OBJECT_BLOCKED",
                `cannot change ${kind}: does not meet the condition of the method`,
            );
        }
    }

    /** Resolve a method's condition on the type's columns and rollups. */
    #conditionOf(method: Method): Predicate {
        const fields = Namespace.fields(this.table, { extras: this.rollups });

        return Condition.resolve(this.table[TABLE].condition(method.where ?? {}), fields);
    }

    /** List the rollups a method's condition compares. */
    measuresOf(method: Method): string[] {
        // skip a type without rollups, and a method without a condition
        const names = Object.keys(this.rollups);
        if (method.where === undefined || names.length === 0) {
            return [];
        }
        const compared = Predicate.fields(this.#conditionOf(method));

        return names.filter((name) => compared.has(name));
    }

    /** Report whether a row with its rollups meets a method's condition. */
    #isMet(method: Method, row: JsonObject): boolean {
        return !this.#lacksMeasure(method, row) && this.#matcher(method)?.(row) !== false;
    }

    /** Report whether a row lacks a rollup that a method's condition compares. */
    #lacksMeasure(method: Method, row: JsonObject): boolean {
        return this.measuresOf(method).some((name) => row[name] === undefined);
    }

    /** Read the compiled condition of a method, with or without a handler, absent for none. */
    #matcher({ where }: Method): Matcher | undefined {
        return where === undefined
            ? undefined
            : present(this.derived.matchers().get(where), "the method's compiled condition");
    }

    /** Compile each method's condition once, refusing a variable, which a target lacks. */
    #matchers(): ReadonlyMap<NonNullable<Method["where"]>, Matcher> {
        return new Map(
            Object.keys(this.methods).flatMap((name) => {
                const { where } = this.method(name);

                return where === undefined
                    ? []
                    : [
                          [
                              where,
                              Condition.matcher(where, this.table, refuseVariable, {
                                  extras: this.rollups,
                              }),
                          ] as const,
                      ];
            }),
        );
    }

    /** Refuse writing one of the type's predefined rows. */
    refusePredefined(id: string): void {
        if (Key.isPredefined(this.table, { id })) {
            throw ObjectError.of("OBJECT_BLOCKED", `cannot write ${this.name} '${id}': predefined`);
        }
    }

    /** The column the objects are also addressed by within a scope, absent for none. */
    get keyed(): string | undefined {
        return ObjectTable.keyColumn(this.declared.key);
    }

    /** What a rename does to an object's old key: keep it resolving as former, or release it. */
    get keyRenamed(): "former" | "released" {
        const { key } = this.declared;

        return typeof key === "object" ? (key.renamed ?? "released") : "released";
    }

    /** The schema of the objects' key: a string field's, or a referenced type's identifier. */
    get keySchema(): schema.Schema<string> | undefined {
        // take no schema without a key
        const field = this.keyed === undefined ? undefined : this.fields[this.keyed];
        if (field === undefined) {
            return undefined;
        }

        // take a string field's schema, else the referenced principal's or type's identifier
        const { source } = field;
        if (source.builder === "string") {
            return source.arguments[0];
        } else if (field.target !== undefined) {
            return field.target().idSchema;
        }

        // take a global principal's identifier
        const [kind] = source.builder === "reference" ? (field.principals ?? []) : [];
        if (kind !== undefined) {
            return schema.identifier(kind.name);
        }

        // refuse a key of another kind
        throw new TypeError(
            `key '${this.keyed}' of '${this.name}' is neither text nor a reference`,
        );
    }

    /** Find the object a value names in a scope: by identifier, live key, or former key. */
    async holder(
        view: Pick<Snapshot, "read">,
        scope: string,
        value: string,
    ): Promise<string | undefined> {
        // take an identifier as it is
        if (this.address.identify(value) === "id") {
            return value;
        }

        // read the live holder of the key or identifier, else the object that held it before
        const table: Table = this.table;
        const row = await view.read(table).findFirst({ where: this.address.match(scope, value) });

        return row === undefined
            ? (await FormerKey.find(view, this, value, scope))?.id
            : schema.string().parse(row["id"]);
    }

    /** Find the object a value names in any scope: by identifier, live key, or former key. */
    async find(
        view: Pick<Snapshot, "read">,
        value: string,
    ): Promise<{ readonly scope: string; readonly id: string } | undefined> {
        // read the rows the value names live, refusing a key several scopes hold
        const table: Table = this.table;
        const rows = await view
            .read(table)
            .findMany({ where: this.address.match(undefined, value), limit: 2 });
        const held = schema.array(schema.object({ scope: schema.string(), id: schema.string() }));
        const live = held.parse(rows.map(({ scope, id }) => ({ scope, id })));
        if (live.length > 1) {
            throw ObjectError.of(
                "KEY_INVALID",
                `key '${value}' is invalid: several '${this.plural}' hold it, so use an identifier`,
            );
        }

        // take the live holder, else the object that held a key before a rename
        const [found] = live;
        if (found !== undefined) {
            return found;
        } else if (this.address.identify(value) === "id") {
            return undefined;
        } else {
            return await FormerKey.find(view, this, value, undefined);
        }
    }

    /** How the objects' addresses are written and read. */
    get address(): ObjectAddress {
        return this.derived.address();
    }

    /** Read an object's key from its record: a text field's value, or a reference's identifier. */
    readKey(values: Readonly<Record<string, unknown>>): string | undefined {
        // read nothing for a type without a key, or an object without one
        const { keyed } = this;
        const value = keyed === undefined ? undefined : values[keyed];
        if (keyed === undefined || value === undefined || value === null) {
            return undefined;
        }

        // read a reference key's identifier, else the text itself
        const isReference = (this.fields[keyed]?.reference ?? "none") !== "none";

        return isReference ? ObjectReference.parse(value).id : schema.string().parse(value);
    }

    /** The rows the scopes inside each object's scope replicate, for propagated objects. */
    get propagated(): { readonly where?: Condition } | undefined {
        return this.declared.propagated;
    }

    /** The kind whose resources the objects are, absent for other objects. */
    get provisioned(): ProvisionedDefinition | undefined {
        return this.declared.provisioned;
    }

    /** Whether reads of the objects are audited. */
    get isReadAudited(): boolean {
        return this.declared.audited?.reads === true;
    }

    /** The traits the objects take, with their options. */
    get traits(): readonly TraitInstance[] {
        const traits =
            this.cache.traits ?? ObjectType.#traitsOf({ ...this.declared, methods: this.methods });
        this.cache.traits = traits;

        return traits;
    }

    /** List the controllers the type's traits add beside its own. */
    traitControllers(): readonly ObjectController[] {
        return this.traits.flatMap(
            ({ trait, options }) => trait.controllers?.(options, this) ?? [],
        );
    }

    /** List the capabilities the type's traits and principal fields need. */
    capabilities(): readonly TraitCapability[] {
        // ask the traits, then members for a principal field
        const asked = this.traits.flatMap(
            ({ trait, options }) => trait.capabilities?.(options) ?? [],
        );
        const isTakingPrincipals = Object.values(this.fields).some(
            (field) => field.valueType.kind === "person",
        );

        return isTakingPrincipals ? [...asked, MEMBERS_CAPABILITY] : asked;
    }

    /** How the objects are deleted, archived, expired, suspended and templated. */
    get lifecycle(): ObjectLifecycle<Configuration["permissions"]> {
        this.#lifecycle ??= new ObjectLifecycle(this.declared, this.finalizers, () => this.table);

        return this.#lifecycle;
    }

    /** The fields a card shows beside the title: those declared, else the first properties. */
    get card(): readonly string[] {
        return this.presentation.card ?? this.properties.slice(0, CARD_FIELDS);
    }

    /** The fields people inspect and set on one object: those declared, else the visible ones. */
    get properties(): readonly string[] {
        // take the declared properties
        const { presentation, numbering } = this;
        if (presentation.properties !== undefined) {
            return presentation.properties.map((each) =>
                typeof each === "string" ? each : each.field,
            );
        }

        // leave out the heading: the presentation's own fields and the numbering
        const numbers =
            numbering === undefined
                ? []
                : ["number", ...(numbering.identifier === undefined ? [] : ["identifier"])];
        const heading = new Set([...Presentation.fields(presentation), ...numbers]);

        return Object.entries(this.fields)
            .filter(([name, field]) => !heading.has(name) && field.isShown)
            .map(([name]) => name);
    }

    /** The times of the objects, absent for a type that is not timed. */
    get timed(): Timed | undefined {
        const declared = this.declared.timed;

        return declared === undefined ? undefined : Timed.of(this, declared);
    }

    /** Read how an object ended: failed when a choice of it fails, else as its choices say. */
    outcome(row: JsonObject): Outcome | undefined {
        // read the outcome of each field's chosen value
        const outcomes = Object.entries(this.fields).flatMap(([name, field]) => {
            const value = row[name];
            const chosen = field.choices?.find((each) => each.value === value);

            return chosen?.outcome === undefined ? [] : [chosen.outcome];
        });

        return outcomes.includes("failure") ? "failure" : outcomes[0];
    }

    /** How the objects nest: under their parent, or under the one whose key a field holds. */
    get nesting(): ObjectNesting | undefined {
        // nest a tree under its parent, else by the first field holding a key
        const keyed = Object.entries(this.fields).find(
            ([, field]) => field.referenced !== undefined,
        );
        if (this.tree !== undefined) {
            return { id: "id", parent: "parent" };
        } else if (keyed !== undefined) {
            return { id: present(keyed[1].referenced, "the key"), parent: keyed[0] };
        }

        return undefined;
    }

    /** The displays a list of the objects offers, derived from its fields and traits. */
    get displays(): readonly ObjectDisplay[] {
        // derive from the type's properties
        const properties = new Set(this.properties);

        return ObjectDisplay.list({
            fields: Object.fromEntries(
                Object.entries(this.fields).filter(([name]) => properties.has(name)),
            ),
            hasCard:
                this.presentation.cover !== undefined ||
                (this.presentation.icon !== undefined && "field" in this.presentation.icon),
            hasBoard: (this.presentation.layouts ?? []).some(
                ({ display }) => display.kind === "board",
            ),
            isEvents: this.storage === "events",
            timed: this.timed,
        });
    }

    /** The declared layouts and a tree, or one layout per display that lists the objects. */
    get layouts(): readonly Layout[] {
        // add a tree to the declared layouts
        const { layouts } = this.presentation;
        if (layouts !== undefined) {
            const isTree = layouts.some((layout) => layout.children === "tree");

            return this.tree === undefined || isTree ? layouts : [...layouts, Layout.tree];
        }

        // derive one for each display that lists the objects
        const listed = this.displays.filter(({ kind }) => kind !== "chart");

        return listed.map((display) => ({
            name:
                display.kind === "calendar"
                    ? `${display.kind}-${Casing.kebab(display.by)}`
                    : display.kind,
            title: ObjectDisplay.titles[display.kind],
            children: "tree" as const,
            display,
        }));
    }

    /** The layout a list shows by default: the first declared, else the most telling derived. */
    get layout(): Layout {
        // take the first declared layout
        const [first] = this.presentation.layouts ?? [];
        if (first !== undefined) {
            return first;
        }

        // pick the most telling derived kind: a timeline when timed, a feed of events, else a table
        const kind =
            this.declared.timed !== undefined
                ? "timeline"
                : this.storage === "events"
                  ? "feed"
                  : "table";

        return present(
            this.layouts.find((layout) => layout.display.kind === kind),
            `the ${kind} layout of ${this.name}`,
        );
    }

    /** Narrow a list query to what a layout shows, in its group order, for each read to time. */
    narrow<Query extends { readonly where?: object; readonly orderBy?: object }>(
        layout: Layout,
        query: Query,
        context: ActionContext,
        window?: TimeScale,
    ): Query {
        // meet the layout's condition, show a tree's top objects or the asked children,
        //  and hide the finished objects the layout hides
        const bound =
            layout.where === undefined
                ? undefined
                : ActionContext.bindVariables(layout.where, () => context);
        const { tree } = this;
        const asked = Object.keys(query.where ?? {});
        const isParented =
            tree !== undefined && (asked.includes("parent") || asked.includes(tree.parent));
        const top =
            tree === undefined || (layout.children ?? "none") !== "none" || isParented
                ? []
                : [this.table[TABLE].compare(tree.parent, { isNull: true })];
        const unfinished =
            layout.completed === undefined || layout.completed === "all"
                ? []
                : this.unfinished(COMPLETED_WINDOWS[layout.completed]).map((each) =>
                      ActionContext.bindVariables(each, () => context),
                  );
        const conditions = [query.where, bound, ...top, ...unfinished].filter(
            (each) => each !== undefined,
        );
        const where = conditions.length <= 1 ? conditions[0] : { AND: conditions };

        // order by its groups, then by its own order, else by the type's
        const groupOrder = Object.fromEntries(Layout.values(layout).map((by) => [by, "asc"]));
        const own = { ...layout.orderBy, ...query.orderBy };
        const orderBy = { ...groupOrder, ...(Object.keys(own).length === 0 ? this.order : own) };
        const ordered = {
            ...query,
            ...(where === undefined ? {} : { where }),
            ...(Object.keys(orderBy).length === 0 ? {} : { orderBy }),
        };

        return ObjectDisplay.query(layout.display, ordered, this, context.moment.timeZone, window);
    }

    /** Read the states a new object starts in by its values, none for one left initial or given. */
    starts(values: JsonObject, context: ActionContext): Readonly<Record<string, string>> {
        return Object.fromEntries(
            Object.entries(this.fields).flatMap(([name, field]) => {
                // take the first state whose condition the values meet
                const starts = values[name] === undefined ? (field.machine?.starts ?? {}) : {};
                const met = Object.entries(starts).find(([, where]) =>
                    ActionContext.matches(where, this, values, context),
                );

                return met === undefined ? [] : [[name, met[0]]];
            }),
        );
    }

    /** Read the times a write stamps on the state fields it moves, all of them on a creation. */
    stamps(
        changes: Readonly<Record<string, unknown>>,
        before: Readonly<Record<string, unknown>> | undefined,
        time: number,
    ): Readonly<Record<string, number>> {
        return Object.fromEntries(
            Object.entries(this.fields).flatMap(([name, field]) =>
                field.machine !== undefined &&
                (before === undefined ||
                    (Object.hasOwn(changes, name) && changes[name] !== before[name]))
                    ? [[StateMachine.changed(name), time]]
                    : [],
            ),
        );
    }

    /** The reference field whose object titles each object, such as a tagging's tag, else none. */
    get titledBy(): string | undefined {
        const { title } = this.presentation;

        return title !== undefined && this.fields[title]?.isObjectReference === true
            ? title
            : undefined;
    }

    /** The time field that titles an object without a title, such as a backup's, else none. */
    get titleTime(): string | undefined {
        const { reference } = this.presentation;

        return reference !== undefined && Presentable.isTime(this.fields, reference)
            ? reference
            : undefined;
    }

    /** Read the time people read an object by: its own, else its last edit, absent for neither. */
    time(row: JsonObject, moment: Moment): number | undefined {
        // read the start of an object that takes place
        const placed = this.timed;
        const { time } = this.presentation;
        if (time !== undefined && time === placed?.property) {
            return placed.period(row, moment)?.start;
        }

        // read the field, or the last edit
        const value = row[time ?? "updatedAt"];

        return typeof value === "number" ? value : undefined;
    }

    /** The text field of the title, absent for a title of another kind. */
    get #titleInput(): string | undefined {
        const { title } = this.presentation;
        const isText = title !== undefined && this.fields[title]?.valueType.kind === "text";

        return isText ? title : undefined;
    }

    /** The setter of the title, absent without one. */
    get rename(): Action | undefined {
        const title = this.#titleInput;

        return title === undefined ? undefined : this.derived.setters().get(title);
    }

    /** Read the object whose title a row shows, none for a row with a title of its own. */
    titleReference(row: JsonObject): ObjectReference | undefined {
        // refer to it by the title field, else by the reference standing in for a missing title
        const { titledBy, presentation } = this;
        const isTitled = Presentation.title(presentation, row, SOURCE_LOCALIZATION) !== undefined;
        const path = titledBy ?? (isTitled ? undefined : presentation.reference);
        if (path === undefined) {
            return undefined;
        }

        // read the field, and the members of its current kind
        const [name = "", member] = path.split(".");
        const value = row[name] ?? null;
        const members = JsonValue.isObject(value) ? value : {};
        const values =
            member === undefined ? [value, ...Object.values(members)] : [members[member]];

        // take the first that refers to an object
        const [found] = values.flatMap((each) => ObjectReference.safeParse(each).data ?? []);

        return found;
    }

    /** Check whether any of the objects' fields has a final state, such as a task's done status. */
    get isFinishable(): boolean {
        return Object.values(this.fields).some((field) => (field.machine?.final ?? []).length > 0);
    }

    /** Check whether any field of an object is in a final state, such as a done task's status. */
    isFinished(row: JsonObject): boolean {
        return Object.entries(this.fields).some(([name, field]) =>
            (field.machine?.final ?? []).some((state) => state === row[name]),
        );
    }

    /** Check whether any of the objects' fields has a state completing them, such as done. */
    get isCompletable(): boolean {
        return Object.values(this.fields).some((field) => field.machine?.completed !== undefined);
    }

    /** Check whether any field of an object is in its completed state, unlike a canceled task's. */
    isCompleted(row: JsonObject): boolean {
        return Object.entries(this.fields).some(
            ([name, field]) =>
                field.machine?.completed !== undefined && field.machine.completed === row[name],
        );
    }

    /** List the conditions leaving out objects in a final state, but those finished in a window. */
    unfinished(window: Duration | undefined): JsonCondition[] {
        return Object.entries(this.fields).flatMap(([name, field]): JsonCondition[] => {
            // leave out a field without final states
            const final = field.machine?.final ?? [];
            if (final.length === 0) {
                return [];
            }

            // leave out the final states, except those entered within the window
            const open = { [name]: { notIn: [...final] } };
            if (window === undefined) {
                return [open];
            }
            const recent = { [StateMachine.changed(name)]: { gte: now.minus(window) } };

            return [Condition.json({ OR: [open, recent] })];
        });
    }

    /** List the values a layout's field groups by in order, none for a reference or a subject. */
    groupValues(
        layout: Layout,
        by: string,
        properties: Readonly<Record<string, Field>> = {},
    ): readonly ChoiceValue[] | undefined {
        return this.grouping(layout, by, properties).field.choices?.map((choice) => choice.value);
    }

    /** Group rows by a layout's fields, outer first, each level ordered by its listing. */
    groups<Item extends JsonObject>(
        layout: Layout,
        rows: readonly Item[],
        listings: readonly ObjectGroupListing[],
        properties: Readonly<Record<string, Field>> = {},
    ): ObjectGroup<Item>[] {
        return this.#groupsAt(layout, rows, listings, properties, undefined);
    }

    /** Report whether a listing has the group of every row. */
    hasGroups(
        layout: Layout,
        by: string,
        rows: readonly JsonObject[],
        listing: readonly JsonObject[],
        properties: Readonly<Record<string, Field>> = {},
    ): boolean {
        // read the field and the listing's groups
        const grouping = this.grouping(layout, by, properties);
        const isPlain = !grouping.name.includes(".");
        const groups = new Set<unknown>(listing.map((each) => each["id"]));

        // find each row's group, none for a row without a value
        return rows.every((row) => {
            const value = ObjectType.#groupedValue(grouping, isPlain, row);

            return value === null || value === undefined || groups.has(value);
        });
    }

    /** Group rows by the layout's field after an outer group's, ordered by its listing. */
    #groupsAt<Item extends JsonObject>(
        layout: Layout,
        rows: readonly Item[],
        listings: readonly ObjectGroupListing[],
        properties: Readonly<Record<string, Field>>,
        outer: ObjectGroup<Item> | undefined,
    ): ObjectGroup<Item>[] {
        // read the field of the level, none past the layout's last one
        const level = outer?.chain.length ?? 0;
        const field = Layout.values(layout)[level];
        if (field === undefined) {
            return [];
        }
        const values = listings[level];

        // bucket the rows by their value in one pass, a reference's by its identifier
        const grouping = this.grouping(layout, field, properties);
        const isPlain = !grouping.name.includes(".");
        const buckets = new Map<unknown, Item[]>();
        for (const row of rows) {
            const value = ObjectType.#groupedValue(grouping, isPlain, row);
            const bucket = buckets.get(value);
            if (bucket === undefined) {
                buckets.set(value, [row]);
            } else {
                bucket.push(row);
            }
        }

        // sort the initials
        const strings = [...buckets.keys()].filter((value) => typeof value === "string");
        const own =
            grouping.by === "initial"
                ? strings.toSorted((left, right) => Initial.compare(left, right))
                : strings;

        // order by the listed values, else by the referenced objects, keeping each, else as found
        const objects = new Map(
            (values ?? []).flatMap((each) =>
                typeof each === "object"
                    ? [[schema.string().parse(each["id"]), each] as const]
                    : [],
            ),
        );
        const choices = (values ?? []).filter((each) => typeof each !== "object");
        const order = values === undefined ? own : objects.size > 0 ? [...objects.keys()] : choices;

        // put the rows without a listed value last
        const listing = new Set<unknown>(order);
        const rest: Item[] = [];
        for (const [value, bucket] of buckets) {
            if (!listing.has(value)) {
                for (const row of bucket) {
                    rest.push(row);
                }
            }
        }
        const groups = [
            ...order.map((value) => ({ value, rows: buckets.get(value) ?? [] })),
            ...(rest.length === 0 ? [] : [{ value: null, rows: rest }]),
        ];

        // leave out the empty groups the layout hides and empty archived ones
        const visible = groups.filter(
            (each) =>
                each.rows.length > 0 ||
                (each.value !== null &&
                    Layout.showsEmptyGroups(layout, level) &&
                    !grouping.field.isArchived(each.value)),
        );

        // group each group's rows by the next field
        return visible.map(
            ({ value, rows: members }) =>
                new ObjectGroup(
                    {
                        field,
                        value,
                        rows: members,
                        object: value === null ? undefined : objects.get(String(value)),
                        outer,
                    },
                    (group) => this.#groupsAt(layout, members, listings, properties, group),
                ),
        );
    }

    /** Read the values an object takes to show in a layout or group: the filter's and group's. */
    defaults(
        layout: Layout,
        context: ActionContext,
        group?: ObjectGroup,
        properties: Readonly<Record<string, Field>> = {},
    ): JsonObject {
        // take each field the layout's filter sets to one value, where it runs
        const { fields = {} } = this.declared.source;
        const where = layout.where === undefined ? undefined : Condition.json(layout.where);
        const fixed = Condition.conjuncts(where).flatMap((conjunct) =>
            Object.entries(conjunct).flatMap(([name, entry]): [string, JsonValue][] => {
                const value = fields[name]?.fixed(ActionContext.bindEntry(entry, context));

                return value === undefined ? [] : [[name, value]];
            }),
        );

        // then the value of the group's field and of each group around it
        const groupFields =
            group === undefined ? [] : this.#groupValues(layout, group, context, properties);

        return Object.fromEntries([...fixed, ...groupFields]);
    }

    /** Read whether an object reaches values that nothing manages and its states allow. */
    allows(row: JsonObject, values: JsonObject): boolean {
        // allow an unchanged value, else one nothing manages, by a move the machine allows
        return Object.entries(values).every(([name, value]) => {
            const machine = this.fields[name]?.machine;
            const from = row[name];

            if (canonicalize(value ?? null) === canonicalize(from ?? null)) {
                return true;
            } else if (!this.isChangeable(row, { field: name })) {
                return false;
            } else {
                return (
                    machine === undefined ||
                    (typeof from === "string" &&
                        typeof value === "string" &&
                        StateMachine.allows(machine, from, value))
                );
            }
        });
    }

    /** Report whether values place an object in a group. */
    isAssignable(layout: Layout, group: ObjectGroup, context: ActionContext): boolean {
        return this.#groupValues(layout, group, context, {}).length === group.chain.length;
    }

    /** Read the values of a group and its outer groups, as an object of the group stores them. */
    #groupValues(
        layout: Layout,
        group: ObjectGroup,
        context: ActionContext,
        properties: Readonly<Record<string, Field>>,
    ): [string, JsonValue][] {
        return group.chain.flatMap((each): [string, JsonValue][] => {
            // read the grouping
            const name = present(each.field, "the field the group groups by");
            const { field, by } = this.grouping(layout, name, properties);

            // take a group's value
            if (by === "value") {
                return [this.#groupValue(layout, each, properties)];
            }
            // skip an initial
            else if (by === "initial") {
                return [];
            }

            // take the day of a date's group
            const day = field.type === "date" ? Layout.day(by, each, context.moment) : undefined;

            return day === undefined ? [] : [[name, day]];
        });
    }

    /** Group an aggregate by the columns the table stores, a reference by each column of it. */
    stored(groupBy: readonly string[]): string[] {
        // read a reference by its stored parts and the row's own parts it shares
        const { composites } = this.table[TABLE];
        const columns = groupBy.flatMap((name) => {
            const composite = composites[name];

            return composite === undefined
                ? [name]
                : [...composite.columns, ...composite.sharedColumns];
        });

        return [...new Set(columns)];
    }

    /** Report whether a limit can count for each group: a few groups, each of declared values. */
    isLimitable(groupBy: readonly string[]): boolean {
        // count the groups of the enums' values, without end for any other field
        const { columns } = this.table[TABLE];
        const count = groupBy.reduce((product, name) => {
            const definition = columns[name]?.definition;
            const values = definition?.enumValues?.length ?? Infinity;

            return product * (values + (definition?.nullable === true ? 1 : 0));
        }, 1);

        return count <= MAX_LIMIT_GROUPS;
    }

    /** Read the columns with the type a field refers to, absent for a field of declared types. */
    typeColumns(name: string): { readonly packageId: string; readonly type: string } | undefined {
        // skip a value, and a reference that names its type
        const type = this.fields[name]?.valueType;
        if (type?.kind !== "object" || type.types !== "any") {
            return undefined;
        }

        // find the columns of both parts
        const { composites } = this.table[TABLE];
        const columnOf = (part: string) =>
            present(composites[name]?.column(part), `the ${part} column of '${name}'`);

        return { packageId: columnOf("packageId"), type: columnOf("type") };
    }

    /** Read a measured group's values as an object stores them, a reference from its columns. */
    composed(
        groupBy: readonly string[],
        group: Readonly<Record<string, Scalar>>,
    ): Record<string, JsonValue> {
        const { composites } = this.table[TABLE];

        return Object.fromEntries(
            groupBy.map((name) => {
                const composite = composites[name];

                return [
                    name,
                    composite === undefined ? (group[name] ?? null) : composite.read(group),
                ];
            }),
        );
    }

    /** Read the value a row groups under by a layout's field, an object by its identifier. */
    grouped(
        layout: Layout,
        by: string,
        row: JsonObject,
        properties: Readonly<Record<string, Field>> = {},
    ): unknown {
        // read the field the layout groups by, and the row's value of it
        const grouping = this.grouping(layout, by, properties);

        return ObjectType.#groupedValue(grouping, !grouping.name.includes("."), row);
    }

    /** Read one row's group key for an already resolved grouping field. */
    static #groupedValue(
        { field, name, by }: ReturnType<ObjectType["grouping"]>,
        isPlain: boolean,
        row: JsonObject,
    ): unknown {
        // read the row's value, avoiding path splitting for top-level fields
        const value = isPlain ? row[name] : JsonKey.read(row, name);

        // read a string's initial
        if (by === "initial") {
            return Initial.of(typeof value === "string" ? value : "");
        }
        // read the value as it is, else an object's identifier, refusing an object without one
        else if (!field.isObjectReference || value === null || value === undefined) {
            return value;
        }
        const id = ObjectType.#idOf(value);
        if (id === undefined) {
            throw new TypeError(
                `group value of '${name}' is invalid: ${JSON.stringify(value)} has no identifier`,
            );
        }

        return id;
    }

    /** Read the value of a group's field as an object of the group holds it. */
    #groupValue(
        layout: Layout,
        group: ObjectGroup,
        properties: Readonly<Record<string, Field>>,
    ): [string, JsonValue] {
        // read the grouping field, an object of the group, and the key a property path names
        const { field, name } = this.grouping(
            layout,
            present(group.field, "the field the group groups by"),
            properties,
        );
        const [member] = group.rows;
        const key = JsonKey.split(name);

        // a key of a JSON field, as its merge patch writes it
        if (key !== undefined) {
            const value = key.path.reduceRight<JsonValue>(
                (inner, each) => ({ [each]: inner }),
                group.value,
            );

            return [key.column, value];
        }
        // no value
        else if (group.value === null) {
            return [name, null];
        }
        // a person, whole, as an object of the group holds them
        else if (field.type === "subject") {
            return [name, present(member, "an object of the group")[name] ?? null];
        }
        // a reference, by the identifier the group has
        else if (field.isObjectReference) {
            return [name, { id: String(group.value) }];
        }
        // any other field
        else {
            return [name, group.value];
        }
    }

    /** Read the label of a field, of the attachments under their plural, or of a record time. */
    label(name: string): Message | string | undefined {
        return (
            this.field(name)?.label ??
            this.attachments.find(({ object }) => object.plural === name)?.label ??
            this.recordTimes().find((input) => input.name === name)?.label
        );
    }

    /** Read the icon of a field: its own, else its type's, absent for one without either. */
    fieldIcon(name: string): IconName | undefined {
        const field = this.field(name);

        return field === undefined ? undefined : iconOf(field);
    }

    /** The edition of the type's fields: one more with each conversion its author adds. */
    get edition(): number {
        return Edition.of(this.declared.convert ?? {});
    }

    /** Convert a revision's fields to the type's edition, dropping those it no longer declares. */
    upgradeRevision(
        session: Pick<Revision, "edition" | "fields" | "texts">,
    ): Pick<Revision, "fields" | "texts"> {
        // refuse a revision of a later edition
        const convert = this.declared.convert ?? {};
        const served = this.edition;
        if (session.edition > served) {
            throw ObjectError.of(
                "RELEASE_INVALID",
                `edition '${session.edition}' is invalid: a revision has it, but '${this.name}' is at edition '${served}'`,
            );
        }

        // take a revision of this edition as it is
        const steps = Edition.between(convert, session.edition, served);
        if (steps.length === 0) {
            return { fields: session.fields, texts: session.texts };
        }

        // convert the values before and after, keeping each declared field still changed
        const side = (key: "before" | "after") =>
            Expression.upgrade(
                convert,
                Object.fromEntries(
                    Object.entries(session.fields).map(([name, value]) => [name, value[key]]),
                ),
                session.edition,
                served,
            );
        const before = side("before");
        const after = side("after");
        const marks = this.recordedMarks.flatMap((mark) => {
            const value = session.fields[mark];

            return value === undefined ? [] : [[mark, value] as const];
        });
        const fields = Object.fromEntries([
            ...marks,
            ...Object.keys(this.fields).flatMap((name) => {
                const value = { before: before[name] ?? null, after: after[name] ?? null };
                const isChanged =
                    (name in before || name in after) &&
                    canonicalize(value.before) !== canonicalize(value.after);

                return isChanged ? [[name, value] as const] : [];
            }),
        ]);

        // follow each edited text into the fields later editions compute from it
        const edited = new Set(session.texts);
        for (const [, assignments] of steps) {
            for (const [name, expression] of Object.entries(assignments)) {
                if ([...Expression.columns(expression)].some((column) => edited.has(column))) {
                    edited.add(name);
                }
            }
        }
        const texts = this.text.filter((name) => edited.has(name));

        return { fields, texts };
    }

    /** Write what revisions did to some objects as a line, null for an unknown number of them. */
    event(
        kind: "create" | "update" | "delete" | "archive" | "unarchive" | "revert" | "restore",
        count: number | null = 1,
    ): RevisionLine {
        const objects =
            count === null ? { ...this.source.title, values: { count: 2 } } : this.amount(count);

        const message =
            kind === "restore"
                ? REVISION_MESSAGES.restored
                : present(KIND_MESSAGES[kind], `the ${kind} messages`).event;

        return { kind, message: { ...message, values: { objects } } };
    }

    /** Write a revision as lines: its creation, else each labeled field and property it changed. */
    lines(
        session: Pick<Revision, "kind" | "caller" | "edition" | "fields" | "texts" | "share">,
        properties: Readonly<Record<string, Field>>,
    ): [RevisionLine, ...RevisionLine[]] {
        // write a creation as the object's event, and a restore unless it moved it to the trash
        const isMoved = this.recordedMarks.some((mark) => Object.hasOwn(session.fields, mark));
        if (
            session.kind === "create" ||
            session.kind === "revert" ||
            (session.kind === "restore" && !isMoved)
        ) {
            return [this.event(session.kind)];
        }
        // write a share as its subject and roles
        else if (session.kind === "grant" || session.kind === "revoke") {
            const { subject, before, after } = present(
                session.share,
                `the share of a ${session.kind}`,
            );

            // write a role change from one role to another
            if (before !== null && after !== null) {
                const values = {
                    before: RevisionShare.term(before),
                    after: RevisionShare.term(after),
                };

                return [{ kind: "role", message: { ...REVISION_MESSAGES.role, values }, subject }];
            }
            const role = RevisionShare.term(present(after ?? before, "a share's role"));

            // write the caller's own share as joining or leaving
            if (Subject.same(subject, session.caller)) {
                const kind = session.kind === "grant" ? "joined" : "left";

                return [{ kind, message: { ...REVISION_MESSAGES[kind], values: { role } } }];
            }
            const message = { ...REVISION_MESSAGES[session.kind], values: { role } };

            return [{ kind: session.kind, message, subject }];
        }

        // write a revision of a later edition as an edit, whose fields this one lacks
        if (session.edition > this.edition) {
            return [this.event("update")];
        }

        // read the revision in the type's edition
        const upgraded = this.upgradeRevision(session);
        const isOverride = session.kind === "override";

        // write each labeled field it changed in the type's order, the field's label in the message
        const labeled = (message: Message, name: string) => {
            const label = this.label(name) ?? properties[name]?.label;

            return label === undefined
                ? undefined
                : { ...message, values: { ...message.values, field: label } };
        };
        const marks = new Set(this.recordedMarks);
        const isDeleted = !JsonValue.isEmpty(upgraded.fields["deletedAt"]?.after ?? null);
        const revised = new Set(propertyNames(upgraded.fields));
        const ordered = Object.keys(properties).filter((name) => revised.has(name));
        const names = new Set([...Object.keys(this.fields), ...ordered, ...revised]);
        const changed = [...names].flatMap((name): RevisionLine[] => {
            // skip a phase mark, which writes its own line
            if (marks.has(name)) {
                return [];
            }

            // skip a field the revision left as it was
            const value = fieldRevision(upgraded.fields, name);
            if (value === undefined) {
                return [];
            }
            const { before, after } = value;

            // skip a last value of a removed object
            if (isDeleted && JsonValue.isEmpty(after)) {
                return [];
            }

            // write an override
            if (isOverride) {
                const isText = this.text.includes(name);
                const { override, overrideText } = REVISION_MESSAGES;
                const message = labeled(isText ? overrideText : override, name);
                const line = { kind: "override" as const, field: name };
                if (message === undefined) {
                    return [];
                }

                return isText ? [{ ...line, message }] : [{ ...line, message, before, after }];
            }
            const kind = JsonValue.isEmpty(before)
                ? ("set" as const)
                : JsonValue.isEmpty(after)
                  ? ("cleared" as const)
                  : ("changed" as const);
            // take the field's own line, else the shared one
            const own = this.fields[name]?.revisions?.[kind];
            const message = labeled(own ?? REVISION_MESSAGES[kind], name);

            return message === undefined ? [] : [{ kind, message, field: name, before, after }];
        });
        const edited = upgraded.texts.flatMap((name) => {
            const message = labeled(REVISION_MESSAGES.edited, name);

            return message === undefined ? [] : [{ kind: "edited" as const, message, field: name }];
        });

        // write each phase mark it set or cleared as its verb's event, such as "moved page to trash"
        const phases = [...marks].flatMap((mark) => {
            // skip a mark the revision left as it was
            const value = fieldRevision(upgraded.fields, mark);
            if (value === undefined) {
                return [];
            }

            // write the change of the phase, a deletion of a trashable object as a move
            const phase = present(PHASE_CHANGES[mark], `the changes of mark '${mark}'`);
            const kind = JsonValue.isEmpty(value.after) ? phase.clear : phase.set;
            const isTrashed = kind === "delete" && this.lifecycle.trashable !== undefined;
            const read = isTrashed ? "trash" : kind;
            const messages = present(KIND_MESSAGES[read], `the ${read} messages`);
            const message = { ...messages.event, values: { objects: this.amount(1) } };

            return [{ kind, message }];
        });

        // describe a revision without labeled fields
        const [head, ...tail]: RevisionLine[] = [...phases, ...changed, ...edited];
        if (head !== undefined) {
            return [head, ...tail];
        } else if (isOverride) {
            const message = {
                ...REVISION_MESSAGES.overrideText,
                values: { field: this.amount(1) },
            };

            return [{ kind: "override", message }];
        }

        return [this.event("update")];
    }

    /** Render a revision line as plain text, a structure's change as an edit of its field. */
    render(
        line: RevisionLine,
        properties: Readonly<Record<string, Field>>,
        localization: Localization,
        title: (subject: Subject) => string,
    ): string {
        // write a share with its subject's title
        if ("subject" in line) {
            const subject = title(line.subject);

            return localization.render({
                ...line.message,
                values: { ...line.message.values, subject },
            });
        }
        // write a line without values as is
        else if (!("before" in line)) {
            return localization.render(line.message);
        }

        // write a structure's change as an edit of the field
        const type = this.valueType(line.field, properties);
        if (!ValueType.isScalar(type)) {
            const plain =
                line.kind === "override"
                    ? REVISION_MESSAGES.overrideText
                    : REVISION_MESSAGES.edited;
            const message: Message = { ...plain, values: line.message.values };

            return localization.render(message);
        }

        // write each value the line has
        const values = Object.entries({ before: line.before, after: line.after })
            .filter(([, value]) => value !== null)
            .map(([name, value]) => [name, ValueType.plain(type, value, localization)] as const);

        return localization.render({
            ...line.message,
            values: { ...line.message.values, ...Object.fromEntries(values) },
        });
    }

    /** List the times the type's records store, such as `createdAt`, and `deletedAt` in a trash. */
    recordTimes(): readonly ActionInput[] {
        // store no record times for events, and the deletion's for a trash
        if (this.storage === "events") {
            return [];
        } else if (this.lifecycle.trashable !== undefined) {
            return [...RECORD_TIMES, DELETED_TIME];
        } else {
            return RECORD_TIMES;
        }
    }

    /** Check whether a column is a time the type's records store, such as `createdAt`. */
    isRecordTime(name: string): boolean {
        return this.recordTimes().some((input) => input.name === name);
    }

    /** Read what a field's, a property's or a column's values are, by its name. */
    valueType(name: string, properties: Readonly<Record<string, Field>> = {}): ValueType {
        // refuse a value rollup: RelationGraph types it
        const field = this.field(name, properties);
        const rollup = this.rollups[name];
        if (rollup?.kind === "rollup" && VALUE_ROLLUPS.has(rollup.function)) {
            throw ObjectError.of(
                "OBJECT_INVALID",
                `field '${name}' of '${this.name}' is invalid: RelationGraph.valueType types its value`,
            );
        }
        // read a field's own type
        else if (field !== undefined) {
            const { valueType } = field;
            const { timed: times } = this;

            return valueType.kind === "variant" &&
                times?.field === name &&
                times.isWhole(valueType.kinds)
                ? { ...valueType, times }
                : valueType;
        }
        // read an event's time to the millisecond
        else if (this.storage === "events" && name === "time") {
            return { kind: "time", unit: "microsecond", precision: "millisecond" };
        }
        // read a record's times to the minute
        else if (this.isRecordTime(name)) {
            return { kind: "time", unit: "millisecond", precision: "minute" };
        }
        // read a relation, or a reference a mapped table reads over its columns, as objects
        else if (
            Object.hasOwn(this.mapping.relations, name) ||
            Object.hasOwn(this.table[TABLE].composites, name)
        ) {
            return { kind: "object", types: "any" };
        }

        // read any other column by its kind: text, a number, else any JSON
        const kind = this.table[TABLE].column(name).definition.kind;

        return kind === "text"
            ? { kind: "text", form: "plain" }
            : kind === "integer" || kind === "real"
              ? { kind: "number" }
              : ValueType.any;
    }

    /**
     * Read a row's value by its name, path or column, null as absent, an object as its reference.
     *
     * A preset's name reads the choice the row matches.
     */
    value(row: JsonObject, name: string): JsonValue | undefined {
        // read a preset's choice
        const preset = this.presets.get(name);
        if (preset !== undefined) {
            return preset.choice(row);
        }

        // read a struct's member by its column
        if (this.fields[name] === undefined && this.leaves[name] !== undefined) {
            const { composites } = this.table[TABLE];
            const [owner = name] = this.table[TABLE].names([name]);
            const path = present(composites[owner]?.locate(name), `the member in '${name}'`);

            return JsonKey.read(row, `${owner}.${path}`) ?? undefined;
        }

        // read the value at the path
        const value = name
            .split(".")
            .reduce<JsonValue | undefined>(
                (found, key) =>
                    found !== undefined && JsonValue.isObject(found) ? found[key] : undefined,
                row,
            );

        // refer to the object of a reference, which a query may load in its place
        const target = this.fields[name]?.target;
        if (target !== undefined && value !== undefined && JsonValue.isObject(value)) {
            const { scope, id } = ObjectKey.parse(value);

            return target().reference(scope, id);
        }

        return value ?? undefined;
    }

    /** The presets people set several fields by, by name. */
    get presets(): ReadonlyMap<string, Preset> {
        return this.derived.presets();
    }

    /** Report whether a row has a value in a field: a state, or any other but the default. */
    hasValue(row: JsonObject, name: string): boolean {
        // leave out an absent or concealed value, and an empty text or list
        const value = this.value(row, name) ?? null;
        if (value === null || value === "" || (Array.isArray(value) && value.length === 0)) {
            return false;
        }

        // leave out a default such as no priority, but show every state
        const field = this.field(name);

        return field?.machine !== undefined || field?.initial?.value !== value;
    }

    /** Find a field by name: a declared one, a struct's member by its column, or a property's. */
    field(name: string, properties: Readonly<Record<string, Field>> = {}): Field | undefined {
        return this.fields[name] ?? this.leaves[name] ?? properties[name];
    }

    /** Find a filter by name, as `filters` lists it. */
    filter(
        this: ObjectType,
        name: string,
        properties: Readonly<Record<string, Field>>,
        relations: RelationGraph,
    ): FilterField | undefined {
        return this.filters(properties, relations).find((each) => each.input.name === name);
    }

    /** List the fields people filter the objects by, named by the columns conditions compare. */
    filters(
        this: ObjectType,
        properties: Readonly<Record<string, Field>>,
        relations: RelationGraph,
    ): FilterField[] {
        // take each labeled field and property, leaving text in chunks to search
        const filters = Object.entries({ ...this.fields, ...properties }).flatMap(([name, field]) =>
            field.label === undefined || field.type === "text"
                ? []
                : [new FilterField(this.#input(name, field, properties, relations))],
        );

        // lead with the type's properties in their order, the rest after as declared
        const rank = (filter: FilterField) => {
            const place = this.properties.indexOf(filter.input.name);

            return place === -1 ? this.properties.length : place;
        };
        const fields = filters.toSorted((one, other) => rank(one) - rank(other));

        // search the text of searchable objects
        const searched =
            this.search === undefined ? [] : [new FilterField(SEARCH_INPUT, [Comparison.search])];

        // compare when each was created and changed, which events do not store
        const times = RECORD_TIMES.filter(({ name }) => this.isRecordTime(name));

        return [
            ...fields,
            ...this.attachedFilters,
            ...times.map((time) => new FilterField(time)),
            ...searched,
        ];
    }

    /** The filters by the one other object each labeled attachment refers to, such as a tag. */
    get attachedFilters(): readonly FilterField[] {
        return this.attachedReferences.map(
            (reference) =>
                new FilterField(ObjectType.#attachedInput(reference, false), [
                    Comparison.through(reference.field),
                ]),
        );
    }

    /** List the one-click filters: what is overdue, who is missing, and what changed. */
    quickFilters(this: ObjectType): QuickFilter[] {
        // read the fields people inspect
        const properties = this.properties.flatMap((name) => {
            const field = this.fields[name];

            return field === undefined ? [] : [{ name, field }];
        });

        // find the dates and times that show as a danger, such as a due date in the past
        const overdue = properties.flatMap(({ name, field }) => {
            const danger = ObjectAppearance.tones(this, name)?.danger;

            return danger === undefined || (field.type !== "date" && field.type !== "time")
                ? []
                : [
                      new QuickFilter(
                          `${name}-overdue`,
                          t.context("option")`Overdue`,
                          "clock-alert",
                          danger,
                      ),
                  ];
        });

        // find the unfinished objects without a person
        const unfinished = Object.fromEntries(this.unfinished(undefined).flatMap(Object.entries));
        const missing = properties.flatMap(({ name, field }) =>
            field.none === undefined || field.valueType.kind !== "person"
                ? []
                : [
                      new QuickFilter(
                          `${name}-missing`,
                          Object.keys(unfinished).length === 0
                              ? field.none
                              : { ...UNFINISHED, values: { none: field.none } },
                          "circle-user-dashed",
                          { [name]: { isNull: true }, ...unfinished },
                      ),
                  ],
        );

        // find the objects changed this week
        const [within] = Comparison.of({ kind: "time", unit: "millisecond", precision: "minute" });
        const week = within?.write(["this-week"]);
        const changed =
            week === undefined || !this.isRecordTime("updatedAt")
                ? []
                : [
                      new QuickFilter(
                          "changed",
                          t.context("option")`Changed this week`,
                          "history",
                          {
                              updatedAt: week,
                          },
                      ),
                  ];

        return [...overdue, ...missing, ...changed];
    }

    /** List the fields people see and sort the objects by, named by the columns orders take. */
    sorts(
        this: ObjectType,
        properties: Readonly<Record<string, Field>>,
        relations: RelationGraph,
    ): ActionInput[] {
        // read the fields people see, and the number
        const { number } = this.numbering === undefined ? {} : this.fields;
        const seen = {
            ...this.#seenFields(properties),
            ...(number === undefined ? {} : { number }),
        };
        const fields = Object.entries(seen).flatMap(([name, field]) => {
            // order by stored values people read in that order, choices by number or in declared order
            if (field.label === undefined || field.type === "text") {
                return [];
            }
            const input = this.#input(name, field, properties, relations);
            const { type } = input;
            const isDeclared = this.table[TABLE].columns[name]?.definition.enumValues !== undefined;
            const isOrdered =
                type.kind === "text" ||
                type.kind === "number" ||
                type.kind === "time" ||
                type.kind === "date" ||
                (type.kind === "choice" &&
                    (isDeclared ||
                        type.choices.every((choice) => typeof choice.value === "number")));

            return isOrdered ? [input] : [];
        });

        // add the times of live records, as the trash alone orders by a deletion's
        const times = this.recordTimes().filter((time) => time !== DELETED_TIME);

        return [...fields, ...times];
    }

    /** List the fields people group the objects by, named as layouts group by them. */
    groupings(
        this: ObjectType,
        properties: Readonly<Record<string, Field>>,
        relations: RelationGraph,
    ): ActionInput[] {
        // build an input for each field that groups
        return Object.entries(this.#seenFields(properties)).flatMap(([name, field]) =>
            field.label === undefined || !field.isGrouping
                ? []
                : [this.#input(name, field, properties, relations)],
        );
    }

    /** Build a field's optional input through the relations. */
    #input(
        this: ObjectType,
        name: string,
        field: Field,
        properties: Readonly<Record<string, Field>>,
        relations: RelationGraph,
    ): ActionInput {
        return field.actionInput(name, "optional", relations.valueType(this, name, properties));
    }

    /** List the fields referring to objects of other types, by name, each with that type. */
    references(this: ObjectType): { readonly name: string; readonly target: ObjectType }[] {
        return Object.entries(this.leaves).flatMap(([name, field]) => {
            const target = field.target?.();

            return target === undefined || field.type !== "reference" ? [] : [{ name, target }];
        });
    }

    /** The labeled attachments that refer to one other object, such as a task's taggings. */
    get attachedReferences(): readonly AttachedReference[] {
        return this.attachments.flatMap((attachment) => {
            const [reference, ...others] = attachment.object.references();
            const isOne = reference !== undefined && others.length === 0;

            return attachment.label === undefined || !isOne
                ? []
                : [{ attachment, field: reference.name, target: reference.target }];
        });
    }

    /** Report whether the objects nest in a type: under it, or under any type. */
    nestsIn(this: ObjectType, parent: ObjectType): boolean {
        const nesting = this.parent;

        return nesting !== undefined && (nesting.object === "any" || nesting.object.same(parent));
    }

    /** Whether the objects can be saved as templates. */
    get isTemplated(): boolean {
        return this.declared.templated !== undefined;
    }

    /** Whether the objects take a copy method, which also copies them with their parent. */
    get isCopyable(): boolean {
        return Object.values(this.methods).some((method) => method.kind === "copy");
    }

    /** Build the reference to a parent of a type, as the objects' parent field takes it. */
    parentOf(
        parent: ObjectType,
        id: string,
    ): { readonly packageId: PackageId; readonly type: string; readonly id: string } {
        return { packageId: parent.policy.definition.packageId, type: parent.name, id };
    }

    /** Reference the parent of a row, undefined for a type without one or a row at the top. */
    parentReference(row: Readonly<Record<string, unknown>>): ObjectReference | undefined {
        return this.parent === undefined
            ? undefined
            : (ObjectReference.nullable().parse(row["parent"]) ?? undefined);
    }

    /** Read the own, shown and custom fields, which layouts group and sort by. */
    #seenFields(properties: Readonly<Record<string, Field>>): Readonly<Record<string, Field>> {
        const { fields = {} } = this.declared.source;
        const shown = this.properties.flatMap((name) => {
            const field = this.fields[name];

            return field === undefined ? [] : [[name, field] as const];
        });

        return { ...fields, ...Object.fromEntries(shown), ...properties };
    }

    /** Group a layout as its display draws, as it is where the display draws its groups. */
    fit(this: ObjectType, layout: Layout): Layout {
        // read what the display groups by
        const { display, groupBy = [] } = layout;
        const isChart = display.kind === "chart";
        const grouping =
            display.kind === "board"
                ? "value"
                : isChart
                  ? ObjectChartForm.groupings[display.form]
                  : undefined;
        const period = Layout.period(layout);
        const values = groupBy.filter(({ by }) => by === "value");
        const fields = Object.entries(this.#seenFields({})).filter(
            ([, field]) => field.label !== undefined,
        );

        // group by the values there are, else by an ordered field, else by the first one
        const isBar = isChart && display.form === "bar";
        if (
            (grouping === "value" && (period !== undefined || values.length === 0)) ||
            (isBar && groupBy.length === 0)
        ) {
            const groups = fields.filter(([, field]) => field.isGrouping);
            const [name] = groups.find(([, field]) => field.isOrdered) ?? groups[0] ?? [];
            const first = name === undefined ? [] : [{ field: name, by: "value" as const }];

            return Layout.parse({ ...layout, groupBy: values.length > 0 ? values : first });
        }

        // group by the creation, else by the first time, split by the first value
        if (grouping === "period" && period === undefined) {
            const time = this.isRecordTime("createdAt")
                ? (["createdAt", RECORD_TIME] as const)
                : fields.find(([, { type }]) => type === "time" || type === "date");
            const [name, field] = present(time, `a time of ${this.name}`);

            return Layout.parse({
                ...layout,
                groupBy: [{ field: name, by: "relative" }, ...values.slice(0, 1)],
                orderBy: { [name]: field.type === "time" ? "desc" : "asc" },
            });
        }

        // sort a chart by its time, and leave out a time other displays do not sort by
        const isSorted = Layout.isPeriodSorted(layout);
        if (period === undefined) {
            return Layout.parse(layout);
        } else if (isChart) {
            return Layout.parse(
                isSorted ? layout : { ...layout, orderBy: { [period.field]: "desc" } },
            );
        } else {
            return Layout.parse({ ...layout, groupBy: isSorted ? [period] : values });
        }
    }

    /** Read a field a layout groups by, refusing one that groups nothing. */
    grouping(
        layout: Layout,
        name: string,
        properties: Readonly<Record<string, Field>> = {},
    ): {
        readonly field: Field;
        readonly name: string;
        readonly by: "value" | "initial" | Period;
    } {
        // require a time or date
        const period = Layout.period(layout);
        if (period?.field === name) {
            const time = this.isRecordTime(name) ? RECORD_TIME : this.#seenFields(properties)[name];
            if (time?.type !== "time" && time?.type !== "date") {
                throw ObjectError.of(
                    "DECLARATION_BROKEN",
                    `layout '${layout.name}' groups '${name}' by '${period.by}', which is not a time or a date`,
                );
            }

            return { field: time, name, by: period.by };
        }

        // require a field or a property that groups objects by its value
        const field = { ...this.fields, ...properties }[name];
        if (field?.isGrouping === true) {
            return { field, name, by: "value" };
        }
        // group a string by its initial, except on a board, which moves objects between groups
        else if (field?.type === "string" && layout.display.kind !== "board") {
            return { field, name, by: "initial" };
        }
        // refuse any other field
        else {
            throw ObjectError.of(
                "DECLARATION_BROKEN",
                `layout '${layout.name}' groups by '${name}', which is not an enum, state, integer with choices, subject, reference to ordered objects, or a string off a board`,
            );
        }
    }

    /** The columns of a tree of this object type, absent unless it nests in itself. */
    get tree(): TreeColumns | undefined {
        return this.table[TABLE].tree;
    }

    /** The name the type is served, routed and audited under: its name in camel case. */
    get key(): string {
        return Casing.camel(this.name);
    }

    /** Reference one object in its scope. */
    reference<Id extends string>(
        scope: string,
        id: Id,
    ): ObjectReference & { readonly id: BrandedId<Id> } {
        return this.policy.reference(scope, id);
    }

    /** Reference the object whose page shows a row: an extension's host, else its own. */
    page(row: ObjectRow): ObjectReference {
        return this.isExtension
            ? ObjectReference.parse(row["parent"])
            : this.reference(row.scope, row.id);
    }

    /** Read the type's events under a cursor of the reading package, page by page, each once. */
    cursor(
        name: string,
        read: CursorRead,
        options: CursorOptions,
    ): (store: ObjectStore) => ObjectCursor {
        return (store) => new ObjectCursor(store, this, name, read, options);
    }

    /** Decide whether a value is an object type. */
    static is(value: unknown): value is ObjectType {
        return value instanceof ObjectType;
    }

    /** The package-qualified type of the objects, as access refers to it. */
    get typeReference(): ObjectTypeReference {
        // read the represented policy's package, else the type's own
        const { represents } = this.declared;

        return { packageId: represents?.package.id ?? this.package.id, type: this.name };
    }

    /** The title of one object of the type, as inputs of its objects read. */
    get title(): Message {
        return { ...this.declared.title, values: { count: 1 } };
    }

    /** Whether an identifier identifies one of the type's objects. */
    identifies(id: string): boolean {
        return this.idSchema.safeParse(id).success;
    }

    /** Generate an object's identifier from an environment. */
    generateId(environment: UuidEnvironment): Identifier<Configuration["identity"]> {
        return Identifier.create(this.identity, environment);
    }

    /** Generate the identifiers a creation's input lacks, so a repeat creates the same objects. */
    generateIds(method: string, input: JsonObject, environment: UuidEnvironment): JsonObject {
        // leave a type that derives them from the input
        const { kind } = this.method(method);
        const identify = (item: JsonObject) => ({ id: this.generateId(environment), ...item });
        if (this.declared.identify !== undefined) {
            return input;
        }
        // identify the object of a creation
        else if (kind === "create") {
            return identify(input);
        }
        // identify each object of a bulk creation
        else if (kind === "createMany") {
            const items = schema.jsonObject().array().parse(input["items"]);

            return { ...input, items: items.map(identify) };
        }
        // leave any other call
        else {
            return input;
        }
    }

    /** Assign a created object its identifier, from its input when the type derives it. */
    async assignId(
        input: JsonObject,
        scope: string,
        environment: UuidEnvironment & { readonly crypto: DigestCrypto },
    ): Promise<Identifier<Configuration["identity"]>> {
        const { identify } = this.declared;

        return identify === undefined
            ? this.generateId(environment)
            : this.identifier(await identify(input, scope, environment.crypto));
    }

    /** Derive an object's identifier from its key within a namespace, the same everywhere. */
    derive(
        within: string,
        key: string,
        crypto: DigestCrypto,
    ): Promise<Identifier<Configuration["identity"]>> {
        const { packageId } = this.typeReference;

        return Identifier.hash(
            this.identity,
            DERIVED_NAMESPACE,
            `${packageId}/${this.name}/${within}/${key}`,
            crypto,
        );
    }

    /** Read an identifier of the type's identity. */
    identifier(id: string): Identifier<Configuration["identity"]> {
        return schema.identifier(this.identity).parse(id);
    }

    /** The SQL name of the type's table. */
    get sqlName(): string {
        return this.table[TABLE].sqlName;
    }

    /** Decide whether another type shares this one's table, such as another build's copy. */
    same(other: ObjectType | "any" | undefined): boolean {
        return (
            other === this ||
            (other instanceof ObjectType &&
                other.name === this.name &&
                other.package.id === this.package.id)
        );
    }

    /** Decide whether the type copies a declared one, sharing its table, methods and policy. */
    isCopyOf<Type extends ObjectType>(declared: Type): this is Type {
        return this.table === declared.table;
    }

    /** Read the conversions of a method's input: its own, and those of the type's rows in it. */
    conversions(name: string): Pick<ProcedureMetadata, "convert" | "rows"> {
        const method = this.method(name);
        const { convert } = this.declared;

        return {
            ...(method.convert === undefined ? {} : { convert: method.convert }),
            ...(convert === undefined ? {} : { rows: { convert, in: Method.rows(method) } }),
        };
    }

    /** Read the edition of a method's input. */
    inputEdition(name: string): number {
        return ProcedureMetadata.edition(this.conversions(name));
    }

    /** Report whether the type declares a method, whose name a call from elsewhere may give. */
    hasMethod(name: string): boolean {
        return Object.hasOwn(this.methods, name);
    }

    /** Read a declared method by name, refusing a name the type does not declare. */
    method(name: string): Method {
        const declared = this.hasMethod(name) ? ObjectType.#methodsOf(this)[name] : undefined;
        if (declared === undefined) {
            throw new TypeError(`object '${this.name}' has no method '${name}'`);
        }

        return declared;
    }

    /** Reference one of the object's declared permissions. */
    permission<Self extends ObjectType>(this: Self, name: PermissionOf<Self>): Permission {
        if (!this.permissions.includes(name)) {
            throw new TypeError(`object '${this.name}' has no permission '${name}'`);
        }

        return this.policy.permission(name);
    }

    /** Report whether a method has an input a person fills. */
    hasInput(this: ObjectType, method: string, input: string): boolean {
        return this.#inputNames(method).includes(input);
    }

    /** List the names of the inputs a method takes from a person. */
    #inputNames(this: ObjectType, method: string): string[] {
        // leave out the target, the scope, what calls fill, and a reference's further columns
        const route = this.route.field;
        const left = new Set([
            ...FILLED_FIELDS,
            TARGET_FIELD,
            ...(route === undefined ? [] : [route]),
        ]);

        // read them from the method's input shape, each variant's fields for a union
        const { shape } = InputSchema.fields(this.input(method));

        return Object.keys(shape).filter((name) => !left.has(name));
    }

    /** List the inputs a method takes from a person, a reference's columns as one. */
    inputs(this: ObjectType, method: string): ActionInput[] {
        // reuse inputs once derived for this method
        const existing = this.#inputs.get(method);
        if (existing !== undefined) {
            return [...existing];
        }

        // read the method's input shape, each variant's fields for a union
        const { shape } = InputSchema.fields(this.input(method));
        const { kind, key, inputFields = {} } = this.method(method);
        const written = WRITING_KINDS.has(kind) || key !== undefined ? this.fields : {};
        const fields = { ...written, ...inputFields };

        // read an input for the objects each labeled attachment points to
        const attached = new Map(
            this.attachedReferences.map((reference) => [
                reference.attachment.object.plural,
                ObjectType.#attachedInput(reference, true),
            ]),
        );

        // map each remaining property to its action input and store the result
        const inputs = this.#inputNames(method).map((name) => {
            // take the input of the field it writes, a creation's template, else its schema
            const field = fields[name];
            // leave copied values, places and moved fields to the method
            const isLeft =
                kind === "copy" ||
                Orderable.inputs.includes(name) ||
                (kind === "move" && field !== undefined && name !== "parent");
            const property = shape[name];
            const isRequired = property !== undefined && !schema.isOptional(property);
            const presence = isRequired ? "required" : isLeft ? "default" : "optional";
            // take a creation's template as the trait does
            if (
                name === "template" &&
                kind === "create" &&
                this.lifecycle.templated !== undefined
            ) {
                return Templated.input(this, presence);
            }
            // take the objects a creation's attachments point to
            else if (kind === "create" && attached.has(name)) {
                return present(attached.get(name), `the attachments of '${name}'`);
            }
            // take a merge's duplicate and its fields as the trait does
            else if (method === "merge" && this.declared.mergeable !== undefined) {
                return name === "take" ? Merge.fields() : Merge.input(this);
            }
            // take another input by its schema, a place input labeled as the trait does
            else if (field === undefined) {
                const declared = present(property, `the schema of input '${name}'`);
                const document = toJsonSchema(schema.object({ [name]: declared }));
                const propertySchema = present(
                    document.properties?.[name],
                    `the schema of input '${name}'`,
                );
                const described = ActionInput.ofProperty(
                    name,
                    JsonValue.object(propertySchema),
                    JsonValue.object(document),
                    presence,
                );
                const isReference = JsonValue.object(propertySchema)["type"] === "object";
                const taken = ObjectType.#targetInput(
                    described,
                    StackTarget.of(declared),
                    isReference,
                );
                const label = Orderable.labels[name];

                return label === undefined ? taken : taken.labeled(label);
            }

            // give a field's initial value as the default of a creation, except a place input
            const isOwn = this.fields[name] === field;
            const type = isOwn ? this.valueType(name) : field.valueType;
            const read = field.actionInput(field.relationAt(name), presence, type);

            // take only parents the person may add to
            const isPlaced = name === "parent" && (kind === "create" || kind === "move");
            const add = isPlaced ? this.parent?.add : undefined;
            const taken = add === undefined ? read : read.narrow({ permission: add });

            return kind === "create" && !isLeft ? taken : taken.withoutDefault();
        });
        this.#inputs.set(method, inputs);

        return [...inputs];
    }

    /** Read how an object of the type looks from its row: its title in a locale, icon and color. */
    appearance(
        this: ObjectType,
        row: JsonObject,
        context: ActionContext,
        localization: Localization,
    ): ObjectAppearance {
        return ObjectAppearance.of(this, row, context, localization);
    }

    /** Report whether an object is unread, by the condition its type declares. */
    isUnread(this: ObjectType, row: JsonObject, context: ActionContext): boolean {
        const { unread } = this.presentation;

        return unread !== undefined && ActionContext.matches(unread.when, this, row, context);
    }

    /** Write a condition on the type's objects as JSON. */
    condition(where: Parameters<typeof Condition.json>[0]): JsonCondition {
        return Condition.json(where);
    }

    /** Build the call of an action on the type from its inputs and its template. */
    actionCall(
        this: ObjectType,
        name: string,
        inputs: ActionInputs,
        template: ActionTemplate,
    ): ActionCall {
        return ActionCall.prepared(name, inputs, template);
    }

    /** Prepare an action's call of a method, its values variables where it reads them. */
    prepare<Self extends ObjectType, Name extends MethodName<Self>>(
        this: Self,
        method: Name,
        input: VariableInput<CallInput<Self, Name>>,
    ): ActionTemplate {
        return { object: this, method, input };
    }

    /** Build the variable an action's call reads an object of the type by. */
    variable(this: ObjectType, name: string): Variable {
        // read each field of the object's record
        const fields = new Map(
            this.table[TABLE].fields.map((field) => [field, new Variable(`${name}.${field}`)]),
        );
        if (PREPARE in this.table[TABLE].columns) {
            throw new TypeError(
                `field '${PREPARE}' of '${this.name}' is invalid: actions prepare their calls by that name`,
            );
        }
        const prepare = (
            method: string,
            input: Readonly<Record<string, unknown>>,
        ): ActionTemplate => ({
            object: this,
            method,
            input,
            target: name,
        });

        return Object.assign(new Variable(name), {
            ...Object.fromEntries<Variable>(fields),
            [PREPARE]: prepare,
        });
    }

    /** Find the method an action runs on an object: its call's, else the one it has the name of. */
    methodOf(this: ObjectType, { name, call, target }: Action): Method | undefined {
        // read the method of a call on the type's objects
        if (call !== undefined) {
            return this.same(call.object) && call.target !== undefined
                ? this.method(call.method)
                : undefined;
        }

        // else find the object's method with the action's name, for an action on the type's objects
        const types = target?.type.kind === "object" ? target.type.types : "any";
        const isOwn = types !== "any" && types.some((type) => this.isTypeOf(type));
        const method = Object.keys(this.methods).find((each) => Action.nameOf(this, each) === name);
        const named = isOwn && method !== undefined ? this.method(method) : undefined;

        return named?.target === "scope" ? undefined : named;
    }

    /** Find the action of a reference, absent for another type's. */
    actionOf(reference: DeclarationReference): Action | undefined {
        return this.derived.actions().get(DeclarationReference.key(reference));
    }

    /** List the main ones among some actions, in the order of the type. */
    mainActions(
        this: ObjectType,
        listed: readonly Action[],
        { setters = 0 }: MainActionsOptions = {},
    ): Action[] {
        // take the declared order or the default one
        const methods = Object.keys(this.methods);
        const byKind = (...kinds: readonly MethodKind[]) =>
            kinds.flatMap((kind) => methods.filter((name) => this.method(name).kind === kind));
        const names = this.declared.actions ?? [...byKind("transition"), "tagging.create"];

        // find the setters of shared properties
        const byName = new Map(listed.map((action) => [action.name, action]));
        const set = this.properties
            .filter((name) => this.isSettable(name) && this.fields[name]?.isPersonal !== true)
            .map((name) => this.setter(name).name)
            .filter((name) => byName.has(name))
            .slice(0, setters);

        // list archive and delete last
        const ranked = new Set([
            ...names.map((name) => Action.nameOf(this, name)),
            ...set,
            ...byKind("archive", "unarchive", "restore", "delete").map((name) =>
                Action.nameOf(this, name),
            ),
        ]);

        return [...ranked].flatMap((name) => byName.get(name) ?? []);
    }

    /** Find a main action's name that no action has. */
    unknownAction(this: ObjectType, declared: readonly Action[]): string | undefined {
        const known = new Set(
            [...declared, ...this.derived.actions().values()].map((action) => action.name),
        );

        return this.declared.actions?.find((name) => !known.has(Action.nameOf(this, name)));
    }

    /** List the actions on some rows: the declared calls applying, then one per titled method. */
    actions(
        this: ObjectType,
        rows: readonly JsonObject[],
        declared: readonly Action[],
        context: ActionContext,
    ): Action[] {
        // take the declared calls applying to every row, without setters
        const setters = new Set(
            this.setters().map(({ reference }) => DeclarationReference.key(reference)),
        );
        const known = declared.filter(
            ({ reference }) => !setters.has(DeclarationReference.key(reference)),
        );
        const own = known.filter(
            (action) =>
                action.call !== undefined &&
                this.same(action.call.object) &&
                action.call.target !== undefined &&
                rows.every((row) => action.applies(row, context)),
        );

        // derive an action per titled method
        const named = new Set(known.map((action) => action.name));
        const isCovered = (method: string) =>
            named.has(Action.nameOf(this, method)) ||
            known.some(
                ({ call }) =>
                    call?.isWhole === true && this.same(call.object) && call.method === method,
            );
        const updates = this.derived.setterMethods();
        const derived = [...this.derived.methodActions()].flatMap(([name, action]) =>
            isCovered(name) ||
            this.#isSetterCovered(name, updates) ||
            !rows.every((row) => this.#runsOn(name, row, context.moment.now))
                ? []
                : [action],
        );

        // derive the setters of picked inputs and of the title
        const set = [...this.settersOn(rows, context)].flatMap(([input, action]) => {
            // take each setter a menu offers
            const kind = this.setterInput(input, rows)?.type.kind;
            const field = this.fields[input];
            const icon = this.presets.get(input)?.definition.icon ?? field?.icon;
            const hasIcon = kind !== "choice" || icon !== undefined || field?.machine !== undefined;
            const isPicked = kind !== undefined && PICKED_KINDS.has(kind) && hasIcon;
            const isRename = kind !== undefined && action === this.rename && rows.length <= 1;
            const isOffered = !named.has(action.name) && (isPicked || isRename);

            return isOffered ? [action] : [];
        });

        // add an action per titled method of attachments, as declared where it is
        const attached = this.attachers()
            .filter(({ call }) => call?.object.method(call.method).isHidden !== true)
            .map((action) => known.find(({ name }) => name === action.name) ?? action);

        return [...own, ...derived, ...set, ...attached];
    }

    /** Report whether setters cover a method: an update or transition of fields with setters. */
    #isSetterCovered(
        this: ObjectType,
        name: string,
        setters: ReadonlyMap<string, string>,
    ): boolean {
        // hide a transition of a state field that has a setter
        const { kind } = this.method(name);
        if (kind === "transition") {
            const [field] = Object.entries(this.fields).find(
                ([, each]) => each.machine?.transitions[name] !== undefined,
            ) ?? [undefined];

            return field !== undefined && setters.has(field);
        }
        // hide an update whose labeled fields all have setters
        else if (kind === "update") {
            const fields = this.inputs(name).filter(
                (input) => this.#fieldOf(input.name) !== undefined,
            );
            const labeled = fields.filter(
                (input) => !input.isHidden && this.#fieldOf(input.name)?.label !== undefined,
            );

            return fields.length > 0 && labeled.every((input) => setters.has(input.name));
        }

        return false;
    }

    /** Build the action calling an attachment's titled method under each selected object. */
    #attaching(
        this: ObjectType,
        { object: attachment, input }: Attachment,
        name: string,
    ): Action | undefined {
        // take a titled method clients call on a host: a change taking it, or one its host finds
        const method = attachment.method(name);
        const isTaking = attachment.hasInput(name, input);
        const isUnder = (method.mutates && isTaking) || method.key?.includes(input) === true;
        const isClient = (method.visibility ?? "client") === "client";
        if (method.title === undefined || !isClient || !isUnder) {
            return undefined;
        }

        // take the selected objects as the parents, and every other input the method takes
        const parents = this.#parents();
        const call = new ActionCall(name, {
            object: attachment,
            method: name,
            read: () => {
                // add or remove under the parents
                const { inputs, template } =
                    method.kind === "delete"
                        ? this.#removing(attachment, name, input)
                        : this.#adding(attachment, name, input);

                return { inputs: [parents, ...inputs], template };
            },
            target: undefined,
            parent: this.plural,
        });

        // key the action under its host
        return new Action(
            this.package,
            {
                name: Action.nameOf(this, `${Casing.camel(attachment.name)}.${name}`),
                title: method.title,
                icon: Method.icon(method),
            },
            call,
        );
    }

    /** Build the input of the selected parents. */
    #parents(this: ObjectType): ActionInput {
        return new ActionInput({
            name: this.plural,
            label: this.title,
            presence: "required",
            type: {
                kind: "object",
                types: [this.typeReference],
                source: "selected",
                where: undefined,
                within: undefined,
                isSeveral: false,
                typesByChoice: undefined,
                under: undefined,
                initial: undefined,
                permission: undefined,
            },
        });
    }

    /** Read what adding an attachment under each selected object asks, the parent aside. */
    #adding(
        this: ObjectType,
        attachment: ObjectType,
        name: string,
        host: string,
    ): { readonly inputs: ActionInput[]; readonly template: Template } {
        // ask each input the method takes, narrowed to the types the attachment allows here
        const kinds = this.addable(attachment);
        const inputs = attachment.inputs(name).flatMap((input) => {
            // leave out the host
            if (input.name === host) {
                return [];
            }
            // offer the kinds people add, asking for none where there is one
            else if (input.name === KIND_FIELD && kinds !== undefined) {
                return kinds.length > 1 ? [input.choosing(kinds)] : [];
            }
            // narrow any other input
            else {
                const byKind = Object.fromEntries(
                    (kinds ?? []).flatMap(({ value }) => {
                        const each = this.narrowed(attachment, input.name, String(value));

                        return each === undefined ? [] : [[String(value), each]];
                    }),
                );
                const isSame = Object.keys(byKind).length === 0;
                const typesByChoice = isSame ? undefined : { input: KIND_FIELD, types: byKind };
                const types = this.narrowed(attachment, input.name);

                return [input.narrow({ types, typesByChoice })];
            }
        });
        const template = Template.of(
            Object.fromEntries(inputs.map((input) => [input.name, new Variable(input.name)])),
        );

        return { inputs, template };
    }

    /** Read what removing an attachment asks: one of those under the selected objects. */
    #removing(
        this: ObjectType,
        attachment: ObjectType,
        name: string,
        host: string,
    ): { readonly inputs: ActionInput[]; readonly template: Template } {
        // pick one of the attachments under the selected objects, by the type that titles it
        const { titledBy } = attachment;
        const target = titledBy === undefined ? undefined : attachment.fields[titledBy]?.target?.();
        const titling = target ?? attachment;
        const picked = new ActionInput({
            name: attachment.name,
            label: titling.title,
            presence: "required",
            type: {
                kind: "object",
                types: [attachment.typeReference],
                source: "picked",
                where: undefined,
                within: undefined,
                isSeveral: false,
                typesByChoice: undefined,
                under: host,
                initial: undefined,
                permission: undefined,
            },
        });

        // read each field the method finds it by, but its host, from the picked one
        const keys = (attachment.method(name).key ?? []).filter((key) => key !== host);
        const template = Template.of(
            Object.fromEntries(keys.map((key) => [key, new Variable(`${attachment.name}.${key}`)])),
        );

        return { inputs: [picked], template };
    }

    /** Read the action setting an input people set, refusing an input no update takes. */
    setter(this: ObjectType, input: string): Action {
        // refuse an input no update takes
        const action = this.derived.setters().get(input);
        if (action === undefined) {
            throw new TypeError(`field '${input}' of '${this.name}' is read-only`);
        }

        return action;
    }

    /** Build the action to read and restore a tracked object's earlier versions. */
    history(this: ObjectType): Action {
        // refuse a type that records no history
        if (!this.has(tracked)) {
            throw new TypeError(`object '${this.name}' records no history to show`);
        }

        return new Action(
            this.package,
            {
                name: Action.nameOf(this, "history"),
                title: t.context("action")`Version history`,
                icon: "rotate-ccw-clock",
                category: t.context("title")`Edit`,
                keybinding: "mod+alt+shift+h",
            },
            undefined,
            [ActionInput.of(this.name, current(this))],
        );
    }

    /** Build the action restoring an object to a point in its history, for tracked types only. */
    reverter(this: ObjectType): Action {
        // refuse a type that records no history
        if (!this.has(tracked)) {
            throw new TypeError(`object '${this.name}' records no history to restore`);
        }

        return new Action(
            this.package,
            {
                name: Action.nameOf(this, "revert"),
                title: t.context("action")`Restore this version`,
                icon: "clock-arrow-left",
            },
            ActionCall.of(this, "revert"),
        );
    }

    /** Read the method that takes a revision back, absent for one without. */
    inverse(this: ObjectType, session: Pick<Revision, "kind" | "fields">): string | undefined {
        // find a method by its kind
        const byKind = (kind: MethodKind) =>
            Object.keys(this.methods).find((name) => this.method(name).kind === kind);

        // move a created object to the trash, where the type has one
        if (session.kind === "create") {
            return this.lifecycle.trashable === undefined ? undefined : byKind("delete");
        }
        // leave a share to its own verbs, and a conflict as decided
        else if (session.kind !== "update" && session.kind !== "revert") {
            return undefined;
        }

        // take back a phase by the opposite method, else the revision's fields and texts
        const mark = this.recordedMarks.find((each) => session.fields[each] !== undefined);
        if (mark === undefined) {
            return this.isRevertible ? byKind("revert") : undefined;
        }
        const phase = present(PHASE_CHANGES[mark], `the changes of mark '${mark}'`);
        const isSet = !JsonValue.isEmpty(session.fields[mark]?.after ?? null);

        return byKind(isSet ? phase.clear : phase.set);
    }

    /** Whether anybody may revert the objects. */
    get isRevertible(): boolean {
        const permission = this.declared.tracked?.by;

        return (
            permission !== undefined && this.terms(permission).some(({ kind }) => kind !== "none")
        );
    }

    /** Build the action setting a property people define for the type, by its key and field. */
    propertySetter(this: ObjectType, key: string, field: Field): Action {
        // take the update clients call to set the properties
        const method = this.derived.propertyUpdate();
        if (method === undefined) {
            throw new TypeError(`object '${this.name}' has no update taking properties`);
        }

        // name it by the key, and title it by the property's label in the reader's language
        const name = Action.nameOf(this, `setProperty${Casing.pascal(key)}`);
        const title = t.context("action")`Change ${argument("field")}`;

        return new Action(
            this.package,
            {
                name,
                title: { ...title, values: { field: present(field.label, `property '${key}'`) } },
                icon: iconOf(field),
            },
            ActionCall.property(this, method, key, field),
        );
    }

    /** Read a method's message over some objects, declared or by kind or title. */
    message(this: ObjectType, name: string, which: MethodMessage, objects: Message): Message {
        // title it as declared, else by its kind, else as a change of one object
        const method = this.method(name);
        const change = t.context("action")`Change ${argument("type")}`;
        const title = method.title ??
            METHOD_TITLES[method.kind] ?? {
                ...change,
                values: { type: { ...this.source.title, values: { count: 1 } } },
            };
        if (which === "title") {
            return title;
        }

        // read the kind's message when untitled or of an outcome kind, else around the title
        const read = this.messageKind(name);
        const known =
            method.title === undefined || OUTCOME_KINDS.has(read)
                ? KIND_MESSAGES[read]?.[which]
                : undefined;

        // tell an untitled transition's success by the state it enters
        const state = method.title === undefined ? this.transition(name)?.to : undefined;
        const entered = which === "success" && state !== undefined ? { state } : undefined;
        const derived = entered === undefined ? known : STATE_SUCCESS;
        const message = method[which] ?? derived ?? TITLE_MESSAGES[which];

        return {
            ...message,
            values: { ...message.values, action: title, objects, ...entered },
        };
    }

    /** Whether a change's success reads as its own, its kind's or its state's sentence. */
    hasSuccess(this: ObjectType, name: string): boolean {
        return (
            this.method(name).success !== undefined ||
            this.transition(name) !== undefined ||
            KIND_MESSAGES[this.messageKind(name)] !== undefined
        );
    }

    /** Read the kind of a method's messages, a deletion by where its row goes. */
    messageKind(this: ObjectType, name: string): MessageKind {
        // read a deletion as a move to the trash, or as a removal its key undoes
        const { kind } = this.method(name);
        const isDeletion = kind === "delete";
        const read: MessageKind =
            isDeletion && this.lifecycle.trashable !== undefined
                ? "trash"
                : isDeletion && this.isRestorable(name)
                  ? "remove"
                  : kind;

        return KIND_ALIASES[read] ?? read;
    }

    /** Read the objects a change takes as people read them: "Task", "3 Tasks". */
    amount(this: ObjectType, count: number): Message {
        const amount = t`${plural(argument("count"), { one: "", other: "# " })}${argument("type")}`;

        return { ...amount, values: { count, type: { ...this.source.title, values: { count } } } };
    }

    /** Read why a list of the type's objects is empty: none yet, or none its filter matches. */
    empty(this: ObjectType, reason: keyof typeof EMPTY_MESSAGES): Message {
        const type = { ...this.source.title, values: { count: 0 } };

        return { ...EMPTY_MESSAGES[reason], values: { type } };
    }

    /** Read one object a change takes by its title, in quotes: “Groceries”. */
    titled(this: ObjectType, title: string | Message): Message {
        return { ...t`\u201c${argument("title")}\u201d`, values: { title } };
    }

    /** Build the action creating an object, if the type has a titled creation clients call. */
    creation(this: ObjectType): Action | undefined {
        return this.#first("create");
    }

    /** Build the action editing a text field, or the first update taking all of some inputs. */
    updater(this: ObjectType, inputs: readonly string[]): Action | undefined {
        // edit a text field
        if (inputs.length === 1 && this.text.includes(nth(inputs, 0))) {
            return this.#action("edit", t.context("action")`Edit`);
        }

        // find the update taking every input
        const method = Object.keys(this.methods).find(
            (name) =>
                this.method(name).kind === "update" &&
                this.#isClientMethod(name) &&
                inputs.every((input) => this.hasInput(name, input)),
        );

        return method === undefined ? undefined : this.action(method);
    }

    /** Build the action moving objects to values of fields: the titled move, else an update. */
    movement(this: ObjectType, fields: readonly string[] = []): Action | undefined {
        const move = this.#first("move");

        return move === undefined && fields.length > 0 ? this.updater(fields) : move;
    }

    /** Build the action of the first titled method of a kind clients call, if the type has one. */
    #first(this: ObjectType, kind: Method["kind"]): Action | undefined {
        // take the first titled method of the kind clients call
        const name = Object.keys(this.methods).find((each) => {
            const method = this.method(each);
            const { title, visibility = "client" } = method;

            return method.kind === kind && title !== undefined && visibility === "client";
        });

        return name === undefined ? undefined : this.action(name);
    }

    /** Title the creation of one object, such as "New card". */
    #newTitle(): Message {
        const title = t.context("action")`New ${argument("type")}`;

        return { ...title, values: { type: { ...this.source.title, values: { count: 1 } } } };
    }

    /** Build a titled method's action, under each selected object of a host where given. */
    action(this: ObjectType, method: string, host?: ObjectType): Action {
        // call the method on its own, by its declared title, else by its kind
        if (host === undefined) {
            const { kind } = this.method(method);
            const { title = kind === "create" ? this.#newTitle() : METHOD_TITLES[kind] } =
                this.method(method);
            if (title === undefined) {
                throw new TypeError(`method '${method}' of object '${this.name}' has no title`);
            }

            return this.#action(method, title);
        }

        // call it under the host's selected objects, where the host attaches the type
        const attachment = host.attachments.find((each) => each.object.same(this));
        const action = attachment === undefined ? undefined : host.#attaching(attachment, method);
        if (action === undefined) {
            throw new TypeError(`object '${host.name}' attaches no '${this.name}.${method}'`);
        }

        return action;
    }

    /** Report whether people set a field one at a time, on rows where nothing manages it. */
    isSettable(
        this: ObjectType,
        input: string,
        rows: readonly Readonly<Record<string, unknown>>[] = [],
    ): boolean {
        // set a preset on the rows it fits
        const preset = this.presets.get(input);
        const fields = preset?.fields ?? [input];

        return (
            this.derived.setters().has(input) &&
            rows.every(
                (row) =>
                    (preset === undefined || preset.fits(JsonValue.object(row))) &&
                    fields.every((field) => this.isChangeable(row, { field })),
            )
        );
    }

    /** Find the input of the action that sets a field, absent where people do not set it. */
    setterInput(
        this: ObjectType,
        name: string,
        rows: readonly Readonly<Record<string, unknown>>[] = [],
    ): ActionInput | undefined {
        return this.isSettable(name, rows)
            ? this.setter(name).inputs.find((input) => input.name === name)
            : undefined;
    }

    /** List the action setting each input people set one value of. */
    setters(this: ObjectType): Action[] {
        return [...this.derived.setters().values()];
    }

    /** List the actions setting one value people enter or pick on every row, by the input. */
    settersOn(
        this: ObjectType,
        rows: readonly JsonObject[],
        context: ActionContext,
    ): ReadonlyMap<string, Action> {
        const updates = this.derived.setterMethods();
        const setters = [...this.derived.setters()].filter(([input]) => {
            // read the value's kind and the method that sets it
            const kind = this.setterInput(input, rows)?.type.kind;
            const method = updates.get(input);

            return (
                kind !== undefined &&
                kind !== "json" &&
                (method === undefined ||
                    rows.every((row) => this.#runsOn(method, row, context.moment.now)))
            );
        });

        return new Map(setters);
    }

    /** Find how this host takes an attachment type, undefined for one it does not take. */
    #hosting(attachment: ObjectType): Attachment | undefined {
        return this.attachments.find(({ object }) => object.same(attachment));
    }

    /** List the types an object of this one goes under: the declared one, else its hosts. */
    parents(this: ObjectType, types: readonly ObjectType[]): readonly ObjectType[] {
        // list the hosts among the given types
        const declared = this.parent?.object;
        if (declared === "any") {
            return types.filter((host) => host.#hosting(this) !== undefined);
        }

        return declared === undefined ? [] : [declared];
    }

    /** Read the types this host takes at an attachment's field, undefined for any type. */
    narrowed(
        attachment: ObjectType,
        field: string,
        kind?: string,
    ): readonly ObjectTypeReference[] | undefined {
        // take the types of the kind before those of every kind
        const hosted = this.#hosting(attachment);
        const added = kind === undefined ? undefined : hosted?.kinds?.[kind];
        const types = added?.types?.[field] ?? hosted?.types[field];

        return types?.map((type) => (type === "self" ? this : type).typeReference);
    }

    /** List the kinds people add here: the default and the host's, undefined for a fixed kind. */
    addable(attachment: ObjectType): readonly FieldChoice[] | undefined {
        // leave a type whose hosts add no kinds
        const field = attachment.fields[KIND_FIELD];
        if (field?.isOpen !== true) {
            return undefined;
        }

        // leave out the attachment's other kinds, which its own code makes
        const added = this.#hosting(attachment)?.kinds ?? {};

        return this.kinds(attachment).filter(
            ({ value }) => value === field.initial?.value || Object.hasOwn(added, String(value)),
        );
    }

    /** List the kinds of an attachment on this host: the attachment's own, then the host's. */
    kinds(attachment: ObjectType): readonly FieldChoice[] {
        const added = Object.entries(this.#hosting(attachment)?.kinds ?? {});

        return [
            ...(attachment.fields[KIND_FIELD]?.choices ?? []),
            ...added.map(([value, { types: _, ...look }]) => ({ value, ...look })),
        ];
    }

    /** List the actions calling the attachments' titled methods under each selected object. */
    attachers(this: ObjectType): Action[] {
        return this.attachments.flatMap((attachment) =>
            Object.keys(attachment.object.methods).flatMap((name) => {
                const action = this.#attaching(attachment, name);

                return action === undefined ? [] : [action];
            }),
        );
    }

    /** List each input people set one value of, with the first update clients call taking it. */
    #setters(this: ObjectType): ReadonlyMap<string, string> {
        // take the updates clients call, in declared order
        const updates = Object.keys(this.methods).filter(
            (name) => this.method(name).kind === "update" && this.#isClientMethod(name),
        );

        // take the fields the presentation stores an icon or a cover in, which people set too
        const { icon, cover } = this.presentation;
        const images = new Set([
            cover?.field,
            icon !== undefined && "field" in icon ? icon.field : undefined,
        ]);

        // keep each labeled field input at the first update taking it
        const setters = new Map<string, string>();
        for (const method of updates) {
            for (const name of this.#inputNames(method)) {
                const field = this.#fieldOf(name);
                const isSet =
                    field?.label !== undefined &&
                    !field.isHidden &&
                    (SET_TYPES.has(field.type) || field.isInputSchema || images.has(name));
                if (isSet && !setters.has(name)) {
                    setters.set(name, method);
                }
            }
        }

        // take each preset at the first update taking its fields
        for (const [name, { fields }] of this.presets) {
            const method = updates.find((update) =>
                fields.every((field) => this.hasInput(update, field)),
            );
            if (method === undefined || name in this.fields) {
                throw new TypeError(
                    `preset '${name}' of '${this.name}' is invalid: it needs an update taking its fields, and a name no field has`,
                );
            }
            setters.set(name, method);
        }

        return setters;
    }

    /** Read the field an input writes: its own, or the subject named by its relation. */
    #fieldOf(this: ObjectType, input: string): Field | undefined {
        return (
            this.fields[input] ??
            Object.values(this.fields).find(
                (field) => field.type === "subject" && field.relation === input,
            )
        );
    }

    /** Build the action setting an input through the update taking it. */
    #setter(this: ObjectType, input: string, method: string): Action {
        // name and title a preset by itself
        const preset = this.presets.get(input);
        const change = t.context("action")`Change ${argument("field")}`;
        if (preset !== undefined) {
            const { label: field, icon } = preset.definition;

            return new Action(
                this.package,
                {
                    name: Action.nameOf(this, `set${Casing.pascal(input)}`),
                    title: { ...change, values: { field } },
                    icon,
                },
                ActionCall.preset(this, method, preset),
            );
        }

        // name it by the field, and title it by the field's label in the reader's language
        const field = present(this.#fieldOf(input), `the field of input '${input}'`);
        const name = Action.nameOf(this, `set${Casing.pascal(field.relation ?? input)}`);
        const label = present(field.label, `the label of field '${input}'`);
        const title =
            input === this.#titleInput
                ? t.context("action")`Rename`
                : { ...change, values: { field: label } };

        return new Action(
            this.package,
            {
                name,
                title,
                icon: iconOf(field),
            },
            ActionCall.field(this, method, input),
        );
    }

    /** List the setters of last rollups. */
    #rollupSetters(this: ObjectType): [string, Action][] {
        return Object.entries(this.fields).flatMap(([name, field]) => {
            // find the rollup's attachment
            const { valueRollup: rollup } = field;
            const attached = this.attachments.find(({ object }) => object.plural === rollup?.via);
            const isSet = rollup?.measure === "last" && field.label !== undefined;

            return isSet && attached !== undefined
                ? [[name, this.#rollupSetter(name, field, attached.object)]]
                : [];
        });
    }

    /** Build a last rollup's setter, creating its attachment. */
    #rollupSetter(this: ObjectType, name: string, field: Field, attachment: ObjectType): Action {
        // find the attachment's create method
        const { via, column } = present(field.valueRollup, `the value rollup '${name}'`);
        const create = Object.keys(attachment.methods).find((method) => {
            const isCreate = attachment.method(method).kind === "create";

            return isCreate && attachment.hasInput(method, column);
        });
        if (create === undefined) {
            throw new TypeError(
                `rollup '${name}' of '${this.name}' is invalid: no create method of '${via}' takes '${column}'`,
            );
        }

        // ask the rollup's column and the required inputs
        const label = present(field.label, `the label of rollup '${name}'`);
        const inputs = this.#adding(attachment, create, attachment.host).inputs.filter(
            (input) => input.name === column || input.presence === "required",
        );
        const asked = inputs.map((input) =>
            input.name === column ? input.as(name).labeled(label) : input,
        );
        const template = Template.of(
            Object.fromEntries(
                inputs.map((input) => [
                    input.name,
                    new Variable(input.name === column ? name : input.name),
                ]),
            ),
        );
        const call = new ActionCall(create, {
            object: attachment,
            method: create,
            read: () => ({ inputs: [this.#parents(), ...asked], template }),
            target: undefined,
            parent: this.plural,
        });

        // title it as every other setter
        const title = t.context("action")`Change ${argument("field")}`;

        return new Action(
            this.package,
            {
                name: Action.nameOf(this, `set${Casing.pascal(name)}`),
                title: { ...title, values: { field: label } },
                icon: iconOf(field),
            },
            call,
        );
    }

    /** Build a method's own action, with the method's name on the type. */
    #action(this: ObjectType, method: string, title: Message): Action {
        // bind the keys of the method's kind, as item actions bind them
        const name = Action.nameOf(this, method);
        const bindings: Partial<Record<MethodKind, ActionKeysDefinition>> = METHOD_KEYBINDINGS;
        const keybinding = bindings[this.method(method).kind];

        return new Action(
            this.package,
            {
                name,
                title,
                icon: Method.icon(this.method(method)),
                ...(keybinding === undefined ? {} : { keybinding }),
            },
            ActionCall.of(this, method),
        );
    }

    /** Report whether undo takes a method's call back. */
    isUndoable(method: string): boolean {
        return Method.isUndoable(this.method(method), this.methods);
    }

    /** Report whether a method removes its target for good, which people confirm first. */
    isDestructive(method: string): boolean {
        // count a purge and a delete as final, but not a move to the trash or out of a set
        const { kind, isDestructive } = this.method(method);
        const read = this.messageKind(method);
        const isFinal =
            kind === "purge" || (DELETING_KINDS.has(kind) && read !== "trash" && read !== "remove");

        return isDestructive ?? isFinal;
    }

    /** Report whether creating from a deletion's key restores its row, with every field keyed. */
    isRestorable(method: string): boolean {
        // read the deletion's key, which a deletion by identifier lacks
        const { kind, key } = this.method(method);
        if (kind !== "delete" || key === undefined) {
            return false;
        }

        // require the parent of a nested type and every field callers write at creation in the key
        const keyed = new Set<string>(key);
        const isParented = this.parent === undefined || keyed.has("parent");
        const created = Object.entries(this.declared.fields).filter(
            ([, field]) => field.written !== false,
        );

        return isParented && created.every(([name]) => keyed.has(name));
    }

    /** Report whether an object's phase, state and fields allow a method at a time. */
    meets(name: string, row: JsonObject, at: number): boolean {
        // allow the method in the object's phase
        const method = this.method(name);
        const isFit = this.lifecycle.allows(method, this.lifecycle.phase(row, at));

        // run only on objects that meet the condition, leaving a row without its count to the call
        const isMet = this.#matcher(method)?.(row) !== false || this.#lacksMeasure(method, row);

        // run a transition only from the states it leaves
        const isLeft =
            method.kind !== "transition" ||
            Object.entries(this.fields).some(
                ([field, { machine }]) =>
                    machine?.transitions[name]?.from.some((state) => state === row[field]) === true,
            );

        return isFit && isMet && isLeft;
    }

    /** Report whether a method runs on an object as it is at a time, by its phase and manager. */
    #runsOn(name: string, row: JsonObject, at: number): boolean {
        const isSet = (column: string) => row[column] !== undefined && row[column] !== null;

        // detach and attach only what a declaration manages
        const isDetached = MANAGED_METHODS[name];

        return (
            this.meets(name, row, at) &&
            this.isChangeable(row, { method: name }) &&
            (isDetached === undefined ||
                (isSet("managerInstallationId") && isDetached === isSet("detachedAt")))
        );
    }

    /** Report whether people may change a field, or by a method, as far as a row's manager goes. */
    isChangeable(row: Readonly<Record<string, unknown>>, what: ObjectChange): boolean {
        // leave a row nothing manages
        const { managerInstallationId, managerObject, detachedAt, detachedFields } = row;
        const isManaged = (managerInstallationId ?? null) !== null && (detachedAt ?? null) === null;
        if (!this.isDeclarable() || !isManaged) {
            return true;
        }

        // ask who deletes it
        const object = Manager.object(managerObject);
        if ("method" in what && this.method(what.method).kind === "delete") {
            return object?.isDeletable === true;
        }

        // find the fields it changes, leaving a method that changes none
        const fields = "field" in what ? what.field.split(".", 1) : this.#changes(what.method);
        if (fields === undefined) {
            return true;
        }

        // allow one the managing object or the declaration leaves, or that is detached
        const managed = object === undefined ? this.declaredFields() : new Set(object.fields);
        const detached: readonly unknown[] = Array.isArray(detachedFields) ? detachedFields : [];

        return fields.some((field) => !managed.has(field) || detached.includes(field));
    }

    /** List the fields a method changes on a row, absent for a method that changes no field. */
    #changes(name: string): readonly string[] | undefined {
        const method = this.method(name);
        if (TEXT_KINDS.has(method.kind)) {
            return this.text;
        } else if (method.kind === "update") {
            const input = InputSchema.fields(this.input(name)).shape;

            return method.fields ?? Object.keys(input).filter((field) => field in this.fields);
        } else if (method.kind === "move") {
            return method.fields;
        } else {
            return undefined;
        }
    }

    /** Report whether clients call a method on an object. */
    #isClientMethod(name: string): boolean {
        const { target, visibility = "client" } = this.method(name);

        return target !== "scope" && visibility === "client";
    }

    /** Title a method people run on objects, absent for one they do not run from a list. */
    actionTitle(name: string): Message | undefined {
        // title a transition by the state it enters
        const method = this.method(name);
        if (method.kind === "transition") {
            const to = this.transition(name)?.to;

            return to === undefined ? undefined : t`Move to ${to}`;
        }

        // leave separating a duplicate to undo and its restoration
        if (name === "unmerge" && this.declared.mergeable !== undefined) {
            return undefined;
        }

        // title a method by its declaration or kind
        const kindTitle = METHOD_TITLES[method.kind];
        const isTitled = method.kind === "custom" || kindTitle !== undefined;

        return isTitled ? (method.title ?? kindTitle) : undefined;
    }

    /** Read a transition's states by title, or by stored name, absent for another method. */
    transition(
        name: string,
    ): { readonly from: readonly (Message | string)[]; readonly to: Message | string } | undefined {
        // find the state machine of the transition
        const machine = Object.values(this.fields).find(
            (field) => field.machine?.transitions[name] !== undefined,
        )?.machine;
        const transition = machine?.transitions[name];
        if (transition === undefined) {
            return undefined;
        }

        // title each state, else take its stored name
        const title = (state: string) => machine?.states?.[state]?.title ?? state;

        return { from: transition.from.map(title), to: title(transition.to) };
    }

    /** Report whether a name is one of the object's declared permissions. */
    isPermission<Self extends ObjectType>(this: Self, name: string): name is PermissionOf<Self> {
        return this.permissions.includes(name);
    }

    /** Where the objects' routes place their scope. */
    get route(): ScopeRoute {
        return scopeRoute(this);
    }

    /** Report whether a call's scope is readable, also of a method the type lacks. */
    hasScope(name: string, input: JsonObject): boolean {
        const { field } = this.route;

        return this.hasMethod(name) || (field !== undefined && Object.hasOwn(input, field));
    }

    /** Read the scope a call acts in: its scope field's, else the universe. */
    readScope(name: string, input: JsonObject): string {
        // refuse a method the type lacks, unless its call has a scope field
        const { field } = this.route;
        if (!this.hasScope(name, input)) {
            throw ObjectError.of(
                "METHOD_INVALID",
                `method '${name}' is invalid: unknown to object '${this.name}'`,
            );
        }

        // locate the scope, refusing a scope field
        const read = this.hasMethod(name) ? this.methods[name]?.locate : undefined;
        if (read !== undefined && field !== undefined && Object.hasOwn(input, field)) {
            throw ObjectError.of(
                "SCOPE_INVALID",
                `call field '${field}' is invalid: '${this.name}.${name}' reads its own scope`,
            );
        } else if (read !== undefined) {
            return read(input);
        }

        // read the scope field, or the universe
        const scope = field === undefined ? Scope.universe.id : input[field];
        if (typeof scope !== "string") {
            throw ObjectError.of("FIELD_REQUIRED", `call field '${field}' is required`);
        }

        return scope;
    }

    /** The schemas of the objects' rows and of the inputs their methods take. */
    get schema(): ObjectSchema {
        this.cache.schema ??= objectSchema(this.#owner);

        return this.cache.schema;
    }

    /** Build a method's procedure: its route, input and output. */
    procedure(name: string): MethodProcedure {
        // build each procedure once, from the declared type
        const owner = this.#owner;
        const built =
            this.cache.procedure.get(name) ?? owner.method(name).procedure(name, owner.schema);
        this.cache.procedure.set(name, built);

        return built;
    }

    /** Read a method's output schema as callers read it. */
    output(name: string): schema.Schema {
        return schema.instanceof(schema.Schema).parse(this.procedure(name).output);
    }

    /** Read a method's input schema as clients call it, without a mutation's replay field. */
    input(name: string): InputSchema {
        // build each input once, which methods of traits share
        const built = this.cache.input.get(name);
        if (built !== undefined) {
            return built;
        }

        // leave out the field a pushed call replays under, except where a written field of its name replaces it
        const procedure = this.procedure(name).input;
        const replay = this.schema.replay;
        const input = this.method(name).mutates
            ? InputSchema.map(procedure, (fields) =>
                  schema.object(
                      Object.fromEntries(
                          Object.entries(fields.shape).filter(
                              ([field, value]) => replay[field] !== value,
                          ),
                      ),
                  ),
              )
            : procedure;
        this.cache.input.set(name, input);

        return input;
    }

    /** Read the sensitive values a method's input marks, every variant's fields included. */
    redaction(name: string): schema.Redaction {
        // walk each input once
        const built =
            this.cache.redaction.get(name) ??
            new schema.Redaction(InputSchema.fields(this.input(name)));
        this.cache.redaction.set(name, built);

        return built;
    }

    /** Report whether a method's result has a secret, or its step, input and rows included. */
    isSecret(name: string, of: "result" | "step"): boolean {
        // walk each method's schemas once
        const known = this.cache.secret.get(name);
        if (known !== undefined) {
            return known[of];
        }
        const result = new schema.Redaction(this.output(name)).isSecret;
        const step = result || this.sensitive.length > 0 || this.redaction(name).isSecret;
        const secret = { result, step };
        this.cache.secret.set(name, secret);

        return secret[of];
    }

    /** The description the type is declared from, absent for a type declared in code. */
    get description(): ObjectDescription | undefined {
        return this.cache.description;
    }

    /** Describe the methods callers call, by name, with the schema parts they share. */
    describeMethods(): MethodDescriptions {
        this.cache.methods ??= this.#owner.#describeMethods();

        return this.cache.methods;
    }

    /** Describe every callable method's input and output as one document. */
    #describeMethods(): MethodDescriptions {
        // collect each callable method's input and output schema
        const procedures = Object.entries(this.callable);
        const payloads = Object.fromEntries(
            procedures.flatMap(([name]) => [
                [`${name}.input`, this.input(name)],
                [`${name}.output`, this.output(name)],
            ]),
        );
        const { $defs, schemas } = toJsonSchemas(payloads, OBJECT_SCHEMAS);

        // describe each method by its procedure's route and its payloads
        const rows = this.declared.convert ?? {};
        const methods: Record<string, MethodDescription> = {};
        for (const [name, procedure] of procedures) {
            const declared = this.method(name);
            const { route } = procedure["~orpc"];
            const own = declared.convert ?? {};
            methods[name] = {
                kind: declared.kind,
                permission: declared.permission,
                mutates: declared.mutates,
                target: declared.target === "scope" ? "scope" : "object",
                route: {
                    method: present(route.method, `the route method of ${name}`),
                    path: present(route.path, `the route path of ${name}`),
                },
                input: JsonValue.object(schemas[`${name}.input`]),
                output: JsonValue.object(schemas[`${name}.output`]),
                convert: Object.fromEntries(
                    Object.keys({ ...rows, ...own }).map((edition) => [
                        edition,
                        { ...rows[Number(edition)], ...own[Number(edition)] },
                    ]),
                ),
            };
        }

        return { methods, schemas: mapValues($defs, (part) => JsonValue.object(part)) };
    }

    /** Read the event log's kind of an events type. */
    eventKind(): NonNullable<Configuration["events"]> {
        return present<NonNullable<Configuration["events"]>>(
            this.events,
            `the event kind of ${this.name}, which is no events type`,
        );
    }

    /** The callable procedures of the object's routed methods, built once. */
    get callable(): ReturnType<typeof callableProcedures> {
        this.cache.callable ??= callableProcedures(this.#owner);

        return this.cache.callable;
    }

    /** The procedures of the object's methods. */
    get procedures(): ObjectProcedures<ObjectType<Configuration>> {
        this.cache.procedures ??= objectProcedures<ObjectType<Configuration>>(this.#owner);

        return this.cache.procedures;
    }

    /** Derive the audit action `Noun.method` recording one method. */
    audit(name: string): AuditAction {
        // read the action built before
        const built = this.cache.audit.get(name);
        if (built !== undefined) {
            return built;
        }

        // build the action from the method's audit details once
        const declared = ObjectType.#methodsOf(this)[name]?.audit;
        const details = declared === undefined ? schema.object({}) : declared.details.partial();
        const action: AuditAction = {
            package: this.package,
            name: `${this.key}.${name}`,
            target: AuditTarget,
            details,
            redaction: new schema.Redaction(details),
        };
        this.cache.audit.set(name, action);

        return action;
    }

    /** Build a call's audit action and values: its object if targeted, else the collection. */
    auditCall(name: string, input: JsonObject, scope: string) {
        // target one object as the call addressed it: by its identifier, else by its unique key's values
        const declared = ObjectType.#methodsOf(this)[name];
        if (declared !== undefined && declared.target !== "scope") {
            const { key } = this.method(name);
            const addressed =
                key === undefined
                    ? input["id"]
                    : JSON.stringify(Object.fromEntries(key.map((field) => [field, input[field]])));
            const target = { type: this.name, id: schema.string().parse(addressed) };

            return { action: this.audit(name), values: { target, details: {} } };
        }

        // target the scope's collection
        const target = { type: this.plural, id: scope };

        return { action: this.audit(name), values: { target, details: {} } };
    }

    /** Call one of the type's methods as a value, which a store or a call runs as its caller. */
    call<
        Self extends ObjectType,
        Name extends MethodName<Self>,
        const Input extends CallInput<Self, Name>,
    >(
        this: Self,
        name: Name,
        input: Input & ExtraFields<Input, CallInput<Self, Name>>,
    ): ObjectCall<Self, MethodOutput<Self, Name>> {
        return ObjectType.#record(this, name, input);
    }

    /** Record a method's call from JSON input in a scope. */
    record(this: ObjectType, name: string, input: JsonObject, scope: string): Call {
        return ObjectType.#record(this, name, { ...this.scoped(name, scope), ...input });
    }

    /** Build a call's scope field, empty for a locating method. */
    scoped(name: string, scope: string): JsonObject {
        const { field } = this.route;

        return field === undefined || this.methods[name]?.locate !== undefined
            ? {}
            : { [field]: scope };
    }

    /** Build a routed method's call from JSON input in a scope: a query or a mutation. */
    callFrom(
        name: string,
        input: JsonObject,
        scope: string,
        environment: UuidEnvironment,
    ):
        | { readonly kind: "query"; readonly call: Call }
        | { readonly kind: "mutation"; readonly mutation: Mutation; readonly writerId?: string } {
        // find the method, refusing one the type does not declare or keeps from clients
        const declared = this.methods[name];
        if (declared === undefined || !Method.isRouted(declared)) {
            throw ObjectError.of(
                "METHOD_INVALID",
                `method '${name}' is invalid: unknown to '${this.name}'`,
            );
        }
        const inputSchema = this.procedure(name).input;

        // set the scope and a durable change's request, an ephemeral one naming its writer instead
        const isReplayed = declared.mutates && this.storage !== "ephemeral";
        const scoped = {
            ...this.scoped(name, scope),
            ...(isReplayed ? { [REQUEST_FIELD]: RequestId.create(environment) } : {}),
            ...input,
        };
        const validated = inputSchema.safeParse(scoped);
        if (!validated.success) {
            throw refuseInput(scoped, validated.error.issues);
        }

        // record a query as it is, a durable change under its request, an ephemeral one by its writer
        const replay = isReplayed ? REQUEST_FIELD : "writerId";
        const { [replay]: named, ...fields } = JSON_OBJECT.parse(validated.data);
        const call = ObjectType.#record(this, name, fields);
        const id = isReplayed ? schema.string().parse(named) : RequestId.create(environment);
        const writer = isReplayed || !declared.mutates ? {} : { writerId: WriterId.parse(named) };

        return declared.mutates
            ? { kind: "mutation", mutation: { id, calls: [call] }, ...writer }
            : { kind: "query", call };
    }

    /** Read the version a method's calls are made against. */
    version(name: string): Pick<Call, "release" | "edition"> {
        return { release: this.package.version, edition: this.inputEdition(name) };
    }

    /** Convert a recorded call's input to the method's edition, dropping undeclared fields. */
    upgrade(name: string, call: Call): JsonObject {
        // refuse a call of a later edition
        const conversions = this.conversions(name);
        const served = this.inputEdition(name);
        if (call.edition > served) {
            throw ObjectError.of(
                "RELEASE_INVALID",
                `edition '${call.edition}' is invalid: '${Call.label(call)}' targets it, but '${this.name}' is at edition '${served}'`,
            );
        }

        // take a call of this edition as it is
        if (call.edition === served) {
            return call.input;
        }

        // assign each later edition's fields and drop the fields this edition no longer declares
        const input = InputSchema.fields(this.input(name));

        return ProcedureMetadata.convert(conversions, input, call.input, call.edition);
    }

    /** Read a method's answer as its result, parsed by the method's output schema. */
    result(name: string, answer: unknown): unknown {
        // validate the answer synchronously by the method's output schema
        const label = `${this.name}.${name}`;
        const validated = this.procedure(name).output["~standard"].validate(answer);
        if (validated instanceof Promise) {
            throw new TypeError(`the output schema of '${label}' is asynchronous`);
        } else if (validated.issues !== undefined) {
            throw ObjectError.of(
                "OUTPUT_BROKEN",
                `output of '${label}' does not match its schema`,
                {
                    data: Issues.of(validated.issues),
                },
            );
        }

        return validated.value;
    }

    /** Report whether a reference names this type. */
    isTypeOf(reference: ObjectTypeReference): boolean {
        return (
            this.typeReference.packageId === reference.packageId &&
            this.typeReference.type === reference.type
        );
    }

    /** Point a call at an object: its scope as the type's scope field, and its identifier. */
    target<Self extends ObjectType>(
        this: Self,
        row: { readonly scope: string; readonly id: string },
    ): TargetInput<Self> {
        return mapValues<Readonly<Record<string, string>>, TargetInput<Self>>(
            { ...this.in(row.scope), id: row.id },
            (value) => value,
        );
    }

    /** Place a call in a scope, as the type's scope field, for calls creating objects there. */
    in<Self extends ObjectType>(this: Self, scope: string): ScopeInput<Self> {
        const field = this.route.field;

        return mapValues<Readonly<Record<string, string>>, ScopeInput<Self>>(
            field === undefined ? {} : { [field]: scope },
            (value) => value,
        );
    }

    /** Write a query of the objects as data, as clients and shapes send it. */
    query<Self extends ObjectType>(
        this: Self,
        options: Omit<ObjectQueryInput, "object" | "package" | "permission" | "where"> & {
            readonly permission?: PermissionOf<Self>;
            readonly where?: TableCondition<Self["table"]>;
        } = {},
    ): ObjectQueryInput {
        return { object: this.name, package: this.package.id, ...options };
    }

    /** Accept the members of one of this type's relations as subjects. */
    members(relation: string): PolicySubject {
        return this.policy.members(relation);
    }

    /** Accept every object of this type through one relationship. */
    all(): PolicySubject {
        return this.policy.all();
    }

    /** Determine whether a subject is one object of this type. */
    is(subject: Subject): boolean {
        return this.policy.is(subject);
    }

    /** Match the objects living in one scope, as SQL. */
    inScope(scope: string): SQL {
        return eq(this.table[TABLE].column("scope"), scope);
    }

    /** Match the objects in some scopes, skipping scopes the type never lives in, as SQL. */
    inScopes(scopes: readonly string[]): SQL {
        const column = this.table[TABLE].column("scope");
        const possible = scopes.filter(
            (scope) => column.definition.schema.safeParse(scope).success,
        );

        return possible.length === 0 ? sql`false` : inArray(column, possible);
    }

    /** Match the objects with some identifiers, as SQL. */
    withIds(ids: readonly string[]): SQL {
        return inArray(this.table[TABLE].column("id"), [...ids]);
    }

    /** Whether the objects nest under any host, such as comments. */
    get isAttachment(): boolean {
        return this.parent?.object === "any";
    }

    /** The hosts the objects attach to, absent where hosts declare them. */
    get on(): readonly AttachmentOn[] | undefined {
        return this.declared.on;
    }

    /** Read the input taking an attachment's host: its parent, else its one input on any object. */
    get host(): string {
        // take the parent of a nested attachment
        if (this.isAttachment) {
            return "parent";
        }

        // take the one input any method declares on any object
        const inputs = new Set(
            Object.keys(this.methods).flatMap((name) =>
                Object.entries(InputSchema.fields(this.input(name)).shape).flatMap(
                    ([input, property]) => (StackTarget.of(property) === "object" ? [input] : []),
                ),
            ),
        );
        const [input, ...others] = inputs;
        if (input === undefined || others.length > 0) {
            throw new TypeError(`object '${this.name}' must take its host in one input`);
        }

        return input;
    }

    /** Take these objects as attachments of a host, many to each, a property once labeled. */
    attach<const Label extends Message | string | undefined = undefined>(
        options: AttachmentOptions & { readonly label?: Label },
    ): Attachment<HostedType<Configuration>, Label> {
        // refuse a type a host has once, which extends it instead
        if (this.parent?.object !== "any" && this.on === undefined) {
            throw new TypeError(`object '${this.name}' attaches to no host`);
        } else if (this.parent?.once === true) {
            throw new TypeError(`object '${this.name}' is once per parent: extend with it`);
        }

        return this.#hosted(options);
    }

    /** Take one of these objects as an extension of a host, which it then also is. */
    extend<const Label extends Message | string | undefined = undefined>(
        options: AttachmentOptions & { readonly label?: Label },
    ): Attachment<HostedType<Configuration>, Label> {
        // refuse a type a host may have many of, which attaches to it instead
        if (this.parent?.object !== "any") {
            throw new TypeError(`object '${this.name}' is not nested in any parent`);
        } else if (!this.parent.once) {
            throw new TypeError(`object '${this.name}' is not once per parent: attach it`);
        }

        return this.#hosted(options);
    }

    /** Build the attachment a host takes. */
    #hosted<const Label extends Message | string | undefined = undefined>(
        options: AttachmentOptions & { readonly label?: Label },
    ): Attachment<HostedType<Configuration>, Label> {
        // refuse kinds on a type without an open kind, and those the type has itself
        const kinds = options.kinds ?? {};
        const kind = this.fields[KIND_FIELD];
        for (const added of Object.keys(kinds)) {
            if (kind?.isOpen !== true) {
                throw new TypeError(`object '${this.name}' takes no kinds from its hosts`);
            } else if (kind.choices?.some(({ value }) => value === added) === true) {
                throw new TypeError(`object '${this.name}' already has a kind '${added}'`);
            } else if (!ContributedValue.safeParse(added).success) {
                throw new TypeError(`kind '${added}' of '${this.name}' is not a property name`);
            }
        }

        // refuse types on a field that refers to one type already
        const types = options.types ?? {};
        const narrowed = [types, ...Object.values(kinds).map((each) => each.types ?? {})];
        for (const name of narrowed.flatMap((each) => Object.keys(each))) {
            const declared = this.fields[name]?.types;
            if (declared === undefined || declared.length > 0) {
                throw new TypeError(
                    `object '${this.name}' has no reference to any type at '${name}'`,
                );
            }
        }

        return {
            object: this,
            input: this.host,
            by: options.by,
            label: options.label,
            types,
            ...(options.kinds === undefined ? {} : { kinds }),
            with: this.parent?.with ?? [],
        };
    }

    /** The object types of plain reference relations, read by the type's permissions. */
    get related(): readonly ObjectType[] {
        this.cache.related ??= Object.entries(this.fields).flatMap(([property, field]) => {
            const name = Casing.kebab(field.relationAt(property));
            const isRelation = Object.hasOwn(this.policy.definition.relations, name);

            return isRelation && field.type === "reference" && field.target ? [field.target()] : [];
        });

        return this.cache.related;
    }

    /** The references held within a field their row shares with their target, by reference. */
    get withinFields(): ReadonlyMap<string, ActionWithin> {
        this.cache.withinFields ??= new Map(
            Object.entries(this.fields).flatMap(([name, field]): [string, ActionWithin][] => {
                // require the row's shared field and the target's to reach one type
                const { within } = field;
                if (within === undefined) {
                    return [];
                }
                const target = field.target?.();
                const own = this.fields[within];
                const shared = target === undefined ? undefined : field.shared;
                const theirs =
                    shared?.as === "parent"
                        ? target?.parent?.object
                        : target?.fields[within]?.target?.();
                if (
                    shared === undefined ||
                    own?.type !== "reference" ||
                    own.target?.() !== theirs
                ) {
                    throw new TypeError(
                        `reference '${name}' of '${this.name}' is invalid: '${this.name}' and its target must both reference one type as '${within}'`,
                    );
                }

                return [[name, shared]];
            }),
        );

        return this.cache.withinFields;
    }

    /**
     * Keep a written row's references within their shared fields, clearing those it moves off.
     *
     * A home refuses a reference to a row it lacks.
     * A prediction keeps it for the home to decide, as a replica holds only the rows it follows.
     */
    async constrain(
        change: RowChange,
        view: Pick<Snapshot, "read">,
        absent: "refuse" | "keep",
    ): Promise<RowChange> {
        // check each reference the written row holds against its target's shared field
        const { before } = change;
        let { after } = change;
        for (const [name, shared] of this.withinFields) {
            const id = ObjectType.#idOf(after?.[name]);
            if (after === null || id === undefined) {
                continue;
            }
            const target = present(this.fields[name]?.target, `the target of '${name}'`)();
            const row = await view.read(target.table).findFirst({ where: { id } });
            if (row === undefined && absent === "keep") {
                continue;
            } else if (row === undefined) {
                throw ObjectError.of("REFERENCE_NOT_FOUND", `${target.name} '${id}' not found`);
            }
            const theirs = ObjectType.#idOf(row[shared.as]);
            const ours = ObjectType.#idOf(after[shared.field]);

            // keep a match, clear a reference the shared field moved off, refuse any other
            const isMoved =
                before !== null &&
                ObjectType.#idOf(before[name]) === id &&
                ObjectType.#idOf(before[shared.field]) !== ours;
            if (theirs === ours) {
                continue;
            } else if (isMoved) {
                after = { ...after, [name]: null };
            } else {
                throw ObjectError.of(
                    "REFERENCE_INVALID",
                    `${name} '${id}' is invalid: it is in ${shared.field} '${theirs ?? "none"}', not '${ours ?? "none"}'`,
                );
            }
        }

        return { ...change, after };
    }

    /** List the objects a change starts to refer to, by field. */
    targets(
        change: RowChange,
    ): { readonly name: string; readonly field: Field; readonly target: ObjectReference }[] {
        // leave out ephemeral objects, whose store holds none of what they refer to
        const { before, after } = change;
        if (this.storage === "ephemeral" || after === null) {
            return [];
        }

        return Object.entries(this.fields).flatMap(([name, field]) => {
            // skip other fields and an empty reference
            const value = after[name];
            const isReference = field.types !== undefined || field.target !== undefined;
            if (!isReference || value === undefined || value === null) {
                return [];
            }

            // leave out a reference the row held before
            const target = ObjectType.#referenceOf(field, value, after);
            const held = before?.[name];
            const isHeld =
                held !== undefined &&
                held !== null &&
                ObjectReference.key(ObjectType.#referenceOf(field, held, before)) ===
                    ObjectReference.key(target);

            return isHeld ? [] : [{ name, field, target }];
        });
    }

    /** Read a reference's value as its target, a local reference's in the row's scope. */
    static #referenceOf(field: Field, value: unknown, row: Row | null): ObjectReference {
        return ObjectReference.parse(
            field.isLocal
                ? {
                      ...schema.record(schema.string(), schema.json()).parse(value),
                      scope: row?.["scope"],
                  }
                : value,
        );
    }

    /** Read the identifier a reference's value holds, absent for none. */
    static #idOf(value: unknown): string | undefined {
        return REFERENCE_KEY.safeParse(value).data?.id;
    }

    /** Replace the keys a method's input references give with their targets' identifiers. */
    async resolve(
        method: string,
        input: JsonObject,
        scope: string,
        view: Pick<Snapshot, "read">,
    ): Promise<JsonObject> {
        // list the references an input gives by key, leaving out the method's own input keys
        const own = this.method(method).input;
        const declared = own instanceof schema.Object ? own.shape : {};
        const parent = this.parent?.object;
        const references: [string, ObjectType | undefined][] = [
            ...Object.entries(this.fields)
                .filter(([field]) => !Object.hasOwn(declared, field))
                .map(([field, declaration]): [string, ObjectType | undefined] => [
                    field,
                    declaration.type === "reference" ? declaration.target?.() : undefined,
                ]),
            ["parent", parent === "any" ? undefined : parent],
        ];
        const targets = Object.entries(this.inputTargets).flatMap(
            ([name, target]): [string, ObjectType][] =>
                target instanceof ObjectType ? [[name, target]] : [],
        );

        // replace the key a reference's value holds, and the key a declared input is
        const resolved: Record<string, JsonValue> = {};
        for (const [name, target] of references) {
            const value = input[name];
            if (target !== undefined && value !== undefined && value !== null) {
                const { id: key } = REFERENCE_KEY.parse(value);
                const id = await ObjectType.#holderOf(target, key, scope, view);
                const given = JsonValue.object(value);

                // complete a stored scope the value leaves out from its object's row
                const composite = this.table[TABLE].composites[name];
                const isCompleted =
                    composite instanceof Composite && composite.completed.includes("scope");
                if (isCompleted && given["scope"] === undefined) {
                    const row = await view
                        .read(target.table)
                        .findFirst({ where: { id: schema.string().parse(id) } });
                    if (row === undefined) {
                        throw ObjectError.of(
                            "REFERENCE_NOT_FOUND",
                            `${target.name} '${id}' not found`,
                        );
                    }
                    resolved[name] = { ...given, id, scope: ObjectType.scopeOf(row) };
                }
                // take the value as given, with its holder's identifier
                else {
                    resolved[name] = { ...given, id };
                }
            }
        }
        for (const [name, target] of targets) {
            const value = input[name];
            if (typeof value === "string") {
                resolved[name] = await ObjectType.#holderOf(target, value, scope, view);
            }
        }

        return { ...input, ...resolved };
    }

    /** Read the identifier of the object holding a key in the call's scope. */
    static async #holderOf(
        target: ObjectType,
        key: string,
        scope: string,
        view: Pick<Snapshot, "read">,
    ): Promise<string> {
        // take an identifier as it is
        if (target.address.identify(key) === "id") {
            return key;
        }

        // read the key in the call's scope, and the universe's for a type living there too
        const scopes = target.route.field === undefined ? [Scope.universe.id] : [scope];
        const searched = target.isInUniverse
            ? [...new Set([...scopes, Scope.universe.id])]
            : scopes;
        let id: string | undefined;
        for (const at of searched) {
            id ??= await target.holder(view, at, key);
        }
        if (id === undefined) {
            throw ObjectError.of(
                "REFERENCE_NOT_FOUND",
                `'${target.name}' with key '${key}' not found`,
            );
        }

        return id;
    }

    /** The types its description refers to: targets, subjects, scopes, hosts and attachments. */
    get dependencies(): readonly ObjectType[] {
        // take the targets of reference fields and the types polymorphic fields accept
        const fields = Object.values(this.leaves).flatMap((field) => {
            const { source, target } = field;
            const accepted = source.builder === "subject" ? source.arguments : (field.types ?? []);

            return [
                ...(target === undefined ? [] : [target()]),
                ...accepted.filter((type): type is ObjectType => type instanceof ObjectType),
            ];
        });

        // add the types the declared relations accept as subjects
        const relations = Object.values(this.declared.relations ?? {}).flatMap((relation) =>
            relation.subjects.filter((type): type is ObjectType => type instanceof ObjectType),
        );

        // add the attached types, and those each takes on this type for any kind or one
        const attached = this.attachments.flatMap(({ object, types, kinds }) => {
            // list the types of every kind and of each kind
            const added = Object.values(kinds ?? {});
            const narrowed = [types, ...added.map((kind) => kind.types ?? {})];
            const taken = narrowed.flatMap((each) =>
                Object.values(each).flatMap((type) => type ?? []),
            );

            return [object, ...taken.filter((type) => type !== "self")];
        });

        // add the types it attaches to
        const hosts = (this.on ?? []).flatMap((host) => ("object" in host ? [host.object] : []));

        return [...fields, ...relations, ...this.scopes, ...hosts, ...attached].filter(
            (type) => !type.same(this),
        );
    }

    /** The scope types enclosing each object, nearest first, for objects in one scope type. */
    get ancestors(): readonly ObjectType[] {
        const ancestors: ObjectType[] = [];
        for (
            let scope: ObjectScope | readonly ObjectScope[] = this.scope;
            scope instanceof ObjectType;
            scope = scope.scope
        ) {
            ancestors.push(scope);
        }

        return ancestors;
    }

    /** Read the scopes a query reads from a scope chain, nearest first. */
    readScopes(chain: readonly string[]): string[] {
        const held = this.table[TABLE].column("scope").definition.schema;

        return this.propagated === undefined
            ? [nth(chain, 0)]
            : chain.filter((scope) => held.safeParse(scope).success);
    }

    /** Decide whether the objects live in a scope. */
    livesIn(scope: ObjectReference): boolean {
        // read the policies of the scope types and principals the objects live in
        const policies = ObjectScope.policies(this.scope);

        return (
            !this.isGlobal && (policies.length === 0 || policies.some((policy) => policy.is(scope)))
        );
    }

    /** Decide whether objects of another type attach to these objects. */
    attaches(child: ObjectType): boolean {
        return (
            this.attachments.some(({ object }) => object.isAttachment && child.same(object)) ||
            (child.table === textChunkTable && this.text.length > 0)
        );
    }

    /** Match attachments whose parent is an object of this type that a list shows. */
    get asParent(): JsonCondition {
        const relation = RelationName.of("parent", this.sqlName);

        return Condition.json({ [relation]: this.lifecycle.listed });
    }

    /** Whether the type applies a trait. */
    has(trait: TraitBehavior<unknown>): boolean {
        return this.traits.some((applied) => applied.trait === trait);
    }

    /** Read a unique key duplicate as a conflict listing its fields, else pass on the failure. */
    conflict(error: unknown): unknown {
        // read the violated key of the type's table
        const definition = this.table[TABLE];
        const key = DatabaseError.is(error, "ROW_EXISTS") ? error.data : null;
        if (key === null || key.table !== definition.name) {
            return error;
        }

        // refuse a taken identifier
        const isIdentity =
            key.columns.length === definition.key.length &&
            key.columns.every((column) => definition.key.includes(column));
        if (isIdentity) {
            return ObjectError.of("ID_EXISTS", `'${this.name}' identifier already exists`, {
                cause: error,
            });
        }

        // map the columns of each relation and reference to its name
        const { relations, references = {} } = this.mapping;
        const named = new Map<string, string>();
        for (const [name, relation] of Object.entries(relations)) {
            for (const column of [
                relation.column,
                relation.subject?.packageId,
                relation.subject?.type,
            ]) {
                if (column !== undefined) {
                    named.set(column, name);
                }
            }
        }
        for (const [name, reference] of Object.entries(references)) {
            for (const column of [reference.packageId, reference.type, reference.id]) {
                named.set(column, name);
            }
        }
        // list each key column once, by its relation or its field
        const names = definition.names(key.columns).map((field) => named.get(field) ?? field);
        const columns = new Intl.ListFormat("en").format([...new Set(names)]);

        return ObjectError.of(
            "OBJECT_EXISTS",
            `'${this.name}' with the same '${columns}' already exists`,
            {
                cause: error,
            },
        );
    }

    /** Follow a type's permission terms once each, looking for one its record decides. */
    static #isDecidedByRecord(
        type: ObjectType,
        permission: string,
        followed: Set<string>,
    ): boolean {
        // follow each permission once
        if (followed.has(permission)) {
            return false;
        }
        followed.add(permission);

        // decide by a relation the record holds as a field, or by the scope it lives in
        const isRecorded = (relation: string) =>
            Object.hasOwn(type.mapping.relations, relation) ||
            type.policy.definition.relations[relation]?.isScope === true;

        // decide by those relations or a condition, never by relationships, the object's identity or the request
        return type.terms(permission).some((term) => {
            if (term.kind === "permission") {
                return ObjectType.#isDecidedByRecord(type, term.name, followed);
            } else if (term.kind === "relation") {
                return isRecorded(term.name);
            } else if (term.kind === "through") {
                return isRecorded(term.relation);
            } else {
                return !["none", "self", "context"].includes(term.kind);
            }
        });
    }

    /** List an expression's terms through its unions, intersections and exclusions. */
    static #terms(expression: AccessExpression | undefined): AccessExpression[] {
        // read nothing of an absent expression
        if (expression === undefined) {
            return [];
        }
        // read each branch of a union or intersection
        else if (expression.kind === "union" || expression.kind === "intersection") {
            return expression.expressions.flatMap((each) => ObjectType.#terms(each));
        }
        // read both sides of an exclusion
        else if (expression.kind === "exclusion") {
            return [
                ...ObjectType.#terms(expression.include),
                ...ObjectType.#terms(expression.exclude),
            ];
        }
        // read a term itself
        else {
            return [expression];
        }
    }

    /** The table mapping access reads the objects through, built on its first read. */
    get mapping(): TableMapping {
        const mapping = this.cache.mapping ?? ObjectPolicy.mapping(this.#owner);
        this.cache.mapping = mapping;

        return mapping;
    }

    /** The create input fields a stack supplies each declaration. */
    get supplied(): readonly string[] {
        const { field } = this.route;
        const { ownerField } = this;

        return [
            ...(field === undefined ? [] : [field]),
            "id",
            ...(ownerField === undefined ? [] : [ownerField]),
            ...Object.keys(ObjectType.creator(this, undefined)),
            ...(this.declared.declarable ?? []),
        ];
    }

    /** State a creator in the caller fields a type's server-only creation takes. */
    static creator(
        object: ObjectType,
        subject: Subject | undefined,
    ): Record<string, ObjectReference | string | null> {
        // leave a type without creation, or one created through routes, which fill them
        const create = object.methods["create"];
        if (create === undefined || Method.isRouted(create)) {
            return {};
        }

        // state the creator in each caller field
        const fields: Record<string, ObjectReference | string | null> = {};
        for (const [name, declared] of Object.entries(object.fields)) {
            if (declared.fill === "caller" && declared.reference !== "none") {
                fields[name] = subject === undefined ? null : Subject.object(subject);
            }
        }

        return fields;
    }

    /** Read the scope an object's row has, its required text column. */
    static scopeOf(row: Row): string {
        // oxlint-disable-next-line typescript/consistent-type-assertions, typescript/no-unsafe-type-assertion -- every object table has a text scope
        return row["scope"] as string;
    }

    /** Key object types by their package-qualified types, keeping same-named ones apart. */
    static keyed(objects: readonly ObjectType[]): Readonly<Record<string, ObjectType>> {
        return Object.fromEntries(
            objects.map((object) => [ObjectTypeReference.key(object.typeReference), object]),
        );
    }

    /** List the packages of some types, each in its earliest version. */
    static packages(types: readonly ObjectType[]): PackageVersion[] {
        const packages = new Map<PackageId, PackageVersion>();
        for (const type of types) {
            const known = packages.get(type.package.id);
            if (known === undefined || Version.compare(type.package.version, known.version) < 0) {
                packages.set(type.package.id, PackageVersion.of(type.package));
            }
        }

        return [...packages.values()];
    }

    /** Compare the version of the type's package with that among some, absent without it. */
    compare(packages: readonly PackageVersion[]): "earlier" | "same" | "later" | undefined {
        // find the type's package
        const known = packages.find(({ id }) => id === this.package.id);
        if (known === undefined) {
            return undefined;
        }

        // place the type's own against it
        const order = Version.compare(this.package.version, known.version);

        return order < 0 ? "earlier" : order > 0 ? "later" : "same";
    }

    /** Find the type of a call's method among some types. */
    static find(types: readonly ObjectType[], call: Pick<Call, "type">): ObjectType | undefined {
        return types.find((type) => type.isTypeOf(call.type));
    }

    /** Resolve a recorded call against the served types, converting input to the served release. */
    static resolve(
        objects: readonly ObjectType[],
        entry: Call,
        mutates: boolean,
        site: CallSite,
    ): {
        readonly object: ObjectType;
        readonly name: string;
        readonly input: JsonObject;
    } {
        // find the object type and a method the calling code may call
        const object = ObjectType.find(objects, entry);
        const name = entry.method;
        const method = object?.hasMethod(name) === true ? object.method(name) : undefined;
        if (
            object === undefined ||
            method === undefined ||
            !CallSite.covers(site, object, method) ||
            (mutates && !method.mutates)
        ) {
            throw ObjectError.of(
                "METHOD_INVALID",
                `'${mutates ? "mutating" : "any"}' method '${Call.label(entry)}' is invalid: unknown`,
            );
        } else if (!mutates && method.mutates) {
            throw ObjectError.of(
                "PUSH_REQUIRED",
                `client push of '${Call.label(entry)}' is required: changes objects`,
            );
        }

        return { object, name, input: object.upgrade(name, entry) };
    }

    /** Write a call of a method as data, against the release of the type's package. */
    static #record<Result>(
        object: ObjectType,
        name: string,
        input: Readonly<Record<string, unknown>>,
    ): Call<Result> {
        return {
            type: object.typeReference,
            method: name,
            // oxlint-disable-next-line typescript/consistent-type-assertions, typescript/no-unsafe-type-assertion -- a method's typed input is JSON
            input: input as JsonObject,
            ...object.version(name),
        };
    }

    /** Read how stacks declare a type: a durable type with a create method, by its create input. */
    static #declarationOf(
        definition: ObjectDefinition<string, Readonly<Record<string, Method>>>,
    ): DeclarationHandler | undefined {
        return ObjectType.declares(definition) ? {} : undefined;
    }

    /** Report whether stacks can declare a definition's objects: durable ones with create. */
    static declares(
        definition: ObjectDefinition<string, Readonly<Record<string, Method>>>,
    ): boolean {
        return (
            definition.methods?.["create"] !== undefined &&
            ObjectType.storageKind(definition.storage) === "durable"
        );
    }

    /** Read the schema of one declaration: the create input with its references by name. */
    declarationSchema(): schema.Schema | undefined {
        // declare nothing of a type without a declaration
        if (this.declaration === undefined) {
            return undefined;
        }

        // take the handler's declaration, else derive it from each create input variant once, without the supplied fields
        const { supplied, stackTargets } = this;
        const derived =
            this.declaration.schema ??
            this.cache.declaration ??
            InputSchema.map(this.input("create"), (created) =>
                schema.object(
                    Object.fromEntries(
                        Object.entries(created.shape)
                            .filter(([field]) => !supplied.includes(field))
                            .map(([field, written]): [string, schema.Schema<JsonValue>] => {
                                const target = stackTargets[field];

                                // let the declaration's name fill a name it leaves out
                                return field === "name"
                                    ? [field, written.exactOptional()]
                                    : target === undefined
                                      ? [field, written]
                                      : [field, ObjectType.#stackTarget(target, written)];
                            }),
                    ),
                ),
            );
        this.cache.declaration = derived;

        return derived;
    }

    /** Read a declared reference field's schema, optional for objects and optional fields. */
    static #stackTarget(target: StackTarget, written: schema.Schema): schema.Schema<JsonValue> {
        // write one type's records by name or identifier, any object as declared, and a subject by its forms
        const declared =
            target === "object"
                ? StackObjectReference
                : target === "subject"
                  ? StackSubject
                  : StackReference.of(target.identity);
        const isOptional = target === "object" || schema.isOptional(written);

        return isOptional ? declared.exactOptional() : declared;
    }

    /** Build the input of the objects attachments point to, such as a task's tags. */
    static #attachedInput(reference: AttachedReference, isSeveral: boolean): ActionInput {
        const { attachment, target } = reference;

        return new ActionInput({
            name: attachment.object.plural,
            label: attachment.label,
            icon: attachment.object.fields[reference.field]?.icon,
            presence: "optional",
            type: {
                kind: "object",
                types: [target.typeReference],
                source: "picked",
                where: undefined,
                within: undefined,
                isSeveral,
                typesByChoice: undefined,
                under: undefined,
                initial: undefined,
                permission: undefined,
            },
        });
    }

    /** Describe an object input as a reference or an identifier. */
    static #targetInput(
        input: ActionInput,
        target: StackTarget | undefined,
        isReference: boolean,
    ): ActionInput {
        // keep a plain input
        const { name, label, presence, isNullable } = input;
        if (target === undefined || target === "subject") {
            return input;
        }
        // take an identifier
        else if (target !== "object" && !isReference) {
            const type = { kind: "text", form: "identifier", identity: target.identity } as const;

            return new ActionInput({ name, label, presence, isNullable, type });
        }

        // take a reference
        const types = target === "object" ? "any" : [target.typeReference];
        const type = {
            kind: "object",
            types,
            source: "picked",
            where: undefined,
            within: undefined,
            isSeveral: false,
            typesByChoice: undefined,
            under: undefined,
            initial: undefined,
            permission: undefined,
        } as const;

        return new ActionInput({ name, label, presence, isNullable, type });
    }

    /** The create input fields beyond reference fields whose schemas declare what they refer to. */
    get inputTargets(): Readonly<Record<string, StackTarget>> {
        // derive them once
        if (this.cache.inputTargets !== undefined) {
            return this.cache.inputTargets;
        }
        const created = Object.hasOwn(this.methods, "create")
            ? InputSchema.fields(this.input("create")).shape
            : {};

        // keep each input field
        const derived = Object.fromEntries(
            Object.entries(created).flatMap(([name, input]): [string, StackTarget][] => {
                const target = StackTarget.of(input);

                return target === undefined ? [] : [[name, target]];
            }),
        );
        this.cache.inputTargets = derived;

        return derived;
    }

    /** The create fields a declaration refers to other records by: reference and listed fields. */
    get stackTargets(): Readonly<Record<string, StackTarget>> {
        // derive them once
        if (this.cache.stackTargets !== undefined) {
            return this.cache.stackTargets;
        }

        // refer by each reference and subject field a declaration gives, keyed as created
        const created = InputSchema.fields(this.input("create")).shape;
        const supplied = new Set(this.supplied);
        const fields = Object.entries(this.declared.fields).flatMap(
            ([name, field]): [string, StackTarget][] => {
                const target = field.target?.();
                if (!(name in created) || supplied.has(name)) {
                    return [];
                } else if (target !== undefined) {
                    return [[name, target]];
                } else if (field.principals !== undefined) {
                    return [[name, "subject"]];
                }

                return [];
            },
        );

        // refer by each further create input field whose schema declares what it refers to
        const declared = Object.entries(this.inputTargets).filter(([name]) => !supplied.has(name));

        // refer to the parent, and by the listed fields
        const parent = this.parent?.object;
        const parents: [string, StackTarget][] =
            parent === undefined || parent === "any" ? [] : [["parent", parent]];

        // cache them for the type's later reads
        const derived = Object.fromEntries([...fields, ...parents, ...declared]);
        this.cache.stackTargets = derived;

        return derived;
    }

    /** The field of the reference to the objects' owner, absent for objects without an owner. */
    get ownerField(): string | undefined {
        const { ownerColumn } = this;

        return ownerColumn === undefined ? undefined : this.table[TABLE].names([ownerColumn])[0];
    }

    /** The column storing the owner relation's identifier, absent without an owner. */
    get ownerColumn(): string | undefined {
        const { owner } = this;
        if (owner === undefined) {
            return undefined;
        }

        return present(this.mapping.relations[owner], `the owner of ${this.name}`).column;
    }

    /** The permission that lists the objects: PRESENT for a presentable type, else `list`'s. */
    get listing(): Permission | undefined {
        const name = ObjectGuard.listing(this.declared, this.methods);

        return name === undefined ? undefined : ObjectType.#permission(this, name);
    }

    /** The permissions roles may grant: every one but the reserved ones. */
    get grantable(): readonly string[] {
        const reserved = this.policy.definition.reserved ?? [];

        return this.permissions.filter((name) => !reserved.includes(name));
    }

    /** The permission reading one object needs, the list method's without a get method, or none. */
    get reading(): Permission | undefined {
        const name = ObjectGuard.reading(this.methods);

        return name === undefined ? undefined : ObjectType.#permission(this, name);
    }

    /**
     * Let a new object inherit its access, without the owner and the access its creator gives it.
     *
     * The parent or the scope of an object shared through roles decides who creates it there.
     */
    inherit(values: Row): Row {
        // take the values as they are where nobody has a role: in the universe, or a scope without roles
        const isNested = (values["parent"] ?? null) !== null;
        const scopes = [this.declared.scope ?? []].flat();
        const isRoleless =
            scopes.length > 0 &&
            scopes.every(
                (scope) =>
                    scope === "universe" ||
                    (scope instanceof ObjectType && scope.roles === undefined),
            );
        if (this.roles === undefined || (isRoleless && !isNested)) {
            return values;
        }

        // leave out the owner the call fills in
        const entries = Object.entries(values).filter(([name]) => {
            const own = this.fields[name];

            return !(own?.fill === "caller" && own.relationAt(name) === "owner");
        });

        // write the access, as a type may start private
        const access = Object.hasOwn(this.fields, "access") ? { access: "open" } : {};

        return { ...Object.fromEntries(entries), ...access };
    }

    /** Build the row of an object a caller would create, absent for one who creates none. */
    newRow(caller: Subject, scope: string, id: string): Row | undefined {
        // take only a principal of the kinds each field the call fills in takes
        const filled = Object.entries(this.fields).filter(
            ([, each]) => each.fill === "caller" && each.reference !== "none",
        );
        const isTaken = filled.every(
            ([, { principals }]) => principals?.some((kind) => kind.is(caller)) ?? true,
        );
        if (!isPrincipal(caller) || !isTaken) {
            return undefined;
        }

        // fill in the caller, and the defaults of the other columns
        const definition = this.table[TABLE];
        const subject = Subject.object(caller);
        const isAuthored = Object.hasOwn(definition.columns, "createdById");
        const values = this.inherit({
            id,
            scope,
            ...Object.fromEntries(filled.map(([name]) => [name, subject])),
            ...(isAuthored ? { createdBy: subject, updatedBy: subject } : {}),
        });

        return definition.defaults(Table.values(this.table, values));
    }

    /** List the terms of a permission's expression: relations, permissions and conditions. */
    terms(permission: string): AccessExpression[] {
        return ObjectType.#terms(this.policy.definition.permissions[permission]);
    }

    /** Report whether the objects' own record decides a permission, by relation or condition. */
    isDecidedByRecord(permission: string): boolean {
        return ObjectType.#isDecidedByRecord(this, permission, new Set());
    }

    /** The conditions decided at every generation of its controlled records, by name. */
    get conditions(): readonly string[] {
        return Object.keys(this.controlled.conditions);
    }

    /** Find the condition a controller decides, absent for a controller deciding none. */
    decides(controller: string): string | undefined {
        const declared = Object.entries(this.controlled.conditions);

        return declared.find(([, each]) => each.controller === controller)?.[0];
    }

    /** The conditions that release its deleted controlled records before they go. */
    get finalizers(): readonly string[] {
        return this.controlled.finalizers;
    }

    /** The reasons of waiting decisions that only a person ends, approval among them. */
    get stalls(): readonly string[] {
        return this.controlled.stalls;
    }

    /** Read how far a controlled record is with its latest change, null where hidden. */
    progress(row: Row): Progress | null {
        const status = Controlled.status(row);

        return status === null ? null : Status.progress(status, this.conditions, this.stalls);
    }

    /** Find the condition keeping a controlled record from current, null once it is current. */
    cause(row: Row): Standing | null {
        const status = present(
            Controlled.status(row),
            "the record's status, hidden from its reader",
        );

        return Status.cause(status, this.conditions, this.stalls);
    }

    /** The conditions, finalizers and stalls of the controlled trait, read once. */
    get controlled(): ControlledDeclaration {
        const declared =
            this.cache.controlled ??
            Controlled.declared(
                this.traits.find((each) => each.trait === controlled)?.options ?? true,
            );
        this.cache.controlled = declared;

        return declared;
    }

    /** Whether a search finds the objects: stored, and declaring what to search. */
    get isSearchable(): boolean {
        // find only stored objects whose type declares what to search
        return (
            this.storage !== "ephemeral" && this.storage !== "events" && this.search !== undefined
        );
    }

    /** Whether a parent takes at most one, which is then part of it, such as a term of a page. */
    get isExtension(): boolean {
        return this.parent?.once === true;
    }

    /** Whether a search of a scope finds the objects when it names no types. */
    isSearchableIn(scope: string): boolean {
        // leave out unsearchable types and extensions
        if (!this.isSearchable || this.isExtension) {
            return false;
        }
        // find the universe's global objects
        else if (scope === Scope.universe.id) {
            return this.isGlobal;
        }
        // find a scope's own objects, by the scope type in its identifier
        else {
            const policies = ObjectScope.policies(this.scope);
            const kind = Identifier.prefix(schema.anyIdentifier().parse(scope));

            return (
                !this.isGlobal &&
                (policies.length === 0 ||
                    policies.some((policy) => policy.definition.name === kind))
            );
        }
    }

    /** Whether the objects' own table searches their text, as a searchable type's does. */
    get isTextSearched(): boolean {
        return this.table[TABLE].fullText !== undefined;
    }

    /** Cut the passage of a row's searched texts but its title that a search matches, if any. */
    excerpt(row: JsonObject, search: Search, length?: number): TextSpan[] | undefined {
        const names = this.search?.text.filter((name) => name !== this.presentation.title) ?? [];
        for (const name of names) {
            // read a long text with its nodes, and a plain one as it is
            const value = row[name] ?? [];
            const spans =
                typeof value === "string"
                    ? [{ text: value }]
                    : this.text.includes(name)
                      ? schema.array(TextSpan).parse(value)
                      : [];

            // cut the first match
            const excerpt = search.excerpt(TextSpan.lines(spans), length);
            if (excerpt !== undefined) {
                return TextSpan.excerpt(excerpt, TextSpan.nodes(spans));
            }
        }

        return undefined;
    }

    /** Decide whether the type stores records: its record trait, outside the event log. */
    isRecord(): this is ObjectOf<{ table: ObjectTable }> {
        return this.storage !== "events" && this.traits.some((applied) => applied.trait === record);
    }

    /** Decide whether deleting the objects first records it: in a trash, or for a controller. */
    defersDeletion(): this is ObjectOf<{
        table: TraitTable<{ readonly trashable: TrashableDefinition }>;
    }> {
        return this.lifecycle.defers;
    }

    /** Decide whether the type retains purged records, as its trashable trait declares. */
    isRetained(): this is ObjectOf<{
        table: TraitTable<{
            readonly trashable: TrashableDefinition & { readonly retain: "record" };
        }>;
    }> {
        return this.lifecycle.trashable?.retain === "record";
    }

    /** List the fields a declaration sets, its create input's, which its manager owns. */
    declaredFields(): ReadonlySet<string> {
        this.cache.declaredFields ??= new Set(
            Object.keys(InputSchema.fields(this.input("create")).shape).filter(
                (field) => !this.supplied.includes(field),
            ),
        );

        return this.cache.declaredFields;
    }

    /** The collection declaring the type's records: its declaration's, else its plural. */
    get collection(): string {
        return this.declaration?.collection ?? this.plural;
    }

    /** Report whether stacks can declare the type's records, which then have manager columns. */
    isDeclarable(): this is ObjectOf<{ table: ManagedTable }> {
        return (
            this.declaration !== undefined && "managerInstallationId" in this.table[TABLE].columns
        );
    }

    /** Attach code to the type, as `defineHandler` and `defineServer` do: methods and jobs. */
    implement<Self extends ObjectType>(this: Self, implementation: ObjectServer<Self>): Self;
    /**
     * Implement the type, the replica sharing its table, methods and policy, adding handlers.
     *
     * NOTE #Architecture: the one stated type of handler maps, as oRPC's router implementation.
     */
    implement(this: ObjectType, implementation: ObjectServer): ObjectType {
        // leave ephemeral and external objects off the controllers
        const { controllers, cursors, declaration } = implementation;
        const isReactive = controllers !== undefined || cursors !== undefined;
        if (isReactive && this.storage !== "durable") {
            throw new TypeError(
                `${this.storage} object '${this.name}' cannot have controllers or cursors`,
            );
        }

        // replicate the type with its handlers, sharing its procedures and wrapping the handlers on first use
        const copy = ObjectType.#copy(
            this,
            {
                ...(controllers === undefined ? {} : { controllers }),
                ...(cursors === undefined ? {} : { cursors }),
                ...(declaration === undefined ? {} : { declaration }),
            },
            "share",
        );

        return Object.assign(copy, {
            derived: {
                ...copy.derived,
                methods: once(() => ObjectType.#handled(this, implementation.methods ?? {})),
            },
        });
    }

    /** Wrap each given method's handler, refusing a handler of no method. */
    static #handled(
        type: ObjectType,
        handlers: Readonly<Record<string, Handler | undefined>>,
    ): Readonly<Record<string, Method>> {
        const methods: Record<string, Method> = { ...type.methods };
        for (const [name, handler] of Object.entries(handlers)) {
            const declared = methods[name];
            if (declared === undefined) {
                throw new TypeError(`object '${type.name}' does not have a method '${name}'`);
            } else if (handler !== undefined) {
                methods[name] = Method.handled(declared, handler);
            }
        }

        return methods;
    }

    /** The phases with code attached to the type's methods, by method name. */
    get phases(): Readonly<Record<string, readonly MethodPhase[]>> {
        return Object.fromEntries(
            Object.entries(this.methods).flatMap(([name, declared]) => {
                const phases = Method.phases(declared);

                return phases.length === 0 ? [] : [[name, phases]];
            }),
        );
    }

    /** Find why a member that a release parses on first use is invalid, absent for a valid type. */
    findInvalid(): Error | undefined {
        try {
            void this.presentation;
            void this.search;

            return undefined;
        } catch (error) {
            if (!(error instanceof schema.Error || error instanceof TypeError)) {
                throw error;
            }

            return ObjectError.of(
                "DECLARATION_INVALID",
                `object type '${ObjectTypeReference.key(this.typeReference)}' is invalid: ${error.message}`,
                { cause: error },
            );
        }
    }

    /** Require valid members and traits once, as describing or serving the type does. */
    requireValid(): void {
        if (!this.isValid) {
            ObjectType.#validate(this);
            ObjectType.#guards(this, this.guard, Object.entries(this.fields));
            this.isValid = true;
        }
    }

    /** Replicate the object type with some members changed, sharing its table. */
    with<Self extends ObjectType>(
        this: Self,
        changes: Partial<
            Pick<Self, "methods" | "controllers" | "cursors" | "declaration" | "attachments">
        >,
    ): Self {
        // keep the table on new attachments
        const { attachments: hosted, ...rest } = changes;
        const kept =
            hosted === undefined
                ? {}
                : {
                      methods: this.methods,
                      declaration: this.declaration,
                      definition: this.definition,
                      attachments: ObjectType.#attachments(hosted),
                  };

        return ObjectType.#copy(this, { ...kept, ...rest }, "derive");
    }

    /** Copy an object type with some members changed and the given cache. */
    static #copy<Type extends ObjectType>(
        type: Type,
        changes: Partial<
            Pick<
                Type,
                "methods" | "controllers" | "cursors" | "declaration" | "definition" | "attachments"
            >
        >,
        members: "share" | "derive",
    ): Type {
        // construct the copy with its attachments
        const { methods, definition, attachments: hosted, controllers, cursors } = changes;
        const declared =
            hosted === undefined ? type.declared : { ...type.declared, attachments: hosted };
        const constructed = new ObjectType(type.package, declared, type.assembler);
        const copy: Type = Object.assign(constructed, type, {
            declared,
            ...(controllers === undefined ? {} : { controllers }),
            ...(cursors === undefined ? {} : { cursors }),
            cache: members === "share" ? type.cache : ObjectCache.empty(),
            origin: members === "share" ? (type.origin ?? type) : undefined,
            isValid: false,
        });
        const given = {
            ...(methods === undefined ? {} : { methods: () => methods }),
            ...(definition === undefined ? {} : { definition: () => definition }),
            ...("declaration" in changes ? { declaration: () => changes.declaration } : {}),
        };

        return Object.assign(copy, {
            derived:
                members === "share"
                    ? { ...type.derived, ...given }
                    : ObjectType.#derive(copy, given),
        });
    }

    /** Assemble an object type from its definition, its table and methods built. */
    static assemble(
        owner: PackageVersion,
        definition: ObjectDefinition & {
            readonly table: Table;
            readonly methods: Readonly<Record<string, Method>>;
            readonly source: ObjectDefinition;
        },
    ): ObjectType {
        return new ObjectType(owner, ObjectType.#declared(definition), {
            methods: () => definition.methods,
            definition: (methods) => ObjectType.#assembled(owner, { ...definition, methods }),
        });
    }

    /** List a definition's fields by what callers may do with them, and its event kind. */
    static #assembled(
        owner: PackageVersion,
        definition: ObjectDefinition & {
            readonly table: Table;
            readonly methods: Readonly<Record<string, Method>>;
            readonly source: ObjectDefinition;
        },
    ): ObjectAssembly {
        // list the fields by what callers may do with them
        const fields = Object.entries(definition.fields ?? {});
        const created = fields
            .filter(([, declared]) => declared.written === true || declared.written === "create")
            .map(([name]) => name);
        const written = fields
            .filter(([, declared]) => declared.written !== false)
            .map(([name]) => name);
        const updated = fields
            .filter(([, declared]) => declared.written === true)
            .map(([name]) => name);
        const states = fields
            .filter(
                ([, declared]) =>
                    declared.machine !== undefined && declared.machine.moves !== "any",
            )
            .map(([name]) => name);

        // refuse an update of a field written only at creation
        const changing = Object.entries(definition.methods).find(
            ([, declared]) =>
                (declared.kind === "update" || declared.kind === "updateMany") &&
                (declared.fields ?? []).some(
                    (name) => definition.fields?.[name]?.written === "create",
                ),
        );
        if (changing !== undefined) {
            throw new TypeError(
                `object '${definition.name}' updates an immutable field in method '${changing[0]}'`,
            );
        }
        const texts = fields
            .filter(([, declared]) => declared.type === "text")
            .map(([name]) => name);
        const rollups = Object.fromEntries(
            fields.flatMap(([name, { expression }]) =>
                expression === undefined ? [] : [[name, expression]],
            ),
        );

        // list the sensitive columns
        const sensitive = Object.entries(definition.table[TABLE].columns)
            .filter(([, column]) => column.definition.classification === "sensitive")
            .map(([name]) => name);

        return {
            table: definition.table,
            methods: definition.methods,
            created,
            written,
            updated,
            states,
            sensitive,
            text: texts,
            rollups,
            events: ObjectType.#eventKind(owner, definition),
        };
    }

    /** Declare a definition as a type keeps it: identity and lists present, revision attached. */
    static #declared(
        definition: ObjectDefinition & { readonly source: ObjectDefinition },
    ): ObjectDeclared {
        // refuse a junction that joins other than two types, each by one reference
        const references = Object.values(definition.fields ?? {}).filter(
            (declared) => declared.target !== undefined,
        );
        if (definition.isJunction === true && references.length !== 2) {
            throw new TypeError(
                `object '${definition.name}' is a junction, so it references exactly two types, not ${references.length}`,
            );
        }

        return {
            ...definition,
            identity: definition.identity ?? definition.name,
            scope: definition.scope ?? [],
            fields: definition.fields ?? {},
            attachments: ObjectType.#attachments(definition.attachments ?? []),
            indexes: definition.indexes ?? {},
        };
    }

    /** List the declared attachments and those of the types each comes with, once per type. */
    static #attachments(declared: readonly Attachment[]): Attachment[] {
        // add each type an attachment comes with, once, by the attachment's permission
        const found = [...declared];
        const known = new Set(found.map((attachment) => attachment.object.sqlName));
        for (let index = 0; index < found.length; index++) {
            const { by, with: types } = nth(found, index);
            for (const type of types) {
                if (!known.has(type.sqlName)) {
                    known.add(type.sqlName);
                    found.push(type.attach({ by }));
                }
            }
        }

        return found;
    }

    /** List the types some types refer to, transitively, leaving out the given ones. */
    static dependencies(objects: readonly ObjectType[]): ObjectType[] {
        // walk the references of each type found
        const found: ObjectType[] = [];
        const known = new Set(objects.map((type) => type.sqlName));
        const pending = objects.flatMap((type) => type.dependencies);
        for (let type = pending.shift(); type !== undefined; type = pending.shift()) {
            if (!known.has(type.sqlName)) {
                known.add(type.sqlName);
                found.push(type);
                pending.push(...type.dependencies);
            }
        }

        return found;
    }

    /** List each type once, the first of its copies. */
    static distinct(types: readonly ObjectType[]): ObjectType[] {
        const first = new Map<string, ObjectType>();
        for (const type of types) {
            if (!first.has(type.sqlName)) {
                first.set(type.sqlName, type);
            }
        }

        return [...first.values()];
    }

    /** Require an object's table to be logged. */
    static #requireLogged(table: Table): void {
        if (table[TABLE].retention === "none") {
            throw new TypeError(`object table is not logged: '${table[TABLE].name}'`);
        }
    }

    /** List the object types among a definition's scopes, leaving out the universe and policies. */
    static #scopeTypes(scope: ObjectScope | readonly ObjectScope[]): ObjectType[] {
        const scopes: readonly ObjectScope[] = [scope].flat();

        return scopes.filter((type) => type instanceof ObjectType);
    }

    /** List the tables of the objects: the event log's, else the type's and its text's. */
    static #databaseTables(type: ObjectType): readonly Table[] {
        // store events in the event log's tables, and ephemeral and external rows only in their table
        const { events } = type.definition;
        if (events !== undefined) {
            return eventTables([events]);
        } else if (type.storage !== "durable") {
            return [type.table];
        }

        return [type.table, ...(type.text.length === 0 ? [] : [textChunkTable, textNodeTable])];
    }

    /** Derive a type's members, each once on first use, the given ones as they are. */
    static #derive<Configuration extends ObjectConfiguration>(
        type: ObjectType<Configuration>,
        given: Partial<
            Pick<ObjectDerived<Configuration>, "definition" | "methods" | "declaration">
        >,
    ): ObjectDerived<Configuration> {
        // derive the methods, then the definition over them, each once
        const declaredMethods = once(type.assembler.methods);
        const withMethods = () => ({ ...type.declared, methods: declaredMethods() });
        const definition =
            given.definition ??
            once(() => {
                // derive the table and field lists over the methods, then require them sound
                const assembled = type.assembler.definition(declaredMethods());
                ObjectType.#requireLogged(assembled.table);
                ObjectType.#requireConversions(withMethods());

                return assembled;
            });

        return {
            definition,
            methods: given.methods ?? declaredMethods,
            access: once(() => ObjectPolicy.policy(type, withMethods(), type.package)),
            declaration: given.declaration ?? once(() => ObjectType.#declarationOf(withMethods())),
            scopes: once(() => ObjectType.#scopeTypes(type.declared.scope)),
            presets: once(
                () =>
                    new Map(
                        Object.entries(type.declared.presets ?? {}).map(([name, preset]) => [
                            name,
                            new Preset(name, preset),
                        ]),
                    ),
            ),
            setterMethods: once(() => type.#setters()),
            setters: once(
                () =>
                    new Map([
                        ...[...type.derived.setterMethods()].map(
                            ([input, method]) => [input, type.#setter(input, method)] as const,
                        ),
                        ...type.#rollupSetters(),
                    ]),
            ),
            methodActions: once(
                () =>
                    new Map(
                        Object.keys(type.methods).flatMap((name) => {
                            // title the method when clients call it on an object
                            const title = type.actionTitle(name);

                            return !type.#isClientMethod(name) ||
                                title === undefined ||
                                type.method(name).isHidden === true
                                ? []
                                : [[name, type.#action(name, title)] as const];
                        }),
                    ),
            ),
            actions: once(
                () =>
                    new Map(
                        [
                            ...type.derived.methodActions().values(),
                            ...type.setters(),
                            ...type.attachers(),
                        ].map((action) => [DeclarationReference.key(action.reference), action]),
                    ),
            ),
            propertyUpdate: once(() =>
                Object.keys(type.methods).find(
                    (name) =>
                        type.method(name).kind === "update" &&
                        type.#isClientMethod(name) &&
                        type.hasInput(name, PROPERTIES_FIELD),
                ),
            ),
            matchers: once(() => type.#matchers()),
            parent: once(() => ObjectType.#nestedParent(type, withMethods())),
            roles: once(() => Shareable.of(type.declared)),
            presentation: once(() => Presentable.of(type.declared)),
            ordering: once(() => Orderable.of(type.declared)),
            numbering: once(() => Numbered.of(type.declared)),
            search: once(() => Searchable.of(type.declared)),
            idSchema: once(() => schema.identifier(type.declared.identity)),
            address: once(() => new ObjectAddress(type)),
            tables: once(() => ObjectType.#databaseTables(type)),
        };
    }

    /** Require valid methods, fields, scopes, indexes and traits. */
    static #validate(type: ObjectType): void {
        // derive every member, refusing what a derivation refuses, then require the policy and members
        for (const derive of Object.values<() => unknown>(type.derived)) {
            derive();
        }
        type.policy.requireValid();
        ObjectType.#requireMethods(type);
        ObjectType.#requireRollups(type);
        ObjectType.#requireKeys(type);
        ObjectType.#requireScopes(type);
        ObjectType.#requireIndexes(type);
        ObjectType.#requireOwner(type);
        ObjectType.#requireStorage(type, type.traits);
        ObjectType.#requireRoutes(type);
        ObjectType.#requireLabels(type);

        // let each trait validate its options
        for (const { trait, options } of type.traits) {
            trait.validate?.(options, type);
        }
    }

    /** Require a label for each property and card field the presentation declares. */
    static #requireLabels(type: ObjectType): void {
        // check the declared properties and card fields
        const { card = [] } = type.presentation;
        const properties = type.presentation.properties === undefined ? [] : type.properties;
        const unlabeled = [...properties, ...card].find((name) => type.label(name) === undefined);
        if (unlabeled !== undefined) {
            throw new TypeError(`object '${type.name}' presents '${unlabeled}' without a label`);
        }
    }

    /** Refuse two public methods answering one route, which a router would send to one of them. */
    static #requireRoutes(type: ObjectType): void {
        const routes = new Map<string, string>();
        for (const [name, declared] of Object.entries(type.methods)) {
            // leave off the methods clients cannot call, which no route answers
            if (!Method.isRouted(declared)) {
                continue;
            }

            // refuse a method and path another method answers already
            const { route } = type.procedure(name);
            const key = `${route.method} ${route.path}`;
            const earlier = routes.get(key);
            if (earlier !== undefined) {
                throw new TypeError(
                    `object '${type.name}' methods '${earlier}' and '${name}' both handle '${key}'`,
                );
            }
            routes.set(key, name);
        }
    }

    /** Require each conversion keyed by an edition. */
    static #requireConversions(
        definition: ObjectDefinition<string, Readonly<Record<string, Method>>>,
    ): void {
        // require each method's conversions keyed by editions
        for (const [name, declared] of Object.entries(definition.methods ?? {})) {
            Edition.require(declared.convert ?? {}, `${definition.name}.${name}`);
        }

        // require the object's conversions keyed by editions
        Edition.require(definition.convert ?? {}, definition.name);
    }

    /** Require client method names functions lack, and declared permissions. */
    static #requireMethods(type: ObjectType): void {
        // refuse client method names functions have
        const shadowed = Object.entries(ObjectType.#methodsOf(type)).find(
            ([name, declared]) =>
                Method.isRouted(declared) &&
                Object.getOwnPropertyNames(Function.prototype).includes(name),
        )?.[0];
        if (shadowed !== undefined) {
            throw new TypeError(
                `object '${type.name}' has method '${shadowed}', which is already a function property`,
            );
        }

        // require declared permissions and valid methods
        const methods = ObjectType.#methodsOf(type);
        for (const declared of Object.values(methods)) {
            if (!type.permissions.includes(declared.permission)) {
                throw new TypeError(
                    `object '${type.name}' has no permission '${declared.permission}'`,
                );
            }
            declared.validate?.(type);

            // require the fields a method's condition compares, rollups among them
            const [related] = Predicate.relations(type.#conditionOf(declared));
            if (related !== undefined) {
                throw new TypeError(
                    `object '${type.name}' does not have a field '${related.via}', which a method's condition compares`,
                );
            }

            // require the unique key a method finds its object by
            if (declared.key !== undefined) {
                type.keyOf(declared.key);
            }
        }

        // require the methods that move a state, whose transitions clients do not call
        const moves = Object.values(type.fields).flatMap(({ machine }) =>
            Object.entries(machine?.transitions ?? {}),
        );
        for (const [name, { method, to, visibility }] of moves) {
            if (method === undefined) {
                continue;
            } else if (!Object.hasOwn(methods, method)) {
                throw new TypeError(
                    `object '${type.name}' moves to '${to}' by '${method}', which is not a method of it`,
                );
            } else if (visibility === undefined || visibility === "client") {
                throw new TypeError(
                    `object '${type.name}' moves to '${to}' by '${method}', but clients call its transition '${name}'`,
                );
            }
        }

        // require the method that marks an object as read
        const { unread } = type.presentation;
        if (unread !== undefined && !Object.hasOwn(methods, unread.read)) {
            throw new TypeError(
                `object '${type.name}' marks as read by '${unread.read}', which is not a method of it`,
            );
        }

        // require a permission for each description
        const described = Object.keys(type.declared.descriptions ?? {});
        const undescribable = described.find((name) => !type.permissions.includes(name));
        if (undescribable !== undefined) {
            throw new TypeError(`object '${type.name}' describes no permission '${undescribable}'`);
        }

        // require the permission of the type's guard
        const guard = type.guard;
        if (guard !== undefined && !type.permissions.includes(guard.read)) {
            throw new TypeError(`object '${type.name}' guard has no permission '${guard.read}'`);
        }

        // require the permissions guarding fields
        for (const [name, declared] of Object.entries(type.fields)) {
            for (const permission of [declared.access?.read, declared.access?.write]) {
                if (permission !== undefined && !type.permissions.includes(permission)) {
                    throw new TypeError(
                        `object '${type.name}' field '${name}' has no permission '${permission}'`,
                    );
                }
            }
        }
    }

    /** Require method inputs without rollup fields, which reads compute. */
    static #requireRollups(type: ObjectType): void {
        // refuse rollup fields in method inputs
        for (const [name, declared] of Object.entries(ObjectType.#methodsOf(type))) {
            const { input } = declared;
            const variants = input instanceof schema.Union ? input.options : [input];
            const written = variants.flatMap((variant) =>
                variant instanceof schema.Object ? Object.keys(variant.shape) : [],
            );
            const rolled = written.find((field) => type.fields[field]?.type === "rollup");
            if (rolled !== undefined) {
                throw new TypeError(
                    `method '${name}' of '${type.name}' cannot write rollup field '${rolled}'`,
                );
            }
        }
    }

    /** Refuse a field holding the key of a field the type lacks. */
    static #requireKeys(type: ObjectType): void {
        const broken = Object.entries(type.fields).find(
            ([, field]) => field.referenced !== undefined && !(field.referenced in type.fields),
        );
        if (broken !== undefined) {
            throw new TypeError(
                `field '${broken[0]}' of '${type.name}' holds the key of '${String(broken[1].referenced)}', which it lacks`,
            );
        }
    }

    /** Require readable scope types and valid local object scopes. */
    static #requireScopes(type: ObjectType): void {
        // refuse a containment grant on a type that lives only in the universe, without principals
        const contained = Object.entries(type.policy.definition.permissions).find(
            ([, expression]) => ObjectType.#grantsContainment(expression),
        );
        if (type.isUniverseOnly && contained !== undefined) {
            throw new TypeError(
                `object '${type.name}' is in the universe, which has no principals: contained() in its '${contained[0]}' permission allows no one`,
            );
        }

        // require each scope type to be a readable scope
        for (const scope of type.storage === "local" ? [] : type.scopes) {
            // require a scope type
            if (scope.policy.definition.scope !== true) {
                throw new TypeError(
                    `object '${type.name}' is in '${scope.name}', which is not a scope`,
                );
            }
            // refuse a scope without the read permission
            else if (!scope.permissions.includes(SCOPE_READ)) {
                throw new TypeError(
                    `object '${type.name}' is in '${scope.name}', which has no '${SCOPE_READ}' permission`,
                );
            }
        }
    }

    /** Require each index over logged fields, unique within an enclosing scope or the universe. */
    static #requireIndexes(type: ObjectType): void {
        const { logged, composites } = type.table[TABLE];
        for (const [name, declared] of Object.entries(type.indexes)) {
            // find a missing or unlogged field beside the identifier, and the scope the keys are unique within
            const across = declared.across();
            const missing = declared.on.find(
                (field) => field !== "id" && !Object.hasOwn(type.fields, field),
            );
            const unlogged = declared.on.find(
                (field) => !Object.hasOwn(logged, composites[field]?.keyColumn ?? field),
            );
            const isEnclosing =
                across instanceof ObjectType
                    ? type.ancestors.some((ancestor) => ancestor.same(across))
                    : across === universe;

            // refuse each defect
            if (missing !== undefined) {
                throw new TypeError(`index '${name}' of '${type.name}' has no field '${missing}'`);
            } else if (unlogged !== undefined) {
                throw new TypeError(
                    `index '${name}' of '${type.name}' has unlogged field '${unlogged}'`,
                );
            } else if (!isEnclosing) {
                throw new TypeError(
                    `index '${name}' of '${type.name}' must be unique within the universe or a scope type enclosing its objects`,
                );
            }
        }
    }

    /** Require an owner to be the relation of a plain reference field. */
    static #requireOwner(type: ObjectType): void {
        const { owner } = type;
        const field = Object.entries(type.fields).find(
            ([property, each]) => Casing.kebab(each.relationAt(property)) === owner,
        )?.[1];
        if (owner !== undefined && (field?.type !== "reference" || field.target === undefined)) {
            throw new TypeError(
                `object '${type.name}' takes its owner from '${owner}', but no reference relates it`,
            );
        }
    }

    /** Read the kind of a written storage, durable when absent. */
    static storageKind(written: ObjectDefinition["storage"]): ObjectStorage {
        return typeof written === "object" ? written.kind : (written ?? "durable");
    }

    /** Map each guarded column to its read permission: the fields' own, then the type's. */
    static #guards(
        definition: Pick<ObjectDefinition, "name"> & { readonly table: Table },
        guard: ObjectGuard | undefined,
        fields: readonly (readonly [string, Field])[],
    ): Readonly<Record<string, string>> {
        // read a field's columns: a reference's, else its own or its text, refusing others
        const { columns, composites } = definition.table[TABLE];
        const texts = new Set(
            fields.flatMap(([name, field]) => (field.type === "text" ? [name] : [])),
        );
        const stored = (name: string): readonly string[] => {
            // refuse a field stored nowhere
            const composite = composites[name];
            const isStored = texts.has(name) || Object.hasOwn(columns, name);
            if (composite === undefined && !isStored) {
                throw new TypeError(`object '${definition.name}' guard names no field '${name}'`);
            }

            return composite?.columns ?? [name];
        };

        // take each field's own read guard on its columns, or on its text
        const guards: Readonly<Record<string, string>> = Object.fromEntries(
            fields.flatMap(([name, declared]) => {
                const read = declared.access?.read;

                return read === undefined ? [] : stored(name).map((each) => [each, read]);
            }),
        );
        // apply the type's guard to the other columns
        const shown = new Set(["id", "scope", ...(guard?.except.flatMap(stored) ?? [])]);
        const guarded = (column: string) =>
            guards[column] ?? (guard === undefined || shown.has(column) ? undefined : guard.read);

        // list the guards in column order, then the texts
        return Object.fromEntries(
            [...Object.keys(columns), ...texts].flatMap((column) => {
                const read = guarded(column);

                return read === undefined ? [] : [[column, read]];
            }),
        );
    }

    /** Build the event log's kind of an events type, none for another storage. */
    static #eventKind(
        owner: PackageVersion,
        definition: Pick<ObjectDefinition, "name" | "storage" | "fields"> & {
            readonly table: Table;
        },
    ): EventKind | undefined {
        // derive no kind for another storage, and require the event columns
        const { name, table, fields = {} } = definition;
        const written = definition.storage;
        if (typeof written !== "object") {
            return undefined;
        } else if (!EventTable.is(table)) {
            throw new TypeError(`events object '${name}' is missing the event columns`);
        }

        // read the keys from the key columns' JSON forms
        const keys = Object.fromEntries(
            Object.entries(table[TABLE].columns)
                .filter(([column]) => !EVENT_COLUMNS.has(column))
                .map(([column, builder]) => [
                    column,
                    builder.definition.nullable
                        ? schema.nullable(builder.definition.json)
                        : builder.definition.json,
                ]),
        );

        return new EventKind({
            package: owner,
            name,
            table,
            keys: schema.object(keys),
            data: table.data.definition.json,
            delivery: written.delivery,
            policy: {
                flush: {
                    maxAge: Duration.milliseconds(written.flush.maxAge),
                    maxRows: written.flush.maxRows,
                },
                retention: Duration.milliseconds(written.retention),
            },
            ...(written.isLocked === undefined ? {} : { isLocked: written.isLocked }),
            ...(written.subject === undefined
                ? {}
                : { subject: ObjectType.#subjectKeys(name, fields, written.subject) }),
            ...(written.distribution === undefined ? {} : { distribution: written.distribution }),
        });
    }

    /** List the key columns of an event's person: a reference's columns, else a text field. */
    static #subjectKeys(
        name: string,
        fields: Readonly<Record<string, Field>>,
        property: string,
    ): readonly string[] {
        // take an object or principal reference's columns, an identifier reference's, or a text field
        const field = fields[property];
        if (field?.reference === "object") {
            const { packageId, type, scope, id } = Field.columnsOf(property);

            return [packageId, type, scope, id];
        } else if (field?.reference === "identifier") {
            return [`${property}Id`];
        } else if (field?.type === "string") {
            return [property];
        }

        throw new TypeError(`events object '${name}' has no person field '${property}'`);
    }

    /** Refuse durable-only declarations, writes and work on ephemeral, external, local objects. */
    static #requireStorage(type: ObjectType, traits: readonly TraitInstance[]): void {
        // read the declarations the storage refuses
        const refused = ObjectType.#refusedDeclarations(type.declared, traits, type.storage);

        // refuse relationships on objects outside the durable database, which deletes them with their object
        const relating = Object.entries(ObjectType.#methodsOf(type)).find(
            ([, declared]) => declared.relate !== undefined,
        );
        if (type.storage !== "durable" && relating !== undefined) {
            throw new TypeError(
                `${type.storage} object '${type.name}' cannot relate its creation in method '${relating[0]}'`,
            );
        }

        // refuse the event log without its settings
        if (type.storage === "events" && type.events === undefined) {
            throw new TypeError(`events object '${type.name}' has no storage settings`);
        }

        // refuse declarations the storage takes none of, and writes but the package's own and an events type's appends
        if (type.storage === "external" || type.storage === "events") {
            const isAppend = (kind: MethodKind) =>
                type.storage === "events" && (kind === "create" || kind === "createMany");
            const writing = Object.entries(ObjectType.#methodsOf(type)).find(
                ([, declared]) =>
                    declared.mutates &&
                    declared.visibility !== "package" &&
                    !isAppend(declared.kind),
            );
            if (refused.length > 0) {
                throw new TypeError(
                    `${type.storage} object '${type.name}' cannot have '${refused[0]}'`,
                );
            } else if (writing !== undefined) {
                throw new TypeError(
                    `${type.storage} object '${type.name}' cannot write in method '${writing[0]}'`,
                );
            }
        }
        // refuse durable declarations and external work on ephemeral objects
        else if (type.storage === "ephemeral") {
            const external = Object.entries(ObjectType.#methodsOf(type)).find(
                ([, declared]) => declared.prepare !== undefined || Method.settles(declared),
            );
            if (refused.length > 0) {
                throw new TypeError(`ephemeral object '${type.name}' cannot have '${refused[0]}'`);
            } else if (external !== undefined) {
                throw new TypeError(
                    `ephemeral object '${type.name}' cannot do external work in method '${external[0]}'`,
                );
            }
        }
        // refuse durable declarations, work beyond the client and several scopes on local objects
        else if (type.storage === "local") {
            ObjectType.#requireLocal(type, refused);
        }
    }

    /** Refuse declarations, off-client methods and several scope types on local objects. */
    static #requireLocal(type: ObjectType, refused: readonly string[]): void {
        // refuse prepared and settled work, and a record method declared to run only on the server
        const remote = Object.entries(ObjectType.#methodsOf(type)).find(
            ([, declared]) =>
                (!declared.isPredicted && declared.kind !== "custom") ||
                declared.prepare !== undefined ||
                Method.settles(declared),
        );
        if (refused.length > 0) {
            throw new TypeError(`local object '${type.name}' cannot have '${refused[0]}'`);
        } else if (remote !== undefined) {
            throw new TypeError(
                `local object '${type.name}' cannot run method '${remote[0]}' outside the client`,
            );
        } else if (!(type.scope instanceof ObjectType)) {
            throw new TypeError(`local object '${type.name}' must belong to one scope type`);
        }
    }

    /** Declare an object type from a definition, deriving its table, traits and methods. */
    static declare(
        input: ObjectInput,
        module: ModuleMetadata | undefined,
        description?: ObjectDescription,
    ): ObjectType {
        // collect the traits, adding what the roles define, and take the built methods
        const owner = ModuleMetadata.require(module, "defineObject").package;
        const { methods: defined, ...written } = input;
        const built =
            defined === undefined
                ? undefined
                : Object.fromEntries(
                      Object.entries(defined).filter(
                          (entry): entry is [string, Method] => entry[1] !== false,
                      ),
                  );

        // refuse a verb only collections have, leaving get and list to the type's HTTP API
        const taken = Object.keys(built ?? {}).find((name) =>
            [...COLLECTION_ONLY_READS, ...COLLECTION_ONLY_WRITES].some((verb) => verb === name),
        );
        if (taken !== undefined) {
            throw ObjectError.of(
                "METHOD_INVALID",
                `method '${taken}' of object '${written.name}' is invalid: reserved for collections`,
            );
        }

        // refuse a list method under another name
        const misnamed = Object.entries(built ?? {}).find(
            ([name, method]) => method.kind === "list" && name !== LIST_METHOD,
        );
        if (misnamed !== undefined) {
            throw ObjectError.of(
                "METHOD_INVALID",
                `method '${misnamed[0]}' of object '${written.name}' is invalid: must be named '${LIST_METHOD}'`,
            );
        }
        const expanded = Customizable.expand(
            Numbered.expand(
                Orderable.expand(
                    Presentable.expand(
                        Shareable.expand(
                            Provisioned.expand({
                                ...written,
                                ...(built === undefined ? {} : { methods: built }),
                            }),
                        ),
                    ),
                ),
            ),
        );

        // constrain references, except the indexes of events
        const fields = expanded.fields ?? {};
        const constraints = expanded.constraints ?? {};
        const isEvent = ObjectType.storageKind(expanded.storage) === "events";
        const references = Object.entries(fields)
            .flatMap(([name, field]) => Object.entries(field.constraints(name)))
            .filter(([, constraint]) => !isEvent || constraint.kind !== "index");
        const definition = {
            ...expanded,
            fields,
            constraints: { ...Object.fromEntries(references), ...constraints },
        };
        const foreign = definition.mapping?.table;
        const traits = ObjectType.#traitsOf(definition);

        // refuse options a foreign table takes none of
        const refused = FOREIGN_REFUSED.find((key) => written[key] !== undefined);
        if (foreign !== undefined && refused !== undefined) {
            throw new TypeError(
                `object '${definition.name}' over a foreign table cannot have '${refused}'`,
            );
        }

        // nest objects over a foreign table only through a parent relation on the parent identifier column
        const isUnparented = definition.mapping?.relations["parent"]?.column !== "parentId";
        if (foreign !== undefined && written.nested !== undefined && isUnparented) {
            throw new TypeError(
                `object '${definition.name}' over a foreign table has no parent relation to nest through`,
            );
        }

        // keep the definition as declared, deriving trait methods and the table on first use
        const source = { ...written, ...(built === undefined ? {} : { methods: built }) };

        // build the type, whose trait fields refer to it once assembled
        const type: ObjectType = new ObjectType(
            owner,
            ObjectType.#declared({ ...definition, source }),
            {
                methods: () => {
                    // add trait methods, but those the definition declares or removes
                    const declared: Readonly<Record<string, Method>> = definition.methods ?? {};

                    // derive trait methods in order, so later traits read the methods before them
                    const traitMethods: Record<string, Method> = {};
                    for (const { trait } of traits) {
                        const before = { ...declared, ...traitMethods };
                        const options = trait.options({ ...definition, methods: before });
                        const derived =
                            options === undefined
                                ? {}
                                : trait.methods(options, { ...defined, ...before });
                        for (const [name, traitMethod] of Object.entries(derived)) {
                            traitMethods[name] = Method.declared(traitMethod);
                        }
                    }

                    // let a declarable type's managers detach its records from their declarations and attach them again
                    const isDeclarable = ObjectType.declares({
                        ...definition,
                        methods: { ...declared, ...traitMethods },
                    });
                    const managing = isDeclarable
                        ? {
                              detach: Method.declared(Declarable.detach),
                              attach: Method.declared(Declarable.attach),
                          }
                        : {};

                    // derive undo for a stored type with an invertible client method
                    const storage = ObjectType.storageKind(definition.storage);
                    const composed = { ...declared, ...traitMethods, ...managing };
                    const isInvertible =
                        (storage === "durable" || storage === "local") &&
                        Object.values(composed).some(
                            (method) =>
                                Method.isUndoable(method, composed) && Method.isRouted(method),
                        );
                    const undoing = isInvertible ? { undo: Method.declared(Undoable.undo) } : {};
                    const derived = [traitMethods, managing, undoing].flatMap((methods) =>
                        Object.keys(methods),
                    );
                    const clash = derived.find((name) => Object.hasOwn(defined ?? {}, name));
                    if (clash !== undefined) {
                        throw new TypeError(
                            `object '${definition.name}' declares or removes method '${clash}', but a trait derives it`,
                        );
                    }

                    return { ...composed, ...undoing };
                },
                definition: (methods) => {
                    // derive the table, which a tree's parent refers to this type for
                    const packageId = (definition.represents?.package ?? owner).id;
                    const table =
                        foreign ??
                        ObjectTable.derive(
                            { ...definition, methods },
                            traits,
                            packageId,
                            module,
                            () => type,
                        );

                    return ObjectType.#assembled(owner, { ...definition, table, methods, source });
                },
            },
        );

        // remember the description it is declared from
        if (description !== undefined) {
            type.cache.description = description;
        }

        return type;
    }

    /** List the traits in application order, read at use as traits import this module. */
    static #traits(): readonly TraitBehavior<unknown>[] {
        return [
            record,
            readable,
            nested,
            transitions,
            trashable,
            archivable,
            mergeable,
            templated,
            expiring,
            published,
            controlled,
            shareable,
            suspendable,
            verifiable,
            snoozable,
            fencing,
            bindable,
            attachments,
            tracked,
            authored,
            text,
            searchable,
            addressable,
            orderable,
            movable,
            numbered,
            series,
            customizable,
            timed,
            presentableTrait,
        ];
    }

    /** List a definition's traits with their options, readable alone over a foreign table. */
    static #traitsOf(definition: ObjectDefinition): TraitInstance[] {
        // take the traits that leave a foreign table as it is, else every trait
        const taken = definition.mapping === undefined ? ObjectType.#traits() : [presentableTrait];
        const traits = taken.flatMap((trait) => {
            const options = trait.options(definition);

            return options === undefined ? [] : [{ trait, options }];
        });

        return definition.mapping === undefined
            ? traits
            : [{ trait: readable, options: {} }, ...traits];
    }

    /** Read an object type's methods by name, as code reading them by a runtime name sees them. */
    static #methodsOf(object: ObjectType): Readonly<Record<string, Method>> {
        return object.methods;
    }

    /** Report whether an expression grants a scope's containment set anywhere in it. */
    static #grantsContainment(expression: AccessExpression): boolean {
        switch (expression.kind) {
            case "contained":
                return true;
            case "union":
            case "intersection":
                return expression.expressions.some((each) => ObjectType.#grantsContainment(each));
            case "exclusion":
                return (
                    ObjectType.#grantsContainment(expression.include) ||
                    ObjectType.#grantsContainment(expression.exclude)
                );
            case "none":
            case "relation":
            case "permission":
            case "resource":
            case "context":
            case "through":
            case "granters":
            case "readers":
            case "subjectSet":
            case "assignee":
            case "member":
            case "self":
                return false;
        }
    }

    /** List the durable-only declarations of a definition: its durable traits and keys. */
    static #refusedDeclarations(
        definition: ObjectDefinition,
        traits: readonly TraitInstance[],
        storage: ObjectStorage,
    ): string[] {
        const keys = ["audited", "propagated", "isScope", "partition", "indexes"] as const;

        return [
            ...traits
                .filter(
                    ({ trait }) =>
                        trait.storages !== undefined && !trait.storages.includes(storage),
                )
                .map(({ trait }) => present(trait.key, "the key of a trait some storages refuse")),
            ...(storage === "durable"
                ? []
                : keys.filter((key) => {
                      // count a declared key, a defaulted map only with entries
                      const declared = definition[key];
                      const isDefaulted = key === "indexes";

                      return isDefaulted
                          ? Object.keys(declared ?? {}).length > 0
                          : declared !== undefined && declared !== false;
                  })),
        ];
    }

    /** Read the parent of a nested type, absent for a type that is not nested. */
    static #nestedParent(
        type: ObjectType,
        definition: ObjectDefinition<string, Readonly<Record<string, Method>>>,
    ): ObjectType["parent"] {
        return (
            definition.nested && {
                object: definition.nested.in === "self" ? type : definition.nested.in,
                optional: definition.nested.optional ?? false,
                once: definition.nested.once ?? false,
                title: definition.nested.title ?? type.declared.title,
                add: definition.nested.add,
                delete: definition.nested.delete ?? "cascade",
                with: definition.nested.with ?? [],
                from: definition.nested.from ?? [],
            }
        );
    }

    /** Attach each type of attachments to the durable types it goes on. */
    static compose(types: readonly ObjectType[]): ObjectType[] {
        // find the types of attachments that choose their hosts
        const attaching = types.filter((type) => type.on !== undefined);

        // refuse one listed twice, which would attach twice
        const repeated = attaching.find(
            (type, index) => attaching.findIndex((each) => each.same(type)) !== index,
        );
        if (repeated !== undefined) {
            throw new TypeError(`cannot attach '${repeated.name}': it is listed twice`);
        }

        // attach them to each of their hosts
        return types.map((host) => {
            // list the attachments the host takes
            const added = attaching.flatMap((attachment) => {
                // skip other hosts
                const on = attachment.on?.find((each) => AttachmentOn.matches(each, host));
                const isHosted = host.attachments.some((each) => each.object.same(attachment));
                if (host.storage !== "durable" || on === undefined || isHosted) {
                    return [];
                }

                // attach by the host's permission of the same name, else its read, grant or trait's one
                const options: unknown = "trait" in on ? host.declared[on.trait] : undefined;
                const add = attachment.parent?.add;
                const declared = ObjectPermissions.expressions(host.declared.permissions ?? []);
                const by =
                    add !== undefined && Object.hasOwn(declared, add)
                        ? add
                        : on.by === "read"
                          ? host.reading?.name
                          : on.by === "grant"
                            ? (host.policy.definition.grantedBy ?? undefined)
                            : TraitPermission.of(options);
                if (by === undefined) {
                    throw new TypeError(
                        `object '${host.name}' takes '${attachment.plural}', so it must declare a permission for them, such as 'read'`,
                    );
                }

                return [(attachment.origin ?? attachment).attach({ by })];
            });

            return added.length === 0 ? host : host.#compose(added);
        });
    }

    /** Take more attachments, sharing what the declared type derives with them across stores. */
    #compose(added: readonly Attachment[]): ObjectType {
        // reuse the declared type's last composition when it took the same attachments
        const declared = this.origin ?? this;
        const hosted = ObjectType.#attachments([...declared.attachments, ...added]);
        const last = declared.cache.composed;
        const isSame =
            last !== undefined &&
            last.attachments.length === hosted.length &&
            last.attachments.every(({ object, by }, index) => {
                const other = nth(hosted, index);

                return object === other.object && by === other.by;
            });
        const composed = isSame ? last : declared.with({ attachments: hosted });
        declared.cache.composed = composed;

        // implement it as this type is
        return this === declared
            ? composed
            : ObjectType.#copy(
                  composed,
                  {
                      methods: this.methods,
                      controllers: this.controllers,
                      cursors: this.cursors,
                      declaration: this.declaration,
                  },
                  "share",
              );
    }

    /** Read a type's permission by a name its definition gives, typed for the type. */
    static #permission(object: ObjectType, name: string): Permission {
        return object.permission(name);
    }
}

/** How a host takes an attachment. */
export interface AttachmentOptions {
    /** The host permission whose holders attach. */
    readonly by: string;
    /** What people call the attachments on the host. */
    readonly label?: Message | string;
    /** The types each field referring to any type takes, "self" for the host's type. */
    readonly types?: Readonly<Partial<Record<string, readonly (ObjectType | "self")[]>>>;
    /** The kinds the host adds to the attachment's open `kind` field, such as a manager. */
    readonly kinds?: Readonly<Record<string, AttachmentKind>>;
}

/** A kind of attachment a host adds. */
export interface AttachmentKind extends ChoiceDefinition {
    /** The types each field takes for this kind, in place of the host's for every kind. */
    readonly types?: AttachmentOptions["types"];
}

/** A type of attachments a host takes. */
export interface Attachment<
    Object extends ObjectType = ObjectType,
    Label = Message | string | undefined,
> {
    /** The attachment type. */
    readonly object: Object;
    /** The input taking the host. */
    readonly input: string;
    /** The types a host takes with this one, by the same permission. */
    readonly with: readonly ObjectType[];
    /** The host permission whose holders attach. */
    readonly by: string;
    /** What people call the attachments on a host, absent where they show as no property. */
    readonly label: Label | undefined;
    /** The types each field referring to any type takes, "self" for the host's type. */
    readonly types: NonNullable<AttachmentOptions["types"]>;
    /** The kinds the host adds, absent for none, as in descriptions from before kinds. */
    readonly kinds?: NonNullable<AttachmentOptions["kinds"]>;
}

/** An attachment's type in its host's signature: its identity and plural. */
type HostedType<Configuration extends ObjectConfiguration> = ObjectType & {
    readonly identity: Configuration["identity"];
    readonly plural: Configuration["plural"];
};

/** The plurals of labeled attachments, which their host's creation takes. */
type LabeledPlural<Attached> =
    Attached extends Attachment<infer Object, infer Label>
        ? Label extends Message | string
            ? Object["plural"]
            : never
        : never;

/** The one reference of a labeled attachment beside its host, such as a tagging's tag. */
export interface AttachedReference {
    /** The attachment. */
    readonly attachment: Attachment;
    /** The attachment's field with the reference. */
    readonly field: string;
    /** The type it refers to. */
    readonly target: ObjectType;
}

/** The builder of a definition's declared methods, typed by its table, fields and permissions. */
export type MethodsOf<Definition extends ObjectDefinition> = Definition extends {
    readonly mapping: { readonly table: Table };
}
    ? MethodBuilder<ForeignTable<Definition>, string, NameOf<DeclaredPermissions<Definition>>>
    : MethodBuilder<
          DefinedTable<Definition>,
          CreateField<DefinedFields<Definition>>,
          NameOf<DefinedPermissions<Definition>>,
          UpdateField<DefinedFields<Definition>>,
          CreateField<DefinedFields<Definition>> | FillField<DefinedFields<Definition>>
      >;

/** The configuration of an object type over another package's table, with its declared methods. */
type MappingConfiguration<Definition extends ObjectDefinition, Methods> = {
    readonly name: Definition["name"];
    readonly plural: Definition["plural"];
    readonly identity: Definition["name"];
    readonly table: ForeignTable<Definition>;
    readonly fields: {};
    readonly methods: DeclaredMethods<Methods> &
        ReadableMethodMap<Methods, ForeignTable<Definition>>;
    readonly permissions: DeclaredPermissions<Definition>;
    readonly scope: ScopeIdentityOf<Option<Definition, "scope", ObjectScope>>;
    readonly parent: undefined;
    readonly owner: Option<Definition, "owner">;
    readonly attachments: never;
    readonly attached: never;
    readonly isOnce: false;
    readonly isJunction: false;
    readonly storage: "durable";
    readonly events: undefined;
    readonly supplied: Option<Definition, "declarable", readonly never[]>[number];
    readonly guardedColumns: never;
};

/** Read a definition's option, or a default where it sets none. */
type Option<Definition, Key extends PropertyKey, Default = undefined> = Key extends keyof Definition
    ? Exclude<Definition[Key], undefined>
    : Default;

/** Write a union of names out by its members, as messages list them. */
type NameOf<Union extends string> = `${Union}`;

/** The permission names a definition declares. */
type DeclaredPermissions<Definition> = Definition extends {
    readonly permissions: infer Permissions;
}
    ? Permissions extends readonly (infer Name extends string)[]
        ? Name
        : keyof Permissions & string
    : never;

/** The options that reference permissions, typed by the permissions a definition grants. */
type Checked<Definition extends ObjectDefinition> = ObjectTraits<
    DefinedPermissions<Definition> | SharePermission
> & {
    /** The parent, adding objects by one of its permissions. */
    readonly nested?: NestedDefinition<
        DefinedPermissions<Definition> | SharePermission,
        Option<Definition, "nested"> extends {
            readonly in: infer Parent extends ObjectType | "self" | "any";
        }
            ? Parent
            : ObjectType | "self" | "any"
    >;
    /** The permission a caller sees the relationships with, the one to share by default. */
    readonly relationships?: { readonly read: DefinedPermissions<Definition> };
    /** Permissions excluded from role wildcards. */
    readonly reserved?: readonly DefinedPermissions<Definition>[];
    /** The objects that take only the roles bound on themselves, not their containers'. */
    readonly private?: Condition;
    /** Sensitive permissions that apply only after the authentication each requires. */
    readonly elevated?: Readonly<Partial<Record<DefinedPermissions<Definition>, Elevation>>>;
    /** Permissions available while the object's scope is suspended. */
    readonly suspended?: readonly DefinedPermissions<Definition>[];
    /** Permissions available while the object's scope moves to another machine. */
    readonly moving?: readonly DefinedPermissions<Definition>[];
    /** Checks, indexes, unique constraints and foreign keys over the columns, by name. */
    readonly constraints?: DefinedConstraints<Definition>;
    /** The named values people set several fields to at once, each of its field's type. */
    readonly presets?: Readonly<Record<string, PresetDefinition<PresetValues<Definition>>>>;
    /** Where the objects live: a kind, or the event log with its settings, never the bare log. */
    readonly storage?: Exclude<ObjectStorage, "events"> | EventStorage;
} & {
    /** Keys no definition takes, refused. */
    readonly [Key in Exclude<keyof Definition, Exclude<keyof ObjectDefinition, "methods">>]: never;
};

/** The values a preset's choice gives a definition's fields. */
type PresetValues<Definition extends ObjectDefinition> = {
    readonly [Name in keyof Definition["fields"]]?: Name extends keyof InsertRecord<
        DefinedTable<Definition>
    >
        ? JsonOf<InsertRecord<DefinedTable<Definition>>[Name]>
        : never;
};

/** The constraints a definition declares, with its columns and those of the referenced types. */
type DefinedConstraints<Definition extends ObjectDefinition> = {
    readonly [Name in keyof Option<Definition, "constraints", {}>]: ObjectConstraint<
        DefinedColumn<Definition>,
        ReferencedColumn<Option<Definition, "constraints", {}>[Name], DefinedColumn<Definition>>
    >;
};

/** The columns a foreign key references: its table's, a typed object type's, or any type's. */
type ReferencedColumn<Constraint, Column extends string> = Constraint extends {
    readonly references: { readonly object: infer Referenced };
}
    ? Referenced extends "self"
        ? Column
        : Referenced extends () => ObjectType<infer Configuration>
          ? string extends Configuration["name"]
              ? string
              : keyof SelectRecord<Configuration["table"]> & string
          : string
    : string;

/** The foreign table of an object type over another package's table. */
type ForeignTable<Definition extends ObjectDefinition> = NonNullable<
    Definition["mapping"]
>["table"];

/** The traits a definition sets that type its table, methods or declarations. */
type DefinitionTraits<Definition> = TraitOptions<{
    readonly key: Option<Definition, "key">;
    readonly nested: Option<Definition, "nested">;
    readonly orderable: Option<Definition, "orderable">;
    readonly trashable: Option<Definition, "trashable">;
    readonly archivable: Option<Definition, "archivable">;
    readonly mergeable: Option<Definition, "mergeable">;
    readonly templated: Option<Definition, "templated">;
    readonly timed: Option<Definition, "timed">;
    readonly numbered: Option<Definition, "numbered">;
    readonly controlled: Option<Definition, "controlled">;
    readonly suspendable: Option<Definition, "suspendable">;
    readonly verifiable: Option<Definition, "verifiable">;
    readonly snoozable: Option<Definition, "snoozable">;
    readonly fencing: Option<Definition, "fencing">;
    readonly bindable: Option<Definition, "bindable">;
    readonly tracked: Option<Definition, "tracked">;
}>;

/** The trait options a definition sets, without the absent ones. */
type TraitOptions<Traits> = {
    readonly [Key in keyof Traits as [Traits[Key]] extends [undefined] ? never : Key]: Traits[Key];
};

/** The traits a definition's objects take: its own, and its kind's but a binding it gates. */
type DefinedTraits<Definition> = DefinitionTraits<Definition> &
    Omit<
        ProvisionedTraitsOf<Option<Definition, "provisioned">>,
        Extract<keyof DefinitionTraits<Definition>, "bindable">
    >;

/** The fields a definition's objects have: its fields, and those of its sharing, kind, traits. */
type DefinedFields<Definition extends ObjectDefinition> = NonNullable<Definition["fields"]> &
    ShareFieldsOf<Option<Definition, "shareable">, Option<Definition, "isScope", false>> &
    ProvisionedFieldsOf<Option<Definition, "provisioned">> &
    PresentationFieldsOf<Option<Definition, "presentable">> &
    OrderedFieldsOf<Option<Definition, "orderable">> &
    NumberedFieldsOf<Option<Definition, "numbered">> &
    CustomizedFieldsOf<Option<Definition, "customizable">> &
    StateTimesOf<NonNullable<Definition["fields"]>>;

/** The times a definition's state fields last changed, such as statusChangedAt. */
type StateTimesOf<Fields> = {
    readonly [
        Key in keyof Fields as Fields[Key] extends { readonly machine: StateMachine }
            ? `${Key & string}ChangedAt`
            : never
    ]: ReturnType<Field["changeTime"]>;
};

/** The permissions a definition's objects have. */
type DefinedPermissions<Definition> =
    | DeclaredPermissions<Definition>
    | SharePermissionsOf<Option<Definition, "shareable">>
    | ProvisionedPermissionOf<Option<Definition, "provisioned">>
    | TraitPermissionsOf<DefinedTraits<Definition>>
    | ("write" extends DeclaredPermissions<Definition> ? "create" | "delete" : never);

/** The scope identity of a definition's objects. */
type DefinedScope<Definition> = ScopeIdentityOf<Option<Definition, "scope", ObjectScope>>;

/** The prefix of a definition's identifiers. */
type DefinedIdentity<Definition extends ObjectDefinition> = Option<
    Definition,
    "identity",
    Definition["name"]
>;

/** The table a definition derives. */
type DefinedTable<Definition extends ObjectDefinition> = Definition extends {
    readonly mapping: { readonly table: Table };
}
    ? ForeignTable<Definition>
    : ObjectTable<
          Definition["name"],
          DefinedScope<Definition>,
          DefinedFields<Definition>,
          TableTraitsOf<DefinedTraits<Definition>>,
          DefinedIdentity<Definition>,
          StorageKind<Option<Definition, "storage", "durable">>
      >;

/** The columns a definition's constraints name. */
type DefinedColumn<Definition extends ObjectDefinition> = ConstraintColumn<
    NonNullable<Definition["fields"]>,
    StorageKind<Option<Definition, "storage", "durable">>
>;

/** The query keys of an events type's table: a schema per column beside the event columns. */
type EventShapeOf<Definition extends Table> = {
    readonly [Key in Exclude<keyof Select<Definition> & string, EventColumn>]: schema.Schema<
        Select<Definition>[Key]
    >;
};

/** The data of an events type's table, any JSON for a table without a typed data column. */
type EventDataOf<Definition extends Table> =
    Select<Definition> extends { readonly data: infer Data extends JsonValue } ? Data : JsonValue;

/** Refuse the fields of an input beyond those a call takes, which spreads would otherwise pass. */
type ExtraFields<Input, Taken> =
    string extends TakenKey<Taken>
        ? {}
        : { readonly [Key in Exclude<keyof Input & string, TakenKey<Taken>>]: never };

/** The fields any variant of a call's input takes. */
type TakenKey<Taken> = Taken extends unknown ? keyof Taken & string : never;

/** The methods a definition declares, without those it removes. */
type DeclaredMethods<Methods> = {
    readonly [Name in keyof Methods as Methods[Name] extends false ? never : Name]: Methods[Name];
};

/** The methods a definition's kind adds, but those the definition declares itself. */
type KindMethodsOf<Definition extends ObjectDefinition, Methods> = Omit<
    ProvisionedMethodsOf<Option<Definition, "provisioned">>,
    keyof Methods
>;

/** The object type a definition declares with its methods, over its own table or a mapped one. */
export interface ObjectTypeOf<Definition extends ObjectDefinition, Methods> extends ObjectType<
    Definition extends { readonly mapping: { readonly table: Table } }
        ? MappingConfiguration<Definition, Methods>
        : TableConfiguration<Definition, Methods>
> {}

/** The configuration of an object type over its own table, with its declared methods. */
type TableConfiguration<Definition extends ObjectDefinition, Methods> = {
    readonly name: Definition["name"];
    readonly plural: Definition["plural"];
    readonly identity: DefinedIdentity<Definition>;
    readonly table: DefinedTable<Definition>;
    readonly fields: DefinedFields<Definition>;
    readonly methods: DeclaredMethods<Methods> &
        ReadableMethodMap<Methods, DefinedTable<Definition>> &
        KindMethodsOf<Definition, Methods> &
        SeriesMethodMap<StorageKind<Option<Definition, "storage", "durable">>> &
        ManagerMethodMap<Definition, Methods> &
        TraitMethods<
            NonNullable<Definition["fields"]>,
            DefinedTraits<Definition> & {
                readonly shareable: ProvisionedSharingOf<
                    Option<Definition, "provisioned">,
                    Option<Definition, "shareable">
                >;
            }
        >;
    readonly permissions: DefinedPermissions<Definition> | ManagerPermissionOf<Definition, Methods>;
    readonly scope: DefinedScope<Definition>;
    readonly parent: Option<Definition, "nested"> extends { readonly in: infer Parent }
        ? Parent extends ObjectType
            ? IdentityOf<Parent>
            : Parent extends "self" | "any"
              ? Parent
              : undefined
        : undefined;
    readonly owner: Option<Definition, "owner">;
    readonly attachments: IdentityOf<Option<Definition, "attachments", []>[number]["object"]>;
    readonly attached: LabeledPlural<Option<Definition, "attachments", []>[number]>;
    readonly isOnce: Option<Definition, "nested"> extends { readonly once: true } ? true : false;
    readonly isJunction: Option<Definition, "isJunction"> extends true ? true : false;
    readonly storage: StorageKind<Option<Definition, "storage", "durable">>;
    readonly events: StorageKind<Option<Definition, "storage", "durable">> extends "events"
        ? EventKind<EventShapeOf<DefinedTable<Definition>>, EventDataOf<DefinedTable<Definition>>>
        : undefined;
    readonly supplied: Option<Definition, "declarable", readonly never[]>[number];
    readonly guardedColumns: DeclaredGuardedColumn<Definition, DefinedTable<Definition>>;
};

/** The columns a definition's guard conceals: all but the identity and the shown columns. */
type DeclaredGuardedColumn<Definition, Defined extends Table> = Definition extends {
    readonly guard: { readonly except: readonly (infer Shown extends string)[] };
}
    ? Exclude<keyof RowImage<Defined> & string, "id" | "scope" | Shown>
    : never;

/** The traits as a derived table reads them, a nested parent by its identity and its key. */
export type TableTraitsOf<Traits> = {
    readonly [Key in keyof Traits]: Key extends "nested"
        ? Traits[Key] extends { readonly in: infer Parent }
            ? Omit<Traits[Key], "in"> &
                  (Parent extends ObjectType
                      ? { readonly in: IdentityOf<Parent>; readonly id: ReferenceOf<Parent> }
                      : { readonly in: Parent })
            : Traits[Key]
        : Traits[Key];
};

/** The permissions traits derive for their methods, granted only by roles unless declared. */
export type TraitPermissionsOf<Traits> =
    | "read"
    | "list"
    | ([TraitOf<Traits, "controlled">] extends [undefined] ? never : "control")
    | (TraitOf<Traits, "controlled"> extends { readonly approval: true } ? "approve" : never)
    | ([TraitOf<Traits, "expiring">] extends [undefined] ? never : "delete")
    | ([TraitOf<Traits, "numbered">] extends [undefined] ? never : "assign")
    | ([TraitOf<Traits, "bindable">] extends [undefined] ? never : "bind");

/** The permission a durable type declaring create derives for its records' managers. */
type ManagerPermissionOf<Definition, Methods> =
    IsDeclarable<Definition, Methods> extends true ? "manage" : never;

/** Whether stacks can declare the objects: durable ones with a declared or written create. */
type IsDeclarable<Definition, Methods> =
    StorageKind<Option<Definition, "storage", "durable">> extends "durable"
        ? Methods extends { readonly create: Method }
            ? true
            : ["write"] extends [DeclaredPermissions<Definition>]
              ? true
              : false
        : false;

/** The methods a durable type declaring create gives its records' managers. */
export type ManagerMethodMap<Definition, Methods> =
    IsDeclarable<Definition, Methods> extends true
        ? { readonly detach: typeof Declarable.detach; readonly attach: typeof Declarable.attach }
        : {};

/** The methods an object's traits derive beside its declared ones. */
export type TraitMethods<
    Fields extends Readonly<Record<string, Field>>,
    Traits,
> = TransitionMethodMap<Fields> &
    TrashableMethodMap<TraitOf<Traits, "trashable">> &
    ArchivableMethodMap<TraitPermissionOf<TraitOf<Traits, "archivable">>> &
    MergeableMethodMap<TraitPermissionOf<TraitOf<Traits, "mergeable">>> &
    TemplatedMethodMap<TraitOf<Traits, "templated">> &
    TimedMethodMap<TraitOf<Traits, "timed">> &
    ControlledMethodMap<TraitOf<Traits, "controlled">> &
    MoveMethodMap<Fields, TraitOf<Traits, "nested">, TraitOf<Traits, "orderable">> &
    SuspendableMethodMap<TraitOf<Traits, "suspendable">> &
    VerifiableMethodMap<TraitOf<Traits, "verifiable">> &
    SnoozableMethodMap<TraitOf<Traits, "snoozable">> &
    FencingMethodMap<TraitPermissionOf<TraitOf<Traits, "fencing">>> &
    BindableMethodMap<TraitOf<Traits, "bindable">> &
    TrackedMethodMap<TraitOf<Traits, "tracked">> &
    TextMethodMap<Fields>;

/** The access an object type declares: who may do what with its objects. */
export interface ObjectAccess {
    /** Permission names roles grant, or named expressions derived from relations. */
    readonly permissions?: NonNullable<ObjectDefinition["permissions"]>;
    /** Further relations stored in relationships. */
    readonly relations?: NonNullable<ObjectDefinition["relations"]>;
    /** The permission a caller sees the relationships with, the one to share by default. */
    readonly relationships?: NonNullable<ObjectDefinition["relationships"]>;
    /** Permissions excluded from role wildcards. */
    readonly reserved?: NonNullable<ObjectDefinition["reserved"]>;
    /** The objects that take only the roles bound on themselves, not their containers'. */
    readonly private?: NonNullable<ObjectDefinition["private"]>;
    /** An access type whose identity the objects take. */
    readonly represents?: NonNullable<ObjectDefinition["represents"]>;
    /** Sensitive permissions that apply only after the authentication each requires. */
    readonly elevated?: NonNullable<ObjectDefinition["elevated"]>;
    /** Attributes permission expressions read. */
    readonly attributes?: NonNullable<ObjectDefinition["attributes"]>;
    /** The attribute with the package of each object, the type's own package when absent. */
    readonly package?: NonNullable<ObjectDefinition["package"]>;
    /** The permission every column but the identity and the shown columns needs. */
    readonly guard?: NonNullable<ObjectDefinition["guard"]>;
    /** The open relations of other types the objects, or sets of their members, join. */
    readonly contributes?: NonNullable<ObjectDefinition["contributes"]>;
    /** What a permission covers, for one that its name does not say. */
    readonly descriptions?: NonNullable<ObjectDefinition["descriptions"]>;
    /** The permissions still granted while the object's scope is suspended. */
    readonly suspended?: NonNullable<ObjectDefinition["suspended"]>;
    /** The permissions still granted while the object's scope moves to another machine. */
    readonly moving?: NonNullable<ObjectDefinition["moving"]>;
}

/** Set a trait's options under its key in a definition's traits. */
function setTrait<Key extends keyof ObjectTraits>(
    traits: Partial<ObjectTraits>,
    use: Trait<Key>,
): void {
    traits[use.key] = use.options;
}

/** The definition keys an object's options keep beside its access, traits and container. */
type ObjectOptionKeys =
    | "name"
    | "plural"
    | "title"
    | "icon"
    | "description"
    | "identity"
    | "mapping"
    | "scope"
    | "owner"
    | "fields"
    | "presets"
    | "attachments"
    | "constraints"
    | "indexes"
    | "storage"
    | "retention"
    | "restore"
    | "convert"
    | "predefined"
    | "key";

/** The options an object type declares. */
export type ObjectOptions = Pick<ObjectDefinition, ObjectOptionKeys> & {
    /** Whether objects are scopes, or partitions (scopes with a database of their own). */
    readonly container?: "scope" | "partition";
    /** Who may do what with the objects. */
    readonly access?: ObjectAccess;
    /** The traits the objects take, each called with its options. */
    readonly traits?: readonly Trait[];
};

/** The fields an access block takes. */
const ACCESS_FIELDS: Readonly<Record<keyof ObjectAccess, true>> = {
    permissions: true,
    relations: true,
    relationships: true,
    reserved: true,
    private: true,
    represents: true,
    elevated: true,
    attributes: true,
    package: true,
    guard: true,
    contributes: true,
    descriptions: true,
    suspended: true,
    moving: true,
};

/** The fields a declared relation takes. */
const RELATION_FIELDS: Readonly<Record<keyof ObjectRelationInput, true>> = {
    subjects: true,
    grantedBy: true,
    concealed: true,
    isRequired: true,
    open: true,
};

/** The fields sharing takes, by roles or by one permission. */
const SHARING_FIELDS: Readonly<Record<keyof Sharing | keyof TraitPermission, true>> = {
    isPublic: true,
    access: true,
    by: true,
};

/** The definition an object type's options declare. */
export type DefinitionOf<Options> = Omit<Options, "container" | "access" | "traits" | "methods"> &
    AccessDefinition<Options> &
    TraitDefinition<Options> &
    ContainerDefinition<Options>;

/** The definition object options declare, as the definition the store reads. */
export type DefinitionFrom<Options> =
    DefinitionOf<Options> extends infer Definition extends ObjectDefinition
        ? Definition
        : ObjectDefinition;

/** Refuse options whose definition does not fit an object type, naming the problem at the call. */
type Fitting<Options> = [TraitOptionKeys<Options>] extends [never]
    ? [UnknownAccessKeys<Options>] extends [never]
        ? [DefinitionOf<Options>] extends [ObjectDefinition & Checked<DefinitionFrom<Options>>]
            ? unknown
            : { readonly "the definition does not fit an object type": never }
        : { readonly access: { readonly [Key in UnknownAccessKeys<Options>]: never } }
    : { readonly [Key in TraitOptionKeys<Options>]: "declare it in traits" };

/** The methods a type's presentation calls, which the type declares or a state field has. */
type PresentedMethods<Options> =
    TraitDefinition<Options> extends {
        readonly presentable: { readonly unread: { readonly read: infer Name extends string } };
    }
        ? {
              readonly [
                  Each in Exclude<
                      Name,
                      keyof TransitionMethodMap<NonNullable<DefinitionFrom<Options>["fields"]>>
                  >
              ]: Method;
          }
        : unknown;

/** The keys of an access block that it does not take. */
type UnknownAccessKeys<Options> = Exclude<keyof AccessDefinition<Options>, keyof ObjectAccess>;

/** The trait keys given beside `traits`, which declares every trait. */
type TraitOptionKeys<Options> = Exclude<
    Extract<keyof Options, keyof ObjectTraits>,
    ObjectOptionKeys
>;

/** The definition keys an object's access block declares. */
type AccessDefinition<Options> = Options extends { readonly access: infer Access } ? Access : {};

/** The definition keys an object's traits declare. */
type TraitDefinition<Options> = Options extends {
    readonly traits: infer Uses extends readonly Trait[];
}
    ? TraitsTaken<Uses[number]>
    : {};

/** The definition keys of some traits and the traits they require. */
type TraitsTaken<Use extends Trait> = TraitKeys<Use> &
    Omit<TraitKeys<RequiredTrait<Use>>, Use["key"]>;

/** The definition keys of some traits. */
type TraitKeys<Use extends Trait> = {
    readonly [Each in Use as Each["key"]]: TraitOptionsOf<Each>;
};

/** The traits a trait requires. */
type RequiredTrait<Use> = Use extends { readonly requires: readonly (infer Required)[] }
    ? Required extends Trait
        ? Required
        : never
    : never;

/** The definition keys an object's container declares. */
type ContainerDefinition<Options> = Options extends { readonly container: "partition" }
    ? { readonly isScope: true; readonly partition: true }
    : Options extends { readonly container: "scope" }
      ? { readonly isScope: true }
      : {};

/** Object options, read as the definition they declare. */
export const ObjectOptions = {
    /** Refuse a field that access, its relations or sharing do not take, as it may limit access. */
    requireAccess(options: ObjectOptions, owner: PackageVersion): void {
        // list each place with the fields it takes
        const { access = {}, traits = [] } = options;
        const relations = Object.entries(access.relations ?? {});
        const sharing = traits.filter((use) => use.key === "shareable");
        const places = [
            { path: "access", given: access, fields: ACCESS_FIELDS },
            ...relations.map(([name, relation]) => ({
                path: `access.relations.${name}`,
                given: relation,
                fields: RELATION_FIELDS,
            })),
            ...sharing.map((use) => ({
                path: "shareable",
                given: use.options,
                fields: SHARING_FIELDS,
            })),
        ];

        // refuse the first unknown field
        for (const { path, given, fields } of places) {
            const unknown = Object.keys(given).find((name) => !Object.hasOwn(fields, name));
            if (unknown !== undefined) {
                throw ObjectError.of(
                    "OBJECT_INVALID",
                    `object '${options.name}' of '${owner.name}' is invalid: unknown field '${path}.${unknown}'`,
                );
            }
        }
    },

    /** Read the definition object options declare. */
    definition(options: ObjectOptions): ObjectInput {
        // keep the definition's own keys, then add the access block's, the traits' and the container's
        const { container, access, traits, ...kept } = options;
        const granted: ObjectAccess = access ?? {};
        const declared: Partial<ObjectTraits> = {};

        // read each trait's options under its key, refusing a trait taken twice
        for (const use of traits ?? []) {
            if (Object.hasOwn(declared, use.key)) {
                throw ObjectError.of(
                    "OBJECT_INVALID",
                    `object '${options.name}' is invalid: takes trait '${use.key}' twice`,
                );
            }
            setTrait(declared, use);
        }

        // add the required traits breadth first
        let level = (traits ?? []).flatMap((use) => use.requires ?? []);
        while (level.length > 0) {
            const added = level.filter((use) => !Object.hasOwn(declared, use.key));
            for (const use of added) {
                setTrait(declared, use);
            }
            level = added.flatMap((use) => use.requires ?? []);
        }

        return {
            ...kept,
            ...granted,
            ...declared,
            ...(container === undefined ? {} : { isScope: true }),
            ...(container === "partition" ? { partition: true } : {}),
        };
    },
};

/**
 * Declare an object type: its identity, fields, access, traits and methods.
 *
 * NOTE #Architecture: the one stated type of object, as zod's `z.object` and Drizzle's `pgTable`.
 */
export function defineObject<
    const Options extends ObjectOptions,
    const Methods extends Readonly<Record<string, Method | false>> = {},
>(
    options: Options & Fitting<Options>,
    methods?: (method: MethodsOf<DefinitionFrom<Options>>) => Methods & PresentedMethods<Options>,
    module?: ModuleMetadata,
): ObjectTypeOf<DefinitionFrom<Options>, Methods>;
/** Declare an object type, its type computed from its options by the signature above. */
export function defineObject(
    options: ObjectOptions,
    methods?: (method: MethodsOf<ObjectDefinition>) => Readonly<Record<string, Method | false>>,
    module?: ModuleMetadata,
): unknown {
    // refuse unknown fields of a package built for another version, which the types never saw
    ObjectOptions.requireAccess(options, ModuleMetadata.require(module, "defineObject").package);

    // build methods with a lazy reader of the declared type's row schema
    let declared: ObjectType | undefined;
    const built =
        methods === undefined
            ? undefined
            : methods(
                  new MethodBuilder(() => present(declared, "the declared object type").schema.row),
              );
    declared = ObjectType.declare(
        {
            ...ObjectOptions.definition(options),
            ...(built === undefined ? {} : { methods: built }),
        },
        module,
    );

    return declared;
}

/** A definition with the methods its builder function declared. */
type ObjectInput = Omit<ObjectDefinition, "methods"> & {
    /** The operations callers may execute, keyed by method name, false removing a derived one. */
    readonly methods?: Readonly<Record<string, Method | false>>;
};

/** The name of a field whose values need a separate read permission. */
export type GuardedField<Fields extends Readonly<Record<string, Field>>> = {
    [Name in keyof Fields & string]: Fields[Name] extends { readonly guarded: true } ? Name : never;
}[keyof Fields & string];

/** The name of a column a type's guard conceals, none without a guard. */
export type GuardedColumn<Type extends ObjectType> =
    Type extends ObjectType<infer Configuration>
        ? string extends Configuration["guardedColumns"]
            ? never
            : Configuration["guardedColumns"]
        : never;

/** The name of a text field. */
export type TextFieldName<Fields extends Readonly<Record<string, Field>>> = {
    [Name in keyof Fields & string]: Fields[Name] extends TextField ? Name : never;
}[keyof Fields & string];

/** The names of the fields an update writes as merge patches. */
export type PatchedFieldName<Fields extends Readonly<Record<string, Field>>> = {
    [Name in keyof Fields & string]: Fields[Name] extends Field<infer Configuration>
        ? Configuration["patched"] extends true
            ? Name
            : never
        : never;
}[keyof Fields & string];

/** The patch of a field's value: a kind's members for a variant, a merge patch for JSON. */
export type FieldPatch<Fields extends Readonly<Record<string, Field>>, Name, Value> =
    Name extends PatchedFieldName<Fields>
        ? Fields[Name] extends Field<infer Configuration>
            ? [Configuration["value"]] extends [never]
                ? KindPatch<NonNullable<Value>> | Extract<Value, null>
                : MergePatch<NonNullable<Value>> | Extract<Value, null>
            : never
        : Value;

/** The patch of a variant's value: that of any one of its kinds. */
type KindPatch<Value> = Value extends unknown ? MergePatch<Value> : never;

/** The values of the rollup fields: a count always, another measure absent without objects. */
export type RollupValues<Fields extends Readonly<Record<string, Field>>> = {
    readonly [
        Name in keyof Fields & string as Fields[Name] extends RollupField ? Name : never
    ]: Fields[Name] extends RollupField<infer Required, infer Value>
        ? Required extends true
            ? Value
            : Value | null
        : never;
};

/** The name of a field with sensitive values. */
export type SensitiveField<Fields extends Readonly<Record<string, Field>>> = {
    [Name in keyof Fields & string]: Fields[Name] extends { readonly isSensitive: true }
        ? Name
        : never;
}[keyof Fields & string];

/** The name of a field a creation fills, with the given fill or with either. */
export type FillField<
    Fields extends Readonly<Record<string, Field>>,
    Fill extends FieldFill = FieldFill,
> = {
    [Name in keyof Fields & string]: Fields[Name] extends { readonly fill: Fill } ? Name : never;
}[keyof Fields & string];

/** The name of a field callers write after creation. */
export type UpdateField<Fields extends Readonly<Record<string, Field>>> = {
    [Name in keyof Fields & string]: Fields[Name] extends { readonly written: true | "update" }
        ? Name
        : never;
}[keyof Fields & string];

/** The name of a field callers write at creation. */
export type CreateField<Fields extends Readonly<Record<string, Field>>> = {
    [Name in keyof Fields & string]: Fields[Name] extends { readonly written: false | "update" }
        ? never
        : Name;
}[keyof Fields & string];

/** Derive a value on first use, then answer the same value. */
function once<Value>(derive: () => Value): () => Value {
    let derived: { readonly value: Value } | undefined;

    return () => {
        derived ??= { value: derive() };

        return derived.value;
    };
}

/** Refuse a variable in a method's condition, which reads only its target. */
function refuseVariable(variable: string): never {
    throw ObjectError.of(
        "DECLARATION_INVALID",
        `variable '${variable}' is invalid: a method's condition reads only its target`,
    );
}

/** List the properties a revision changed as queries name them, as `properties.pK3x9aQ2`. */
function propertyNames(fields: Readonly<Record<string, FieldRevision>>): string[] {
    // compare each key the values held before or after
    const values = fields[PROPERTIES_FIELD];
    if (values === undefined) {
        return [];
    }
    const before = JsonValue.object(values.before ?? {});
    const after = JsonValue.object(values.after ?? {});
    const keys = [...new Set([...Object.keys(before), ...Object.keys(after)])].toSorted();

    return keys
        .filter((key) => canonicalize(before[key] ?? null) !== canonicalize(after[key] ?? null))
        .map((key) => `${PROPERTIES_FIELD}.${key}`);
}

/** Read the icon of the action setting a field. */
function iconOf(field: Field): IconName | undefined {
    return (
        field.icon ?? (field.machine === undefined ? ValueType.icon(field.valueType) : "contrast")
    );
}

/** Read a field's change, or a property's change out of the properties field. */
function fieldRevision(
    fields: Readonly<Record<string, FieldRevision>>,
    name: string,
): FieldRevision | undefined {
    // read a field's own change
    const prefix = `${PROPERTIES_FIELD}.`;
    if (!name.startsWith(prefix)) {
        return fields[name];
    }

    // read one property's value before and after
    const values = present(fields[PROPERTIES_FIELD], "the properties field's change");
    const key = name.slice(prefix.length);
    const before = JsonValue.object(values.before ?? {})[key] ?? null;
    const after = JsonValue.object(values.after ?? {})[key] ?? null;

    return { before, after };
}
