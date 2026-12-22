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
};

/** Render a field's value as a quiet button that sets the field of the object it stands on. */
export function FieldButton(properties: FieldButtonProperties): JSX.Element {
    // name the button by what it does, left out of the tab order of its row
    const actions = useActions();
    const locale = useLocale();
    const setter = () => properties.object.setter(properties.name);

    return (
        <Button
            variant="ghost"
            size="sm"
            tabindex={-1}
            title={actions.title(setter(), locale())}
            {...omit(properties, "object", "name", "xstyle")}
            data-slot="field-button"
            xstyle={[styles.button, properties.xstyle]}
            onClick={(event) => actions.start(setter(), event.currentTarget)}
        />
    );
}
