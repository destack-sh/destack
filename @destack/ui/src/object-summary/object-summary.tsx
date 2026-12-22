import type { IconName } from "@destack/icon/name";
import type { ObjectRow, ObjectType } from "@destack/object";
import * as style from "@destack/style";
import { text } from "@destack/theme/text";
import { color, icon, size, space, weight } from "@destack/theme/tokens.stylex";
import { For, type JSX } from "@destack/view";
import { Button } from "../button/index.ts";
import { FieldSizeContext } from "../field/index.ts";
import { Icon } from "../icon/index.ts";
import { icons } from "../icon/icons.stylex.ts";
import { ObjectPropertiesValues, ObjectProperty } from "../object-properties/index.ts";
import { Popover, PopoverContent, PopoverTrigger } from "../popover/index.ts";

/** The styles of an object's summary. */
const styles = style.create({
    summary: {
        display: "flex",
        flexDirection: "column",
        gap: space[2],
    },
    // set the icon and the text at the edges of a panel's other rows
    line: {
        display: "grid",
        gridTemplateColumns: `${icon.base} minmax(0, 1fr)`,
        alignItems: "start",
    },
    icon: {
        [icons.size]: icon.base,
        display: "grid",
        placeItems: "center",
        height: size[1],
        color: color.mutedForeground,
    },
    content: {
        display: "flex",
        flexWrap: "wrap",
        alignItems: "center",
        columnGap: space[1],
        minHeight: size[1],
        minWidth: 0,
    },
    // set a value as prose, not as a button's label
    value: {
        fontWeight: weight.regular,
    },
    strong: {
        fontWeight: weight.medium,
    },
    quiet: {
        fontWeight: weight.regular,
        color: color.mutedForeground,
    },
    // line the buttons' icons up with the lines' icons
    actions: {
        display: "flex",
        flexWrap: "wrap",
        marginInlineStart: `calc(-1 * ${space[2]})`,
    },
    // leave a dense sheet of properties room for its labels and inputs
    sheet: {
        width: `calc(8 * ${size[4]})`,
    },
});

/** Render an object as people read it: its lines, then what it can still take. */
export function ObjectSummary(properties: { readonly children: JSX.Element }): JSX.Element {
    return (
        <div data-slot="object-summary" {...style.attrs(text.chrome, styles.summary)}>
            {properties.children}
        </div>
    );
}

/** Render a line of a summary: its icon, then what it says. */
export function ObjectSummaryLine(properties: {
    /** The icon of what the line says. */
    readonly icon: IconName;
    /** The line. */
    readonly children: JSX.Element;
}): JSX.Element {
    return (
        <div data-slot="object-summary-line" {...style.attrs(styles.line)}>
            <span {...style.attrs(styles.icon)}>
                <Icon icon={properties.icon} />
            </span>
            <div {...style.attrs(styles.content)}>{properties.children}</div>
        </div>
    );
}

/** Render the buttons that add what a summary lacks. */
export function ObjectSummaryActions(properties: { readonly children: JSX.Element }): JSX.Element {
    return (
        <div data-slot="object-summary-actions" {...style.attrs(styles.actions)}>
            {properties.children}
        </div>
    );
}

/** Render fields of an object as text, which opens their inputs. */
export function ObjectSummaryFields(properties: {
    /** The type of the object. */
    readonly object: ObjectType;
    /** The object. */
    readonly row: ObjectRow;
    /** The names of the fields it sets, in order. */
    readonly names: readonly string[];
    /** How strongly it reads, as a plain value by default. */
    readonly emphasis?: "strong" | "quiet";
    /** What the fields say. */
    readonly children: JSX.Element;
}): JSX.Element {
    return (
        <Popover>
            <PopoverTrigger
                render={(attributes) => (
                    <Button
                        {...attributes}
                        variant="ghost"
                        size="sm"
                        xstyle={styles[properties.emphasis ?? "value"]}
                    />
                )}
            >
                {properties.children}
            </PopoverTrigger>
            <PopoverContent align="start" xstyle={styles.sheet}>
                <FieldSizeContext value="sm">
                    <ObjectPropertiesValues>
                        <For each={properties.names}>
                            {(name) => (
                                <ObjectProperty
                                    object={properties.object}
                                    rows={[properties.row]}
                                    name={name}
                                />
                            )}
                        </For>
                    </ObjectPropertiesValues>
                </FieldSizeContext>
            </PopoverContent>
        </Popover>
    );
}
