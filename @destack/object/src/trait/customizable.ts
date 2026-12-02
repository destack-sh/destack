import { schema } from "@destack/schema";
import { field } from "../field/field.ts";
import type { ObjectDefinition } from "../object/object.ts";
import type { Erasure, TraitBehavior } from "./trait.ts";
import { callableTrait } from "./trait.ts";

/** The longest property key, a name of up to a few words in camel case. */
const KEY_LENGTH = 64;

/** The key a property's values are stored under, such as `customer`, fixed at its creation. */
export const PropertyKey = schema
    .string()
    .max(KEY_LENGTH)
    .regex(/^[a-z][a-zA-Z0-9]*$/u);
/** The key a property's values are stored under, such as `customer`, fixed at its creation. */
export type PropertyKey = schema.Infer<typeof PropertyKey>;

/** The values of an object's properties by key. */
export const PropertyValues = schema.record(PropertyKey, schema.json());
/** The values of an object's properties by key. */
export type PropertyValues = schema.Infer<typeof PropertyValues>;

/** How a type takes the properties people define for it in a space. */
export type CustomizableDefinition = true;

/** The field customization adds: the values of the object's properties. */
export type CustomizedFieldsOf<Definition> = Definition extends CustomizableDefinition
    ? {
          /** The values of the object's properties, by key. */
          readonly properties: ReturnType<typeof Customizable.propertiesField>;
      }
    : {};

/** Objects holding values of properties people define in their space, beside their fields. */
export const Customizable = {
    /** Add the properties field a customizable definition has, refusing one it declares itself. */
    expand<Definition extends ObjectDefinition>(
        definition: Definition,
    ): Erasure<Definition, "fields"> {
        // leave a definition customizing nothing
        if (definition.customizable === undefined) {
            return definition;
        }

        // add the properties field
        const declared = definition.fields ?? {};
        if (Object.hasOwn(declared, "properties")) {
            throw new TypeError(
                `object '${definition.name}' cannot declare field properties: its customization adds it`,
            );
        }

        return {
            ...definition,
            fields: { ...declared, properties: Customizable.propertiesField() },
        };
    },

    /** The field storing an object's property values. */
    propertiesField() {
        return field.json(PropertyValues).default({});
    },
};

/** Customizable objects, their property values in one JSON field. */
const customizableTrait: TraitBehavior<CustomizableDefinition> = {
    key: "customizable",
    storages: ["durable"],
    options: (definition) => definition.customizable,
    columns: () => ({}),
    constraints: () => [],
    methods: () => ({}),
};

/** Give objects the properties people define for their type in a space. */
export const customizable = callableTrait("customizable", customizableTrait, true);
