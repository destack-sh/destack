import type { ObjectType } from "@destack/object";
import * as style from "@destack/style";
import { color, weight } from "@destack/theme/tokens.stylex";
import { type JSX, omit, useActions, useLocale } from "@destack/view";
import { Button, type ButtonProperties } from "../button/index.ts";

/** The styles of a field's button. */
const styles = style.create({
    button: {
        flexShrink: 0,
        minWidth: 0,
        color: color.mutedForeground,
        fontWeight: weight.regular,
    },
});

/** The properties of a button showing a field's value, the button's own included. */
export type FieldButtonProperties = Omit<ButtonProperties, "onClick"> & {
    /** The type of the object it stands on. */
    readonly object: ObjectType;
    /** The field's name. */
    readonly name: string;
    /** The value as words, for a button that shows it as an icon alone. */
    readonly value?: string;
};

/** Render a field's value as a quiet button that sets the field of the object it stands on. */
export function FieldButton(properties: FieldButtonProperties): JSX.Element {
    // name the button by what it does, left out of the tab order of its row
    const actions = useActions();
    const locale = useLocale();
    const label = () => {
        const title = actions.title(properties.object.setter(properties.name), locale());

        return properties.value === undefined ? title : `${title}: ${properties.value}`;
    };

    return (
        <Button
            variant="ghost"
            size="sm"
            tabindex={-1}
            aria-label={properties.isIconOnly === true ? label() : undefined}
            {...omit(properties, "object", "name", "value", "xstyle")}
            data-slot="field-button"
            xstyle={[styles.button, properties.xstyle]}
            onClick={(event) =>
                actions.start(properties.object.setter(properties.name), event.currentTarget)
            }
        />
    );
}
