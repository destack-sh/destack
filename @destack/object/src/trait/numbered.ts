import { t } from "@destack/locale";
import { defineTable, identifier, integer, TABLE, text, unique } from "@destack/db";
import type { Snapshot } from "@destack/db/database";
import { JsonValue, present, schema } from "@destack/schema";
import { field } from "../field/field.ts";
import { ObjectError } from "../error/error.ts";
import type { MethodCall } from "../method/call.ts";
import type { ObjectDefinition, ObjectType } from "../object/object.ts";
import { type Erasure, type TraitBehavior, callableTrait, derivePermissions } from "./trait.ts";

/** The permission whose holders set numbers themselves, as an import keeping its numbers. */
const ASSIGN = "assign";

/** How a type numbers its objects, when, and how their identifiers read. */
export type NumberedDefinition =
    | true
    | {
          /** The field whose values each start a count, the scope when absent. */
          readonly within?: string;
          /** The field whose object or keyed ancestor gives the key, `within` when absent. */
          readonly key?: string;
          /** The key identifiers start with when no object gives one, such as TASK. */
          readonly defaultKey?: string;
          /** The first number of each count, 1 when absent. */
          readonly start?: number;
          /** The method issuing the number, such as a finalize transition; creation when absent. */
          readonly at?: string;
          /** How identifiers read: from the key at each read, or fixed when issued. */
          readonly identifier?: "live" | "frozen";
          /** The literal text an identifier starts with, such as "#" or "INV-". */
          readonly prefix?: string;
      };

/** The numbering of an object type, its options resolved. */
export interface Numbering {
    /** The field numbers count within: "parent", a field, or "scope" across the type's scope. */
    readonly field: string;
    /** The column numbers count within, "scope" when the type counts across its scope. */
    readonly within: string;
    /** The field whose object, or its nearest keyed ancestor, gives the key, absent for none. */
    readonly key: string | undefined;
    /** The key identifiers start with when no object gives one, absent to require one. */
    readonly defaultKey: string | undefined;
    /** The first number of each count. */
    readonly start: number;
    /** The method issuing the number, absent when creation issues it. */
    readonly at: string | undefined;
    /** How identifiers read, absent for a type showing numbers alone. */
    readonly identifier: "live" | "frozen" | undefined;
    /** The literal text identifiers start with, absent for none. */
    readonly prefix: string | undefined;
}

/** The fields numbering adds: the number, and the identifier or former numbers it keeps. */
export type NumberedFieldsOf<Definition> = Definition extends NumberedDefinition
    ? {
          /** The object's number, null until its store issues it. */
          readonly number: ReturnType<typeof Numbered.numberField>;
      } & (Definition extends { readonly identifier: "frozen" }
          ? {
                /** The identifier as issued, never read again from the prefix and key. */
                readonly identifier: ReturnType<typeof Numbered.identifierField>;
            }
          : {})
    : {};

/** The object a reference field points at, as a stored reference or as the related row itself. */
const Target = schema.looseObject({
    /** The object's identifier. */
    id: schema.string(),
});

/** The last number each type issued within each value it counts within, never reused. */
export const counter = defineTable("counter", {
    /** The scope with the numbered objects. */
    scope: text("scope").primaryKey(),
    /** The package declaring the numbered type. */
    packageId: identifier("package_id", "package").primaryKey(),
    /** The numbered type. */
    type: text("type").primaryKey(),
    /** The value numbers count within: a parent's or a field's, or the scope itself. */
    within: text("within").primaryKey(),
    /** The last number issued. */
    last: integer("last").notNull(),
});

