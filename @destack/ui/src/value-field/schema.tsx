import type { Message } from "@destack/locale";
import { ActionInput, type ActionType } from "@destack/object";
import type { ObjectStoreDescription } from "@destack/object/client";
import { type schema, SchemaReference } from "@destack/schema";
import type { JSX } from "@destack/view";
import type { ValueInputProperties } from "./value-field.tsx";

/** Where an input sits: beside its label, below it in a card, or below it as the card's rows. */
export type SchemaInputPlacement = "inline" | "block" | "rows";

/** The input of a named schema: its id, placement and render function. */
export interface SchemaInput {
    /** The id of the named schema, such as `theme.theme`. */
    readonly schema: string;
    /** Where it sits in its row. */
    readonly placement: SchemaInputPlacement;
    /** Render it for a value of the schema. */
    readonly render: (properties: ValueInputProperties) => JSX.Element;
    /** List the texts a search finds it by, such as each action's title. */
    readonly texts: (description: ObjectStoreDescription) => Promise<readonly (Message | string)[]>;
}

/** Declare the input of a named schema. */
export function defineSchemaInput(input: {
    /** The named schema. */
    readonly schema: schema.Schema;
    /** Where it sits in its row. */
    readonly placement: SchemaInputPlacement;
    /** Render it for a value of the schema. */
    readonly render: (properties: ValueInputProperties) => JSX.Element;
    /** List the texts a search finds it by. */
    readonly texts?: SchemaInput["texts"];
}): SchemaInput {
    // read the schema id from its metadata
    const { schema: named, placement, render, texts = async () => [] } = input;
    const metadata: { readonly id?: unknown } | undefined = named.meta();
    const id = metadata?.id;
    if (typeof id !== "string") {
        throw new TypeError("a schema input needs a schema with an id");
    }

    return { schema: id, placement, render, texts };
}

/** The named schema inputs of a view, the last declared first. */
export class SchemaInputs {
    /** The inputs, in the order they were declared. */
    readonly inputs: readonly SchemaInput[];

    /** Take the inputs, the last declared one first. */
    constructor(inputs: readonly SchemaInput[]) {
        this.inputs = inputs;
    }

    /** Find the input of a value's named schema. */
    find(type: ActionType): SchemaInput | undefined {
        // read the schema name of a JSON value
        const name = type.kind === "json" ? SchemaReference.root(type.schema) : null;

        return name === null ? undefined : this.inputs.findLast((each) => each.schema === name);
    }

    /** Read the placement of a value's input. */
    placement(type: ActionType): SchemaInputPlacement {
        // set a list as rows below its label, and tags or toggles beside it
        const item = ActionInput.item(type);
        const isRows = item !== undefined && item.kind !== "text" && item.kind !== "choice";

        // set members below the label
        const structure = type.kind === "json" ? ActionInput.structure(type) : type;
        const isMembers = structure?.kind === "struct" || structure?.kind === "variant";
        const given = this.find(type)?.placement;

        return given ?? (isRows ? "rows" : isMembers ? "block" : "inline");
    }

    /** Add inputs on top, such as an app's. */
    with(inputs: readonly SchemaInput[]): SchemaInputs {
        return new SchemaInputs([...this.inputs, ...inputs]);
    }
}
