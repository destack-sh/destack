import { Icon } from "@destack/ui/icon";
import { t } from "@destack/locale";
import * as style from "@destack/style";
import { space } from "@destack/theme/tokens.stylex";
import { type JSX, Show, useLocale } from "@destack/view";
import { Button } from "../button/index.ts";
import { DatePickerCalendar } from "../date-picker/index.ts";
import { bareDateSegmentStyle, dateSegmentBoxStyle } from "../date-segment/index.ts";
import { DateTimeField } from "../date-time-field/index.ts";
import { useFieldSize } from "../field/index.ts";
import { FieldContext, useFieldState } from "../field/state.ts";
import { Popover, PopoverContent, PopoverTrigger, usePopover } from "../popover/index.ts";

/** The styles of a date time picker's group, button and calendar. */
const styles = style.create({
    group: {
        gap: space[1],
        paddingInlineEnd: space[1],
    },
    button: {
        marginInlineStart: "auto",
    },
    content: {
        width: "auto",
        padding: 0,
    },
});

/** The properties of a date time picker. */
export interface DateTimePickerProperties {
    /** The name of the picker, such as the field it fills. */
    readonly "aria-label"?: string | undefined;
    /** The chosen instant in epoch milliseconds, none before one is chosen. */
    readonly value: number | undefined;
    /** Whether it needs an instant, as its field does when absent. */
    readonly required?: boolean | undefined;
    /** Whether it takes no input, as its field does when absent. */
    readonly disabled?: boolean | undefined;
    /** Handle a typed, picked or cleared instant. */
    readonly onValueChange: (value: number | undefined) => void;
}

/** Render a date time picker: a field typing an instant beside a button opening a calendar. */
export function DateTimePicker(properties: DateTimePickerProperties): JSX.Element {
    return (
        <Popover>
            <DateTimePickerPanel {...properties} />
        </Popover>
    );
}

/** Render a date time picker's field, button and calendar inside its popover. */
function DateTimePickerPanel(properties: DateTimePickerProperties): JSX.Element {
    // label the group by its field's label, else by the picker's name
    const locale = useLocale();
    const popover = usePopover();
    const field = useFieldState();
    const fieldSize = useFieldSize();
    const isDisabled = (): boolean => properties.disabled === true || field?.isDisabled() === true;
    field?.group();

    // take a picked instant and close the calendar
    const pick = (value: number | undefined) => {
        properties.onValueChange(value);
        popover.close();
    };

    return (
        <>
            {/* Typed instant and calendar button */}
            <div
                role="group"
                data-slot="date-time-picker"
                aria-label={properties["aria-label"]}
                {...field?.groupAttributes()}
                {...style.attrs(
                    dateSegmentBoxStyle({
                        invalid: field?.isInvalid() === true,
                        disabled: isDisabled(),
                        size: fieldSize,
                    }),
                    styles.group,
                )}
            >
                <FieldContext value={null}>
                    <DateTimeField
                        value={properties.value}
                        required={properties.required}
                        disabled={isDisabled()}
                        onValueChange={(typed) => properties.onValueChange(typed)}
                        xstyle={bareDateSegmentStyle()}
                    />
                </FieldContext>
                <PopoverTrigger
                    render={(attributes) => (
                        <Button
                            isIconOnly
                            {...attributes}
                            variant="ghost"
                            size="sm"
                            disabled={isDisabled()}
                            xstyle={styles.button}
                        />
                    )}
                    aria-label={locale().render(t`Pick a date`)}
                    data-slot="date-time-picker-trigger"
                >
                    <Icon icon="calendar" />
                </PopoverTrigger>
            </div>

            {/* Presets and calendar */}
            <PopoverContent align="start" xstyle={styles.content}>
                <Show when={popover.isOpen()}>
                    <DatePickerCalendar
                        granularity="minute"
                        value={properties.value}
                        required={properties.required}
                        onPick={pick}
                    />
                </Show>
            </PopoverContent>
        </>
    );
}