/** Objects numbered within a scope or a column's value, each number issued once. */
export const Numbered = {
    /** Add the fields a numbered definition has, refusing fields it declares itself. */
    expand<Definition extends ObjectDefinition>(
        definition: Definition,
    ): Erasure<Definition, "fields"> {
        // leave a definition numbering nothing
        const numbered = definition.numbered;
        if (numbered === undefined) {
            return definition;
        }

        // add the number, and the identifier a frozen one keeps
        const options = numbered === true ? {} : numbered;
        const added = {
            number: Numbered.numberField(),
            ...(options.identifier === "frozen" ? { identifier: Numbered.identifierField() } : {}),
        };

        // refuse a declared field of the same name
        const declared = definition.fields ?? {};
        const taken = Object.keys(added).find((name) => Object.hasOwn(declared, name));
        if (taken !== undefined) {
            throw new TypeError(
                `object '${definition.name}' cannot declare field '${taken}': its numbering adds it`,
            );
        }

        return { ...definition, fields: { ...declared, ...added } };
    },

    /** The field storing an object's number, set once, by holders of the assign permission only. */
    numberField() {
        return field
            .integer()
            .optional()
            .immutable()
            .guardWrite(ASSIGN)
            .labeled(t.context("label")`ID`, "hash");
    },

    /** The field storing a frozen identifier, set once, by holders of the assign permission. */
    identifierField() {
        return field.string().optional().immutable().guardWrite(ASSIGN);
    },

    /** Resolve a definition's numbering, refusing a column it does not have or a bad start. */
    of(
        definition: Pick<ObjectDefinition, "name" | "numbered" | "nested" | "fields">,
    ): Numbering | undefined {
        // number nothing without the trait
        const numbered = definition.numbered;
        if (numbered === undefined) {
            return undefined;
        }
        const options = numbered === true ? {} : numbered;
        const counted = options.within ?? "scope";

        // count within the parent's column, or the field's: a reference's identifier column
        const declared = definition.fields?.[counted];
        const within =
            counted === "parent"
                ? "parentId"
                : declared === undefined
                  ? counted
                  : declared.key(counted);

        // require the required parent of a nested type, or a required field
        const { nested } = definition;
        const isParent = counted === "parent" && nested !== undefined;
        if (within !== "scope" && !isParent && declared === undefined) {
            throw new TypeError(
                `object '${definition.name}' numbers within '${within}', but does not declare it`,
            );
        } else if (
            within !== "scope" &&
            (isParent ? nested?.optional === true : declared?.required !== true)
        ) {
            throw new TypeError(
                `object '${definition.name}' numbers within '${within}', which every object must have`,
            );
        }

        // require live identifiers to count across the scope, so a move never renumbers one
        if (options.identifier === "live" && within !== "scope") {
            throw new TypeError(
                `object '${definition.name}' has live identifiers, so it numbers across its scope`,
            );
        }

        // read the key from a declared field, the counted one by default, required without a default
        const key = options.key ?? (counted === "scope" ? undefined : counted);
        const keyField =
            key === undefined || key === "parent" ? undefined : definition.fields?.[key];
        const isOptional = keyField?.required !== true && options.defaultKey === undefined;
        if (key !== undefined && key !== "parent" && (keyField === undefined || isOptional)) {
            throw new TypeError(
                `object '${definition.name}' reads its key from '${key}', which every object must have`,
            );
        }

        // require a whole first number of at least 1
        const start = options.start ?? 1;
        if (!Number.isInteger(start) || start < 1) {
            throw new TypeError(`object '${definition.name}' starts its numbers at ${start}`);
        }

        return {
            field: counted,
            within,
            key,
            defaultKey: options.defaultKey,
            start,
            at: options.at,
            identifier: options.identifier,
            prefix: options.prefix,
        };
    },

    /** Issue the next number within a row's value, raising its counter to it. */
    async issue(
        object: ObjectType,
        values: Readonly<Record<string, unknown>>,
        context: MethodCall,
    ): Promise<number> {
        // count on from the counter, which no deletion lowers, starting at the first number
        const numbering = Numbered.numbering(object);
        const key = {
            ...Numbered.counterKey(object, values),
            within: Numbered.within(object, values),
        };
        const [before] = await context.read(counter).findMany({ where: key });
        const number = before === undefined ? numbering.start : before.last + 1;

        // raise the counter to the issued number, so no later object takes it again
        await context.write({
            table: counter,
            before: before ?? null,
            after: { ...key, last: number },
        });

        return number;
    },

    /** Read the columns a creation writes: none when assigned or issued later, else its number. */
    async created(
        object: ObjectType,
        values: Readonly<Record<string, unknown>>,
        context: MethodCall,
    ): Promise<Readonly<Record<string, unknown>>> {
        // keep an assigned number, and leave one a later method issues unset
        const assigned = values["number"];
        if (assigned !== undefined && assigned !== null) {
            return {};
        } else if (Numbered.numbering(object).at !== undefined) {
            return { number: null };
        }

        return Numbered.take(object, values, context);
    },

    /** Take the next number, as the columns it writes: the number and any frozen identifier. */
    async take(
        object: ObjectType,
        values: Readonly<Record<string, unknown>>,
        context: MethodCall,
    ): Promise<Readonly<Record<string, unknown>>> {
        // leave a prediction's number to its home, refusing a sandbox, which cannot read its counter
        const numbering = Numbered.numbering(object);
        if (context.execution.isPredicted) {
            return { number: null };
        }

        // issue the next number, fixing the identifier it reads as now when frozen
        const number = await Numbered.issue(object, values, context);
        if (numbering.identifier !== "frozen") {
            return { number };
        }
        const key = await Numbered.key(object, values, context);

        return { number, identifier: Numbered.format(numbering, key, number) };
    },

    /** Read the columns a target writes once moved or at the method issuing its number. */
    async changed(
        object: ObjectType,
        target: Readonly<Record<string, unknown>>,
        changes: Readonly<Record<string, unknown>>,
        context: MethodCall,
    ): Promise<Readonly<Record<string, unknown>>> {
        // issue a number at the method issuing it, once
        const numbering = Numbered.numbering(object);
        const values = { ...target, ...changes };
        if (context.name === numbering.at && target["number"] === null) {
            return Numbered.take(object, values, context);
        }

        // keep the number of a target staying within its value
        const moved =
            changes[numbering.field] === undefined ? undefined : Numbered.value(object, changes);
        if (
            moved === undefined ||
            moved === Numbered.value(object, target) ||
            target["number"] === null
        ) {
            return {};
        }

        // refuse moving a frozen identifier, and renumber a plain number in its new count
        if (numbering.identifier === "frozen") {
            throw ObjectError.of(
                "OBJECT_BLOCKED",
                `cannot move ${object.name}: its identifier is frozen`,
            );
        }

        return Numbered.take(object, values, context);
    },

    /** Raise the counter to a number a caller assigned, so no later object takes it again. */
    async raise(
        object: ObjectType,
        row: Readonly<Record<string, unknown>>,
        context: MethodCall,
    ): Promise<void> {
        // record nothing for an object still waiting for its number
        if (row["number"] === null || row["number"] === undefined) {
            return;
        }

        // raise the counter to the issued number, which an assigned lower number leaves as it is
        const key = { ...Numbered.counterKey(object, row), within: Numbered.within(object, row) };
        const [before] = await context.read(counter).findMany({ where: key });
        const issued = schema.number().parse(row["number"]);
        if (before !== undefined && before.last >= issued) {
            return;
        }
        await context.write({
            table: counter,
            before: before ?? null,
            after: { ...key, last: issued },
        });
    },

    /** Read the number a store issued an object, which only a prediction lacks. */
    number(row: { readonly number: number | null }): number {
        return present(row.number, "the number its store issued");
    },

    /** Read an object's identifier, such as TRK-214, absent while it waits for its number. */
    async identifier(
        object: ObjectType,
        row: Readonly<Record<string, unknown>>,
        reader: Pick<Snapshot, "read">,
    ): Promise<string | undefined> {
        // read a frozen identifier as issued, and none before the number
        const numbering = Numbered.numbering(object);
        if (numbering.identifier === undefined) {
            throw new TypeError(`object ${object.name} has no identifiers`);
        } else if (numbering.identifier === "frozen") {
            return schema.string().nullable().parse(row["identifier"]) ?? undefined;
        } else if (row["number"] === null) {
            return undefined;
        }

        // read a live one from the prefix and the current key
        const key = await Numbered.key(object, row, reader);

        return Numbered.format(numbering, key, schema.number().parse(row["number"]));
    },

    /** Find the object an identifier names in a scope: frozen as issued, live by its number. */
    async find(
        object: ObjectType,
        scope: string,
        named: string,
        reader: Pick<Snapshot, "read">,
    ): Promise<Readonly<Record<string, unknown>> | undefined> {
        // find a frozen identifier as issued
        if (Numbered.numbering(object).identifier === "frozen") {
            return reader.read(object.table).findFirst({ where: { scope, identifier: named } });
        }

        // find a live one by its number, whatever key it was read with
        const number = Numbered.parse(object, named);

        return number === undefined
            ? undefined
            : reader.read(object.table).findFirst({ where: { scope, number } });
    },

    /** Read the number an identifier names after its prefix and key, absent for other text. */
    parse(object: ObjectType, named: string): number | undefined {
        const digits = Numbered.pattern(Numbered.numbering(object)).exec(named)?.[1];

        return digits === undefined ? undefined : Number(digits);
    },

    /** Read the pattern identifiers follow: the prefix, any key and "-", then a whole number. */
    pattern(numbering: Numbering): RegExp {
        return new RegExp(`^${RegExp.escape(numbering.prefix ?? "")}(?:.+-)?([1-9][0-9]*)$`, "u");
    },

    /** Format an identifier: the prefix, the key, and the number. */
    format(numbering: Numbering, key: string | undefined, number: number): string {
        return `${numbering.prefix ?? ""}${key === undefined ? "" : `${key}-`}${number}`;
    },

    /** Read the type whose key starts identifiers, absent for identifiers without a key. */
    keyType(object: ObjectType): ObjectType | undefined {
        // read none, the parent's type, or the referenced type
        const { key } = Numbered.numbering(object);
        const parent = object.parent?.object;
        if (key === undefined) {
            return undefined;
        } else if (key === "parent") {
            return parent === "any" ? undefined : parent;
        }

        return object.fields[key]?.target?.();
    },

    /** Read the identifier of the object giving a row's key, absent for none. */
    keyHolder(object: ObjectType, values: Readonly<Record<string, unknown>>): string | undefined {
        const { key } = Numbered.numbering(object);

        return key === undefined ? undefined : Target.nullish().parse(values[key])?.id;
    },

    /** Read the key a row's identifier starts with, reading its scope's key objects. */
    async key(
        object: ObjectType,
        values: Readonly<Record<string, unknown>>,
        reader: Pick<Snapshot, "read"> | Pick<MethodCall, "read">,
    ): Promise<string | undefined> {
        // read the scope's key objects, few such as projects, none for identifiers without a key
        const keyType = Numbered.keyType(object);
        const scope = Numbered.scope(values);
        const rows =
            keyType === undefined
                ? []
                : await reader.read(keyType.table).findMany({ where: { scope } });
        const byId = new Map(rows.map((row) => [schema.string().parse(row["id"]), row]));

        return Numbered.keyOf(object, values, byId);
    },

    /** Read the key a row's identifier starts with: its object's, an ancestor's, or the default. */
    keyOf(
        object: ObjectType,
        values: Readonly<Record<string, unknown>>,
        rows: ReadonlyMap<string, Readonly<Record<string, unknown>>>,
    ): string | undefined {
        // read none without a key, and walk up from the key object, else take the default
        const keyType = Numbered.keyType(object);
        const holder = Numbered.keyHolder(object, values);
        const { defaultKey } = Numbered.numbering(object);
        const nearest =
            keyType === undefined || holder === undefined
                ? undefined
                : Numbered.nearestKey(keyType, holder, rows);

        return nearest ?? defaultKey;
    },

    /** Read the nearest key from an object up through its parents, absent when none has one. */
    nearestKey(
        type: ObjectType,
        id: string,
        rows: ReadonlyMap<string, Readonly<Record<string, unknown>>>,
    ): string | undefined {
        // read the object
        const row = present(rows.get(id), `${type.name} '${id}'`);
        const key = type.readKey(row);
        const parent = Target.nullish().parse(row["parent"])?.id;

        // read its own key, else its parent's nearest
        if (key !== undefined) {
            return key;
        } else if (parent !== undefined) {
            return Numbered.nearestKey(type, parent, rows);
        }

        return undefined;
    },

    /** Read a numbered type's numbering, which every caller of these verbs has. */
    numbering(object: ObjectType): Numbering {
        return present(object.numbering, `the numbering of ${object.name}`);
    },

    /** Read the value a row's number counts within. */
    within(object: ObjectType, values: Readonly<Record<string, unknown>>): string {
        return schema.string().parse(Numbered.value(object, values));
    },

    /** Read the stored value numbers count within from a record. */
    value(object: ObjectType, values: Readonly<Record<string, unknown>>): unknown {
        return object.table[TABLE].row(JsonValue.object(values))[Numbered.numbering(object).within];
    },

    /** Read the counter's key of a row's type in its scope. */
    counterKey(object: ObjectType, values: Readonly<Record<string, unknown>>) {
        return { scope: Numbered.scope(values), packageId: object.package.id, type: object.name };
    },

    /** Read a row's scope. */
    scope(values: Readonly<Record<string, unknown>>): string {
        return schema.string().parse(values["scope"]);
    },
};

