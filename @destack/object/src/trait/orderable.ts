import {
    type Column,
    index,
    type OpenCondition,
    type Row,
    TABLE,
    Table,
    type TableConstraint,
} from "@destack/db";
import { type Message, t } from "@destack/locale";
import { type JsonObject, present, schema } from "@destack/schema";
import { field } from "../field/field.ts";
import { FractionalIndex } from "../field/fractional-index.ts";
import type { ObjectDefinition, ObjectType } from "../object/object.ts";
import { ObjectError } from "../error/error.ts";
import type { MethodCall } from "../method/call.ts";
import type { Erasure, TraitBehavior } from "./trait.ts";
import { callableTrait } from "./trait.ts";

/** The labels of the inputs placing an object among its siblings, by input. */
const PLACE_LABELS: Readonly<Record<string, Message>> = {
    after: t.context("label")`after`,
    position: t.context("label")`position`,
};

/** The options of ordering objects among their siblings. */
export interface OrderedDefinition<Permissions extends string = string> {
    /** The fields whose values siblings share, the parent of a nested type when absent. */
    readonly within?: string | readonly string[];
    /** The permission moving an object among its siblings, the nesting's when that has one. */
    readonly move?: Permissions;
}

/** How a type orders its objects: among siblings of one parent, or of one field value. */
export type OrderableDefinition<Permissions extends string = string> =
    | true
    | OrderedDefinition<Permissions>;

/** Where an object goes among its siblings: last, or after one, first for null. */
export type Placement = "last" | { readonly after: string | null };

/** The ordering of an object type: the columns identifying each object's siblings. */
export interface Ordering {
    /** The properties siblings share beside scope: the parent's, a given field's, or none. */
    readonly within: readonly string[];
}

/** The field ordering adds: each object's place among its siblings. */
export type OrderedFieldsOf<Definition> = Definition extends OrderableDefinition
    ? {
          /** The object's place among its siblings. */
          readonly position: ReturnType<typeof Orderable.positionField>;
      }
    : {};

