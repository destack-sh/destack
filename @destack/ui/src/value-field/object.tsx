import { t } from "@destack/locale";
import type { ActionType } from "@destack/object";
import * as style from "@destack/style";
import { weight } from "@destack/theme/tokens.stylex";
import { ObjectReference } from "@destack/sync";
import { createMemo, type JSX, Show, useActions, useLocale } from "@destack/view";
import { Button } from "../button/index.ts";
import { Autocomplete } from "../autocomplete/index.ts";
import { FoundInput } from "./found.tsx";
import { useFieldSize } from "../field/index.ts";
import { ObjectChip, ObjectChipIcon, ObjectChipTitle } from "../object-chip/index.ts";
import { DropdownMenu, DropdownMenuContent, DropdownMenuTrigger } from "../dropdown-menu/index.ts";
import { MenuPick, useMenuInput } from "../menu/index.ts";
import type { ValueInputProperties } from "./value-field.tsx";

/** The styles of an object's input. */
const styles = style.create({
    // set the chosen object at the start, as a select sets its value
    chosen: {
        justifyContent: "flex-start",
        fontWeight: weight.regular,
    },
});

/** Render the input of an object: its chip opening a picker, else a search. */
export function ObjectValueInput(
    properties: ValueInputProperties<Extract<ActionType, { readonly kind: "object" }>>,
): JSX.Element {
    // read the choice anew only when the value points elsewhere
    const choice = createMemo(() => ObjectReference.safeParse(properties.value).data, {
        equals: (one, other) => ObjectReference.isSame(one, other),
    });

    return (
        <Show when={choice()} fallback={<FoundInput {...properties} />}>
            {(reference) => <ObjectChipInput {...properties} reference={reference()} />}
        </Show>
    );
}

/** Render the input of an object as its chip, which opens a menu of the objects it takes. */
function ObjectChipInput(
    properties: ValueInputProperties<Extract<ActionType, { readonly kind: "object" }>> & {
        /** The chosen object. */
        readonly reference: ObjectReference;
    },
): JSX.Element {
    const fieldSize = useFieldSize();

    return (
        <Autocomplete filter={null}>
            <DropdownMenu>
                {/* The chosen object by its icon and title */}
                <DropdownMenuTrigger
                    render={(attributes) => (
                        <Button
                            {...attributes}
                            variant="outline"
                            size={fieldSize}
                            xstyle={styles.chosen}
                            aria-label={properties["aria-label"]}
                            disabled={properties.disabled}
                        />
                    )}
                >
                    <ObjectChip reference={properties.reference}>
                        <ObjectChipIcon />
                        <ObjectChipTitle />
                    </ObjectChip>
                </DropdownMenuTrigger>

                {/* The objects it takes, searched once the menu opens */}
                <DropdownMenuContent align="start">
                    <ObjectChipPick {...properties} />
                </DropdownMenuContent>
            </DropdownMenu>
        </Autocomplete>
    );
}

/** Render the search and the objects an object input takes, in the menu around. */
function ObjectChipPick(
    properties: ValueInputProperties<Extract<ActionType, { readonly kind: "object" }>>,
): JSX.Element {
    // search the objects it takes by the menu's text
    const actions = useActions();
    const locale = useLocale();
    const found = useMenuInput(
        (text) => actions.search(properties.type, text, undefined, locale()),
        () => (properties.value === undefined ? [] : [properties.value]),
    );

    return (
        <MenuPick
            title={properties["aria-label"] ?? locale().render(t.context("label")`Search`)}
            input={found}
            isRepeated={false}
            run={properties.onValueChange}
            preview={() => undefined}
        />
    );
}