/** Numbered objects, each number unique within its scope or column value. */
const numberedTrait: TraitBehavior<Numbering> = {
    key: "numbered",
    storages: ["durable"],
    options: (definition) => Numbered.of(definition),
    columns: () => ({}),
    constraints: (options, table, columns) => [
        unique(`${table}_number`).on(
            present(columns[options.within], `the column of ${options.within}`),
            present(columns["number"], "the number column"),
        ),
    ],
    // let only roles grant setting a number, as an import keeping its numbers needs
    policy: (_options, _object, permissions) => derivePermissions(permissions, [ASSIGN]),
    methods: () => ({}),
    validate: (options, object) => {
        // require a mutating method issuing the number, when another than creation does
        const issuing = options.at === undefined ? undefined : object.methods[options.at];
        if (options.at !== undefined && issuing?.mutates !== true) {
            throw new TypeError(
                `object ${object.name} issues numbers at '${options.at}', which is no method changing it`,
            );
        }

        // require identifiers reading a key to read it from a keyed type
        const keyType = Numbered.keyType(object);
        if (
            options.identifier !== undefined &&
            keyType !== undefined &&
            keyType.keyed === undefined
        ) {
            throw new TypeError(
                `object ${object.name} reads its identifiers' key from '${options.key}', which has no key`,
            );
        }
    },
};

/** Number objects within their scope or a column's value, and name them by identifiers. */
export const numbered = callableTrait("numbered", numberedTrait, true);