/** Objects ordered among their siblings by a fractional index, new ones placed after the last. */
export const Orderable = {
    /** Add the position field an ordered definition has, refusing a field it declares itself. */
    expand<Definition extends ObjectDefinition>(
        definition: Definition,
    ): Erasure<Definition, "fields"> {
        // leave a definition ordering nothing
        if (definition.orderable === undefined) {
            return definition;
        }

        // add the position field
        const declared = definition.fields ?? {};
        if (Object.hasOwn(declared, "position")) {
            throw new TypeError(
                `object '${definition.name}' cannot declare field position: its ordering adds it`,
            );
        }

        return { ...definition, fields: { ...declared, position: Orderable.positionField() } };
    },

    /** Resolve a definition's ordering to the sibling properties, absent if unordered. */
    of(
        definition: Pick<ObjectDefinition, "name" | "orderable" | "nested" | "fields">,
    ): Ordering | undefined {
        // order nothing without the trait
        const orderable = definition.orderable;
        if (orderable === undefined) {
            return undefined;
        }

        // order within the given fields, else the parent of a nested type, else the whole scope
        const given = orderable === true ? undefined : orderable.within;
        let within: readonly string[];
        if (given !== undefined) {
            within = typeof given === "string" ? [given] : given;
        } else if (definition.nested !== undefined) {
            within = ["parent"];
        } else {
            within = [];
        }

        return { within: within.flatMap((each) => Orderable.columns(definition, each)) };
    },

    /** Read the columns a field orders within: the nesting's parent, or a declared field's. */
    columns(
        definition: Pick<ObjectDefinition, "name" | "nested" | "fields">,
        within: string,
    ): readonly string[] {
        // take the parent's type and identifier among attachments, its identifier otherwise
        const { nested } = definition;
        if (within === "parent" && nested !== undefined) {
            return nested.in === "any" ? ["parentType", "parentId"] : ["parentId"];
        }

        // take the declared field's column
        const declared = definition.fields?.[within];
        if (declared === undefined) {
            throw new TypeError(
                `object '${definition.name}' orders within '${within}', but does not declare it`,
            );
        }

        return declared.keys(within);
    },

    /** The inputs placing an object among its siblings: after a sibling, or at a position. */
    inputs: ["after", "position"],

    /** The labels of the inputs placing an object. */
    labels: PLACE_LABELS,

    /** Place an object where an input says: at its position, after a sibling, first or last. */
    async at(
        object: ObjectType,
        values: Row,
        input: JsonObject,
        context: MethodCall,
    ): Promise<string> {
        // take an exact position, refusing both
        const { after, position } = input;
        if (after !== undefined && position !== undefined) {
            throw ObjectError.of(
                "PLACE_INVALID",
                `place of ${object.name} is invalid: takes either after or position`,
            );
        } else if (position !== undefined) {
            return FractionalIndex.parse(position);
        }

        // place it after the given sibling, else last
        const placement: Placement =
            after === undefined ? "last" : { after: schema.string().nullable().parse(after) };

        return await Orderable.place(object, values, placement, context);
    },

    /** Place an object with some values among its siblings there. */
    async place(
        object: ObjectType,
        values: Row,
        placement: Placement,
        context: MethodCall,
    ): Promise<string> {
        // read the siblings in the object's scope by the columns they share, leaving out the object
        const ordering = present(object.ordering, `the ordering of ${object.name}`);
        const definition = object.table[TABLE];
        const stored = definition.defaults(Table.values(object.table, values));
        const shared = ordering.within.map((column) => {
            const value = stored[column];

            return definition.compare(column, typeof value === "string" ? value : { isNull: true });
        });
        const scope = present(
            typeof values["scope"] === "string" ? values["scope"] : undefined,
            "the ordered object's scope",
        );
        const id = typeof values["id"] === "string" ? { id: { ne: values["id"] } } : {};
        const scopes = new Set([
            scope,
            ...object.predefined.map((row) => schema.string().parse(row["scope"])),
        ]);
        const siblings = {
            AND: [...shared, { ...id, scope: scopes.size === 1 ? scope : { in: [...scopes] } }],
        };
        const reader = context.read(object.table);
        const edge = async (direction: "asc" | "desc", where: OpenCondition) => {
            const [row] = await reader.findMany({
                where: { AND: [siblings, where] },
                orderBy: { position: direction },
                limit: 1,
            });

            return row === undefined ? undefined : FractionalIndex.parse(row["position"]);
        };

        // find the positions before and after the place
        const { random } = context.environment;
        if (placement === "last") {
            return FractionalIndex.place(await edge("desc", {}), undefined, random);
        } else if (placement.after === null) {
            return FractionalIndex.place(undefined, await edge("asc", {}), random);
        }
        const anchor = await reader.findFirst({
            where: { AND: [siblings, { id: placement.after }] },
        });
        if (anchor === undefined) {
            throw ObjectError.of(
                "PLACE_INVALID",
                `place of ${object.name} is invalid: '${placement.after}' is not its sibling`,
            );
        }
        const position = FractionalIndex.parse(anchor["position"]);

        return FractionalIndex.place(
            position,
            await edge("asc", { position: { gt: position } }),
            random,
        );
    },

    /** Index the siblings in order within the objects' scope. */
    order(
        options: Ordering,
        table: string,
        columns: Readonly<Record<string, Column>>,
    ): TableConstraint {
        // index the scope, the sibling columns, then the position
        const scope = columns["scope"];
        const position = present(columns["position"], "the position column");
        const within = options.within.map((name) =>
            present(columns[name], `the column of ${name}`),
        );
        const [first, ...rest] = [...(scope === undefined ? [] : [scope]), ...within, position];

        return index(`${table}_order`).on(present(first, "the first ordered column"), ...rest);
    },

    /** The field storing an object's place among its siblings. */
    positionField() {
        return field.fractionalIndex().default(FractionalIndex.between(undefined, undefined));
    },
};

/** Ordered objects, each sibling group in an index of scope, parent or field, and position. */
const orderableTrait: TraitBehavior<Ordering> = {
    key: "orderable",
    options: (definition) => Orderable.of(definition),
    columns: () => ({}),
    constraints: (options, table, columns) => [Orderable.order(options, table, columns)],
    methods: () => ({}),
};

/** Order objects among their siblings by position. */
export const orderable = callableTrait("orderable", orderableTrait, true);
