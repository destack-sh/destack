import { creating, Place, type ObjectRow, type ObjectType } from "@destack/object";
import * as style from "@destack/style";
import { space } from "@destack/theme/tokens.stylex";
import { type JSX, omit, provide, provideOnPage, useAppearance } from "@destack/view";
import { ActionSelect } from "../action/index.ts";
import { ChoiceIcon } from "../choice-icon/index.ts";
import { Button } from "../button/index.ts";
import { Table, type TableElementProperties, TableRow } from "../table/index.ts";

/** The styles of a table of objects: its title buttons and value cells. */
const styles = style.create({
    // a title that starts where its column's heading does
    title: {
        marginInlineStart: `calc(-1 * ${space[2]})`,
        fontWeight: "inherit",
    },
    // a value that fills its cell, so an empty one still takes a press
    value: {
        width: "100%",
        justifyContent: "flex-start",
        marginInlineStart: `calc(-1 * ${space[2]})`,
    },
});

/** The properties of a table of objects, its table's attributes included. */
export type ObjectTableProperties = TableElementProperties<JSX.HTMLAttributes<HTMLTableElement>> & {
    /** The objects' type. */
    readonly object: ObjectType;
};

/** Render a table of objects of a type, the place that creates them. */
export function ObjectTable(properties: ObjectTableProperties): JSX.Element {
    // create the table's objects from it, and from the page where no part nearer starts any
    const starting = () => new Place().with(creating(properties.object), {});
    provideOnPage(starting);

    return (
        <Table {...omit(properties, "object")} ref={provide(starting)} data-slot="object-table" />
    );
}

/** The properties of a table's row of an object. */
export interface ObjectTableRowProperties {
    /** The object's type. */
    readonly object: ObjectType;
    /** The object. */
    readonly row: ObjectRow;
    /** The row's cells. */
    readonly children: JSX.Element;
}

/** Render a table's row of an object, the place its cells act on it from. */
export function ObjectTableRow(properties: ObjectTableRowProperties): JSX.Element {
    return (
        <TableRow
            ref={provide(() =>
                Place.current(properties.object.reference(properties.row.scope, properties.row.id)),
            )}
        >
            {properties.children}
        </TableRow>
    );
}

/** The properties of an object's title in a table. */
export interface ObjectTableTitleProperties {
    /** The object's type. */
    readonly object: ObjectType;
    /** The object. */
    readonly row: ObjectRow;
    /** Open the object. */
    readonly onOpen: () => void;
}

/** Render an object's icon and title as the button that opens it. */
export function ObjectTableTitle(properties: ObjectTableTitleProperties): JSX.Element {
    const appearance = useAppearance(properties.object);
    const face = () => appearance(properties.row);

    return (
        <Button variant="ghost" size="sm" xstyle={styles.title} onClick={() => properties.onOpen()}>
            <ChoiceIcon choice={{ value: properties.row.id, ...face() }} />
            {face().title}
        </Button>
    );
}

/** The properties of an object's value in a table. */
export interface ObjectTableValueProperties {
    /** The object's type. */
    readonly object: ObjectType;
    /** The field the value sets. */
    readonly name: string;
}

/** Render a field's value as the select that sets it, blank while empty. */
export function ObjectTableValue(properties: ObjectTableValueProperties): JSX.Element {
    return (
        <ActionSelect
            action={properties.object.setter(properties.name)}
            placeholder=""
            variant="ghost"
            size="sm"
            xstyle={styles.value}
        />
    );
}
