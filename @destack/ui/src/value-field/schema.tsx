import type { Message } from "@destack/locale";
import { ActionInput, type ActionValue } from "@destack/object";
import type { ObjectStoreDescription } from "@destack/object/client";
import { type schema, SchemaReference } from "@destack/schema";
import type { JSX } from "@destack/view";
import type { ValueInputProperties } from "./value-field.tsx";

/** Where an input sits: beside its label, below it in a card, or below it as the card's rows. */
export type SchemaInputPlacement = "inline" | "block" | "rows";

/** The input of a named schema's values: the schema's id, where it sits, and how it draws. */
export interface SchemaInput {
    /** The id of the named schema, such as `theme.theme`. */
    readonly schema: string;
    /** Where it sits in its row. */
    readonly placement: SchemaInputPlacement;
    /** Render it for a value of the schema. */
    readonly render: (properties: ValueInputProperties) => JSX.Element;
    /** List the texts in its content a search finds it by, such as each action's title. */
    readonly texts: (description: ObjectStoreDescription) => Promise<readonly (Message | string)[]>;
}

/** Declare the input of a named schema's values, refusing a schema without an id. */
export function defineSchemaInput(input: {
    /** The named schema. */
    readonly schema: schema.Schema;
    /** Where it sits in its row. */
    readonly placement: SchemaInputPlacement;
    /** Render it for a value of the schema. */
    readonly render: (properties: ValueInputProperties) => JSX.Element;
    /** List the texts in its content a search finds it by, none for an input without content. */
    readonly texts?: SchemaInput["texts"];
}): SchemaInput {
    // read the id the schema's metadata gives it
    const { schema: named, placement, render, texts = async () => [] } = input;
    const metadata: { readonly id?: unknown } | undefined = named.meta();
    const id = metadata?.id;
    if (typeof id !== "string") {
        throw new TypeError("a schema input needs a schema with an id");
    }

    return { schema: id, placement, render, texts };
}

/** The inputs of named schemas a view draws values with, the last declared one first. */
export class SchemaInputs {
    /** The inputs, in the order they were declared. */
    readonly inputs: readonly SchemaInput[];

    /** Take the inputs, the last declared one first. */
    constructor(inputs: readonly SchemaInput[]) {
        this.inputs = inputs;
    }

    /** Find the input of a value's named schema, none for a value of no named schema. */
    find(type: ActionValue): SchemaInput | undefined {
        // read the name of a JSON value's schema
        const name = type.kind === "json" ? SchemaReference.root(type.schema) : null;

        return name === null ? undefined : this.inputs.findLast((each) => each.schema === name);
    }

    /** Read where a value's input sits: its schema's place, below for rows, else beside. */
    placement(type: ActionValue): SchemaInputPlacement {
        // set a list of rows below its label, and tags or toggles beside it
        const item = ActionInput.item(type);
        const isRows = item !== undefined && item.kind !== "text" && item.kind !== "choice";

        return this.find(type)?.placement ?? (isRows ? "block" : "inline");
    }

    /** Add inputs over these, such as an app's own. */
    with(inputs: readonly SchemaInput[]): SchemaInputs {
        return new SchemaInputs([...this.inputs, ...inputs]);
    }
}
