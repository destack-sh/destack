import { creating, Place, type ObjectRow, type ObjectType } from "@destack/object";
import * as style from "@destack/style";
import { color, space, weight } from "@destack/theme/tokens.stylex";
import {
    type JSX,
    omit,
    onCleanup,
    place,
    Show,
    useActions,
    useAppearance,
    useContext,
    createSignal,
} from "@destack/view";
import { ANCHOR_SCROLLER, AnchorContext, useEntryScroll } from "../scroll-area/anchor.ts";
import { ActionSelect } from "../action/index.ts";
import { ChoiceIcon } from "../choice-icon/index.ts";
import { Button } from "../button/index.ts";
import { ObjectNavigationContext } from "../object-chip/index.ts";
import { ABSENT, ObjectFieldValue } from "../value-field/index.ts";
import { Table, type TableElementProperties, TableRow, tableControl } from "../table/index.ts";
import { LineText } from "../line-text/index.ts";

/** The styles of a table of objects: its title buttons and value cells. */
const styles = style.create({
    // scroll the table inside the screen, inset as a list's rows are
    viewport: {
        flexGrow: 1,
        minHeight: 0,
        overflow: "auto",
        paddingInline: space[2],
        paddingBlockEnd: space[8],
    },
    // a title that starts where its column's heading does
    title: {
        marginInlineStart: `calc(-1 * ${space[2]})`,
    },
    // lay out a title nothing opens as the link's content
    plain: {
        display: "inline-flex",
        alignItems: "center",
        gap: space[2],
        fontWeight: weight.medium,
    },
    // gray a title that reads untitled, as an empty value's placeholder is
    untitled: {
        color: color.mutedForeground,
    },
    value: {
        // fill the cell, so an empty one takes a press
        width: "max-content",
        minWidth: "100%",
        // leave room for the whole value up to a long one
        maxWidth: "24rem",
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
    const starting = () => new Place().with(creating(properties.object), () => ({}));
    const actions = useActions();
    onCleanup(actions.place(starting));

    // keep where the table is scrolled to in its entry
    const [scroller, setScroller] = createSignal<HTMLElement>();
    const reveals = useEntryScroll(scroller);

    return (
        <AnchorContext value={reveals}>
            <div
                data-slot="object-table-viewport"
                {...{ [ANCHOR_SCROLLER]: "" }}
                ref={setScroller}
                {...style.attrs(styles.viewport)}
            >
                <Table
                    {...omit(properties, "object")}
                    ref={place(starting)}
                    data-slot="object-table"
                />
            </div>
        </AnchorContext>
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
            data-anchor={properties.row.id}
            ref={place(() =>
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
}

/** Render an object's icon and title as the link to its page, plain where nothing opens it. */
export function ObjectTableTitle(properties: ObjectTableTitleProperties): JSX.Element {
    // read how the object looks, and its link through the frame
    const appearance = useAppearance(properties.object);
    const face = () => appearance(properties.row);
    const navigation = useContext(ObjectNavigationContext);
    const link = () => navigation?.link(properties.object.page(properties.row));
    const content = () => (
        <>
            <ChoiceIcon choice={{ value: properties.row.id, ...face() }} />
            <span {...style.attrs(face().isUntitled && styles.untitled)}>
                <LineText text={face().title} />
            </span>
        </>
    );

    return (
        <Show when={link()} fallback={<span {...style.attrs(styles.plain)}>{content()}</span>}>
            {(found) => (
                <Button
                    variant="ghost"
                    size="sm"
                    xstyle={styles.title}
                    render={(attributes) => <a {...attributes} {...found()} />}
                >
                    {content()}
                </Button>
            )}
        </Show>
    );
}

/** The properties of an object's value in a table. */
export interface ObjectTableValueProperties {
    /** The object's type. */
    readonly object: ObjectType;
    /** The object. */
    readonly row: ObjectRow;
    /** The field the value shows. */
    readonly name: string;
}

/** Render a field's value as the select that sets it, or as it is where no menu asks for it. */
export function ObjectTableValue(properties: ObjectTableValueProperties): JSX.Element {
    // leave a structure without a list, such as hours, to the inputs of the object's page
    const isAsked = () => {
        const { object, row, name } = properties;
        const input = object.isSettable(name, [row])
            ? object.setter(name).inputs.find((each) => each.name === name)
            : undefined;

        return input?.isAsked === true;
    };

    return (
        <Show
            when={isAsked()}
            fallback={
                <ObjectFieldValue
                    object={properties.object}
                    row={properties.row}
                    name={properties.name}
                    properties={{}}
                />
            }
        >
            <ActionSelect
                action={properties.object.setter(properties.name)}
                placeholder={ABSENT}
                variant="ghost"
                size="sm"
                xstyle={[tableControl.cell, styles.value]}
            />
        </Show>
    );
}
