import type { IconName } from "@destack/icon";
import * as style from "@destack/style";
import { color, radius, size, space, text, weight } from "@destack/theme/tokens.stylex";
import { For, type JSX } from "@destack/view";
import { Field, FieldLabel } from "../field/index.ts";
import { Icon } from "../icon/index.ts";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "../select/index.ts";

/** The styles of a row of the options. */
const styles = style.create({
    row: {
        display: "flex",
        alignItems: "center",
        justifyContent: "space-between",
        gap: space[2],
        minHeight: size[2],
    },
    label: {
        display: "flex",
        alignItems: "center",
        gap: space[2],
        color: color.mutedForeground,
        fontSize: text.smFontSize,
        lineHeight: text.smLineHeight,
        fontWeight: weight.medium,
    },
    // end every choice on one line, each as wide as the others
    choice: {
        inlineSize: "50%",
        marginInlineStart: "auto",
        flexShrink: 0,
        height: size[1],
        borderRadius: radius[4],
        // see-through, so that the choices read on a popover and a panel
        backgroundColor: `color-mix(in oklab, ${color.foreground} 6%, transparent)`,
        borderColor: "transparent",
        fontSize: text.smFontSize,
    },
});

/** Render an option: an icon and a title, then the control that changes it. */
export function ObjectLayoutOptionsRow(properties: {
    /** The icon of what a person changes. */
    readonly icon: IconName;
    /** What a person changes. */
    readonly title: string;
    /** The control. */
    readonly children: JSX.Element;
}): JSX.Element {
    return (
        <Field orientation="horizontal" xstyle={styles.row}>
            <FieldLabel xstyle={styles.label}>
                <Icon icon={properties.icon} />
                {properties.title}
            </FieldLabel>
            {properties.children}
        </Field>
    );
}

/** Render an option with one of several values. */
export function ObjectLayoutOptionsSelect(properties: {
    /** The icon of what a person chooses. */
    readonly icon: IconName;
    /** What a person chooses. */
    readonly title: string;
    /** The chosen value, empty for none. */
    readonly value: string;
    /** The values to choose from. */
    readonly choices: readonly { readonly value: string; readonly title: string }[];
    /** Handle the person choosing a value. */
    readonly onValueChange: (value: string) => unknown;
    /** Another control beside the title, such as the direction of an order. */
    readonly children?: JSX.Element;
}): JSX.Element {
    return (
        <ObjectLayoutOptionsRow icon={properties.icon} title={properties.title}>
            {properties.children}
            <Select
                size="sm"
                xstyle={styles.choice}
                value={properties.value}
                onValueChange={(value) => void properties.onValueChange(value)}
            >
                <SelectTrigger>
                    <SelectValue />
                </SelectTrigger>
                <SelectContent>
                    <For each={properties.choices} keyed={({ value }) => value}>
                        {(choice) => (
                            <SelectItem value={choice().value}>{choice().title}</SelectItem>
                        )}
                    </For>
                </SelectContent>
            </Select>
        </ObjectLayoutOptionsRow>
    );
}
