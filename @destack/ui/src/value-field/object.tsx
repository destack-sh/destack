import type { ActionType, Choice } from "@destack/object";
import { ObjectReference } from "@destack/sync";
import { createMemo, createSignal, type JSX, Show, useLocale, useObject } from "@destack/view";
import { Button } from "../button/index.ts";
import { Command } from "../command/index.ts";
import { FoundInput } from "./found.tsx";
import { useFieldSize } from "../field/index.ts";
import { ObjectChip, ObjectChipIcon, ObjectChipTitle } from "../object-chip/index.ts";
import {
    ObjectPicker,
    ObjectPickerInput,
    ObjectPickerItem,
    ObjectPickerItems,
    ObjectPickerList,
} from "../object-picker/index.ts";
import { Popover, PopoverContent, PopoverTrigger } from "../popover/index.ts";
import type { ValueInputProperties } from "./value-field.tsx";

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

/** Render the input of an object as its chip, which opens a picker of its type's objects. */
function ObjectChipInput(
    properties: ValueInputProperties<Extract<ActionType, { readonly kind: "object" }>> & {
        /** The chosen object. */
        readonly reference: ObjectReference;
    },
): JSX.Element {
    // pick another object, closing the picker
    const fieldSize = useFieldSize();
    const [isOpen, setOpen] = createSignal(false, { ownedWrite: true });
    const pick = (choice: Choice): void => {
        properties.onValueChange(choice.value);
        setOpen(false);
    };

    return (
        <Popover open={isOpen()} onOpenChange={setOpen}>
            {/* The chosen object by its icon and title */}
            <PopoverTrigger
                render={(attributes) => (
                    <Button
                        {...attributes}
                        variant="outline"
                        size={fieldSize}
                        aria-label={properties["aria-label"]}
                        disabled={properties.disabled}
                    />
                )}
            >
                <ObjectChip reference={properties.reference}>
                    <ObjectChipIcon />
                    <ObjectChipTitle />
                </ObjectChip>
            </PopoverTrigger>

            {/* The objects of its type, read once the picker opens */}
            <PopoverContent align="start">
                <Show when={isOpen()}>
                    <ObjectTypePicker reference={properties.reference} onPick={pick} />
                </Show>
            </PopoverContent>
        </Popover>
    );
}

/** Render a picker of the objects of a chosen object's type. */
function ObjectTypePicker(properties: {
    /** The chosen object, whose type the picker lists. */
    readonly reference: ObjectReference;
    /** Take the object a person picks. */
    readonly onPick: (choice: Choice) => void;
}): JSX.Element {
    // read the chosen object's type
    const locale = useLocale();
    const object = useObject(() => properties.reference);

    return (
        <Show when={object()?.type}>
            {(type) => (
                <Command
                    aria-label={locale().capitalize(
                        locale().render(type().declared.title, { count: 1 }),
                    )}
                >
                    <ObjectPicker types={[type()]}>
                        <ObjectPickerInput />
                        <ObjectPickerList>
                            <ObjectPickerItems>
                                {(choice) => (
                                    <ObjectPickerItem
                                        choice={choice}
                                        onSelect={properties.onPick}
                                    />
                                )}
                            </ObjectPickerItems>
                        </ObjectPickerList>
                    </ObjectPicker>
                </Command>
            )}
        </Show>
    );
}
