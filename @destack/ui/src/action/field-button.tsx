import { Choice, type ObjectType } from "@destack/object";
import { present } from "@destack/schema";
import * as style from "@destack/style";
import { color, weight } from "@destack/theme/tokens.stylex";
import {
    createMemo,
    createSignal,
    type JSX,
    omit,
    Show,
    untrack,
    useAction,
    useActions,
    useLocale,
} from "@destack/view";
import { Button, type ButtonProperties } from "../button/index.ts";
import { Icon } from "../icon/index.ts";
import { ActionButton } from "./action-button.tsx";

/** The styles of a field's button. */
const styles = style.create({
    button: {
        flexShrink: 0,
        minWidth: 0,
        color: color.mutedForeground,
        fontWeight: weight.regular,
    },
    // line a reader's icon up with the button
    toggle: {
        display: "flex",
        flexShrink: 0,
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

/** Render a field's value as a quiet button that sets it, or toggles a boolean by its icons. */
export function FieldButton(properties: FieldButtonProperties): JSX.Element {
    // toggle a boolean whose two values have an icon each
    const input = untrack(() => properties.object.setterInput(properties.name));
    const isToggle =
        input?.type.kind === "choice" &&
        input.type.choices.every(
            ({ value, icon }) => typeof value === "boolean" && icon !== undefined,
        );

    return isToggle ? (
        <FieldToggle object={properties.object} name={properties.name} />
    ) : (
        <FieldValueButton {...properties} />
    );
}

/** Render the button that toggles a boolean field of the objects it stands on. */
function FieldToggle(properties: Pick<FieldButtonProperties, "object" | "name">): JSX.Element {
    // read the value where the button stands, on once every object has it on
    const locale = useLocale();
    const [element, setElement] = createSignal<HTMLElement | undefined>(undefined, {
        ownedWrite: true,
    });
    const setter = () => properties.object.setter(properties.name);
    const state = useAction(() => {
        const stood = element();

        return stood === undefined ? undefined : { action: setter(), element: stood };
    });
    const isOn = () => state.values().length > 0 && state.values().every((value) => value === true);
    const choice = createMemo(() => {
        const name = `'${properties.object.name}.${properties.name}'`;
        const choices = present(properties.object.fields[properties.name]?.choices, name);

        return present(
            choices.find((each) => each.value === isOn()),
            `the look of ${name}`,
        );
    });
    const icon = () => present(choice().icon, "the icon of a toggled value");
    const title = () => Choice.of(choice(), locale()).title;

    return (
        <span ref={setElement} data-slot="field-toggle" {...style.attrs(styles.toggle)}>
            <Show
                when={state.isPermitted() !== false}
                fallback={
                    <Show when={isOn()}>
                        <Icon icon={icon()} label={title()} />
                    </Show>
                }
            >
                <ActionButton
                    action={setter()}
                    given={{ [properties.name]: !isOn() }}
                    icon={icon()}
                    aria-label={title()}
                    isIconOnly
                    variant="ghost"
                    size="sm"
                />
            </Show>
        </span>
    );
}

/** Render a field's value as a quiet button that opens its choices. */
function FieldValueButton(properties: FieldButtonProperties): JSX.Element {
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
