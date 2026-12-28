import { type Localization, type NumberFormat, t } from "@destack/locale";
import {
    type Accessor,
    createContext,
    createControllableSignal,
    createSignal,
    type Setter,
    untrack,
    useContext,
} from "@destack/view";
import { Quantity } from "@destack/style";
import type { FieldState } from "../field/state.ts";

/** The most digits after a decimal separator that Intl writes. */
const MOST_DIGITS = 20;

/** The user agents of iPhones and iPads. */
const APPLE_TOUCH = /iPad|iPhone|iPod/u;

/** How far a number steps: a step, a fine one or a coarse one. */
export type NumberFieldStep = "step" | "small" | "large";

/** The number of a field, its limits and how it steps. */
export type NumberFieldOptions = {
    /** The number, which makes the field controlled, undefined while none is entered. */
    readonly value?: number | undefined;
    /** The number the field starts from when uncontrolled. */
    readonly defaultValue?: number | undefined;
    /** The lowest number. */
    readonly min?: number | undefined;
    /** The highest number. */
    readonly max?: number | undefined;
    /** How far the arrow keys and the buttons step, 1 by default, or one percent. */
    readonly step?: number | undefined;
    /** How far they step with Alt, a tenth of a step by default. */
    readonly smallStep?: number | undefined;
    /** How far they step with Shift, ten steps by default. */
    readonly largeStep?: number | undefined;
    /** Whether a step lands on a multiple of the step, counted from the lowest number. */
    readonly snapOnStep?: boolean;
    /** Whether a person may type a number outside the limits. */
    readonly allowOutOfRange?: boolean;
    /** Whether the wheel steps while the field has the focus. */
    readonly allowWheelScrub?: boolean;
    /** Preview the dragged number, undefined at the end of the drag. */
    readonly onHighlightChange?: ((value: number | undefined) => void) | undefined;
    /** How the number is written. */
    readonly format?: NumberFormat | undefined;
    /** The units the number may be in, the first one written bare, such as `["px", "rem", "%"]`. */
    readonly units?: readonly string[] | undefined;
    /** The number's unit, the first of the units by default. */
    readonly unit?: string | undefined;
    /** Handle a person typing the number in another of the units, such as `50%`. */
    readonly onUnitChange?: (unit: string) => void;
    /** Whether the field takes no input. */
    readonly disabled?: boolean | undefined;
    /** Whether the number is shown alone. */
    readonly readOnly?: boolean | undefined;
    /** The form field name the number submits under. */
    readonly name?: string | undefined;
    /** The id of the form the field belongs to, its ancestor form by default. */
    readonly form?: string | undefined;
    /** What the input shows while no number is entered. */
    readonly placeholder?: string | undefined;
    /** The input's id. */
    readonly id?: string | undefined;
    /** The input's label. */
    readonly "aria-label"?: string | undefined;
    /** The ids of what labels the input. */
    readonly "aria-labelledby"?: string | undefined;
    /** The ids of what describes the input. */
    readonly "aria-describedby"?: string | undefined;
    /** Whether the number is refused. */
    readonly "aria-invalid"?: "true" | "false" | undefined;
} & (
    | {
          /** Whether the field needs a number, keeping the last one where a person types none. */
          readonly required: true;
          /** Handle the number changing, as a person types it too. */
          readonly onValueChange?: (value: number) => unknown;
          /** Handle the number a person settles on, as the field loses the focus. */
          readonly onValueCommitted?: (value: number) => unknown;
      }
    | {
          /** Whether the field needs a number. */
          readonly required?: false | undefined;
          /** Handle the number changing, none while a person types none. */
          readonly onValueChange?: (value: number | undefined) => unknown;
          /** Handle the number a person settles on, as the field loses the focus. */
          readonly onValueCommitted?: (value: number | undefined) => unknown;
      }
);

/** The number of a field and the text a person types, which its parts share. */
export class NumberFieldState {
    /** The options. */
    readonly options: NumberFieldOptions;
    /** The field around it, null outside one. */
    readonly field: FieldState | null;
    /** The number, undefined while none is entered. */
    readonly value: Accessor<number | undefined>;
    /** The dragged number, undefined outside a drag. */
    readonly #dragged: Accessor<number | undefined>;
    /** Replace the dragged number. */
    readonly #setDragged: Setter<number | undefined>;
    /** Replace the number and tell the change handler. */
    readonly #setValue: (value: number | undefined) => void;
    /** The number's unit, the controlled one or the field's own, none for a field without units. */
    readonly unit: Accessor<string | undefined>;
    /** Replace the unit and tell the unit handler. */
    readonly #setUnit: (unit: string | undefined) => void;
    /** Whether the current step is a drag. */
    #isDragging = false;
    /** The text a person types, undefined while the number is written. */
    readonly #text: Accessor<string | undefined>;
    /** Replace the text a person types. */
    readonly #setText: Setter<string | undefined>;
    /** Whether the text a person settled on is no number. */
    readonly #isUnreadable: Accessor<boolean>;
    /** Set whether it is. */
    readonly #setUnreadable: Setter<boolean>;
    /** The language the number is written in. */
    readonly #locale: Accessor<Localization>;

    /** Create the state of a number field. */
    constructor(
        options: NumberFieldOptions,
        field: FieldState | null,
        locale: Accessor<Localization>,
    ) {
        // follow the controlled number or the field's own
        this.options = options;
        this.field = field;
        this.#locale = locale;
        const [value, setValue] = createControllableSignal<number | undefined>({
            isControlled: () => "value" in options,
            value: () => options.value,
            defaultValue: untrack(() => options.defaultValue),
            onChange: (next) => notify(options, "onValueChange", next),
        });
        this.#setValue = setValue;

        // show the dragged number over the value
        const [dragged, setDragged] = createSignal<number | undefined>(undefined, {
            ownedWrite: true,
        });
        this.#dragged = dragged;
        this.#setDragged = setDragged;
        this.value = () => dragged() ?? value();

        // follow the controlled unit or the field's own, the first of the units at first
        const [unit, setUnit] = createControllableSignal<string | undefined>({
            isControlled: () => "unit" in options,
            value: () => options.unit,
            defaultValue: untrack(() => options.units?.[0]),
            onChange: (next) => next !== undefined && options.onUnitChange?.(next),
        });
        this.unit = unit;
        this.#setUnit = setUnit;
        const [text, setText] = createSignal<string | undefined>(undefined, { ownedWrite: true });
        this.#text = text;
        const [isUnreadable, setUnreadable] = createSignal(false, { ownedWrite: true });
        this.#isUnreadable = isUnreadable;
        this.#setUnreadable = setUnreadable;
        this.#setText = setText;
    }

    /** Read the text of the field: what a person types, else the number as it is written. */
    shown(): string {
        return this.#text() ?? this.written();
    }

    /** Write the number, empty while none is entered. */
    written(): string {
        const value = this.value();

        return value === undefined ? "" : this.#write(value);
    }

    /** Write a number in the field's format, or with its unit after it where it has units. */
    #write(value: number): string {
        // write a number in a unit as design tools do, the first unit left out
        const { units } = this.options;
        if (units !== undefined) {
            const unit = this.unit();
            const written = String(Number(value.toFixed(this.digits())));

            return unit === units[0] ? written : `${written}${unit ?? ""}`;
        }

        return this.#locale().number(value, {
            ...this.options.format,
            maximumFractionDigits: this.digits(),
        });
    }

    /** Count the digits after the decimal separator the number is written and kept with. */
    digits(): number {
        // keep those the format asks for, else those of its style and of each step
        const { format = {}, step, smallStep } = this.options;
        const isShare = format.style === "percent";
        const { maximumFractionDigits = 0 } = new Intl.NumberFormat("en", format).resolvedOptions();
        const steps = [step ?? 1, smallStep ?? 1].map((each) =>
            decimalsOf(isShare ? precise(each * 100, [each]) : each),
        );
        const isFree = ["decimal", "unit"].includes(format.style ?? "decimal");

        return (
            format.maximumFractionDigits ??
            (isFree ? MOST_DIGITS : Math.max(maximumFractionDigits, ...steps))
        );
    }

    /** Report whether a person may change the number. */
    isEditable(): boolean {
        return !this.isDisabled() && this.options.readOnly !== true;
    }

    /** Report whether the field takes no input. */
    isDisabled(): boolean {
        return this.options.disabled === true || this.field?.isDisabled() === true;
    }

    /** Report whether the number may step up or down. */
    canStep(direction: 1 | -1): boolean {
        // compare it with the limit that way
        const value = this.value();
        const { min, max } = this.options;
        const limit = direction === 1 ? max : min;

        return (
            this.isEditable() &&
            (value === undefined || limit === undefined || (limit - value) * direction > 0)
        );
    }

    /** Take the text a person types, with its number where it is one. */
    type(text: string): void {
        // leave text that is no number yet, such as a lone minus, to what comes after
        this.#setText(text);
        this.#setUnreadable(false);
        const isEmpty = text.trim() === "";
        const value = this.read(text);
        if (isEmpty || value !== undefined) {
            this.#switchUnit(text);
            this.#change(value);
        }
    }

    /** Report a unit typed other than the number's, before the number, so both change at once. */
    #switchUnit(text: string): void {
        const unit = this.#quantity(text)?.unit;
        if (unit !== undefined && unit !== this.unit()) {
            this.#setUnit(unit);
        }
    }

    /** Read a number from text in the field's format, undefined for text that is none. */
    read(text: string): number | undefined {
        return this.options.units === undefined
            ? this.#locale().parseNumber(text, this.options.format)
            : this.#quantity(text)?.value;
    }

    /** Read an expression in one of the units, such as `(8 + 4) * 2px`, none for others. */
    #quantity(text: string): Quantity | undefined {
        const quantity = Quantity.parse(text);
        const units = this.options.units ?? [];

        return quantity === undefined ||
            (quantity.unit !== undefined && !units.includes(quantity.unit))
            ? undefined
            : quantity;
    }

    /** Settle on the number typed, within the limits, and write it again. */
    commit(): void {
        // leave a field nobody typed in
        const text = this.#text();
        if (text === undefined) {
            return;
        }

        // leave text that is no number, which the field refuses, to the person
        const typed = this.read(text);
        this.#setUnreadable(typed === undefined && text.trim() !== "");
        if (typed === undefined && text.trim() !== "") {
            this.#change(undefined);
            notify(this.options, "onValueCommitted", undefined);
        }
        // settle on the number, in another unit where one is typed
        else {
            this.#switchUnit(text);
            const isFree = typed === undefined || this.options.allowOutOfRange === true;
            this.settle(isFree ? typed : this.#clamp(typed));
        }
    }

    /** Read why the number is refused, empty while it is not. */
    refusal(): string {
        // ask for a number in place of other text, once a person is done typing
        if (this.#isUnreadable()) {
            return this.#locale().render(t`Enter a number`);
        }

        // compare it with the limits
        const value = this.#text() === undefined ? this.value() : undefined;
        const { min, max } = this.options;
        if (value !== undefined && min !== undefined && value < min) {
            return this.#locale().render(t`Choose ${this.#write(min)} or more.`);
        } else if (value !== undefined && max !== undefined && value > max) {
            return this.#locale().render(t`Choose ${this.#write(max)} or less.`);
        }

        return "";
    }

    /** Return to the number the field started from, as a form reset does. */
    reset(): void {
        this.#setUnreadable(false);
        this.#setText(undefined);
        this.#change(this.options.defaultValue);
    }

    /** Read the keyboard a phone shows, an iPhone's numeric ones having no minus. */
    keyboard(): "text" | "decimal" | "numeric" {
        // write a minus where the number may be below zero
        const isNegative = (this.options.min ?? -1) < 0;
        const isPhone = typeof navigator !== "undefined" && APPLE_TOUCH.test(navigator.userAgent);

        return isNegative && isPhone ? "text" : this.digits() > 0 ? "decimal" : "numeric";
    }

    /** Step the number up or down. */
    step(direction: 1 | -1, size: NumberFieldStep = "step", times = 1): void {
        // start from nothing at the nearest limit
        if (!this.canStep(direction)) {
            return;
        }
        const current = this.#typed();
        const { min, max, snapOnStep } = this.options;
        const by = this.#stepOf(size) * times;
        const next =
            current === undefined
                ? (min ?? (max !== undefined && max < 0 ? max : 0))
                : snapOnStep === true
                  ? this.#snap(current, by, direction)
                  : current + by * direction;

        // take it within the limits, which settles as the keys, the button or the pointer let go
        this.#take(this.#clamp(precise(next, [current ?? 0, by, min ?? 0])));
    }

    /** Drag the number by some steps. */
    drag(direction: 1 | -1, size: NumberFieldStep, times: number): void {
        // step from the shown number
        this.#isDragging = true;
        this.step(direction, size, times);
        this.#isDragging = false;
    }

    /** Set the dragged number. */
    drop(): void {
        // set a previewed number
        const dragged = this.#dragged();
        const { onHighlightChange } = this.options;
        if (dragged !== undefined && onHighlightChange !== undefined) {
            this.#setValue(dragged);
            onHighlightChange(undefined);
        }
        this.#setDragged(undefined);
        this.finish();
    }

    /** Tell that a person settled on the number. */
    finish(): void {
        notify(this.options, "onValueCommitted", this.value());
    }

    /** Move the number to its lowest or its highest, where it has one. */
    toLimit(limit: "min" | "max"): void {
        // leave a field without it
        const value = this.options[limit];
        if (value !== undefined && this.isEditable()) {
            this.settle(value);
        }
    }

    /** Set the number and tell that a person settled on it. */
    settle(value: number | undefined): void {
        // settle a field that needs a number back on the last one where none is given
        const isKept = value === undefined && this.options.required === true;
        const kept = this.#take(isKept ? this.value() : value);
        notify(this.options, "onValueCommitted", kept);
    }

    /** Set the number, with the digits it is written with. */
    #take(value: number | undefined): number | undefined {
        // leave other text behind
        this.#setUnreadable(false);

        // keep the digits it is written with
        const isShare = this.options.format?.style === "percent";
        const digits = Math.min(this.digits() + (isShare ? 2 : 0), MOST_DIGITS);
        const kept = value === undefined ? undefined : Number(value.toFixed(digits));
        this.#setText(undefined);
        this.#change(kept);

        return kept;
    }

    /** Read the number typed, else the number. */
    #typed(): number | undefined {
        const text = this.#text();

        return text === undefined ? this.value() : (this.read(text) ?? this.value());
    }

    /** Read how far a step goes. */
    #stepOf(size: NumberFieldStep): number {
        // step a share by one percent
        const whole = this.options.format?.style === "percent" ? 0.01 : 1;
        const { step = whole, smallStep = step / 10, largeStep = step * 10 } = this.options;

        return size === "small" ? smallStep : size === "large" ? largeStep : step;
    }

    /** Find the next multiple of a step, counted from the lowest number. */
    #snap(value: number, by: number, direction: 1 | -1): number {
        // count the steps from the lowest number
        const base = this.options.min ?? 0;
        const steps = precise((value - base) / by, [value, by, base]);
        const next = direction === 1 ? Math.floor(steps) + 1 : Math.ceil(steps) - 1;

        return base + next * by;
    }

    /** Keep a number within the limits. */
    #clamp(value: number): number {
        const { min = Number.NEGATIVE_INFINITY, max = Number.POSITIVE_INFINITY } = this.options;

        return Math.min(Math.max(value, min), max);
    }

    /** Set the number where it changes. */
    #change(value: number | undefined): void {
        // keep the last number of a field that needs one
        const isKept = value === undefined && this.options.required === true;
        if (value === this.value() || isKept) {
            return;
        }

        // show a dragged number
        if (this.#isDragging) {
            this.#setDragged(value);
        }
        if (this.#isDragging && this.options.onHighlightChange !== undefined) {
            this.options.onHighlightChange(value);
        }
        // set the number
        else {
            this.#setValue(value);
        }
    }
}

/** Call a handler with the number and return its write. */
function notify(
    options: NumberFieldOptions,
    handler: "onValueChange" | "onValueCommitted",
    value: number | undefined,
): unknown {
    // skip an empty value of a required field
    if (options.required !== true) {
        return options[handler]?.(value);
    } else {
        return value === undefined ? undefined : options[handler]?.(value);
    }
}

/** Round a number to the digits of those it comes from, without the noise of binary fractions. */
function precise(value: number, sources: readonly number[]): number {
    const digits = Math.max(...sources.map(decimalsOf));

    return Number(value.toFixed(Math.min(digits + 1, MOST_DIGITS)));
}

/** Count the digits after a number's decimal point. */
function decimalsOf(value: number): number {
    const [digits = "", exponent = "0"] = String(value).split("e");
    const decimals = digits.split(".")[1]?.length ?? 0;

    return Math.max(decimals - Number(exponent), 0);
}

/** The nearest number field, null outside one. */
export const NumberFieldContext = createContext<NumberFieldState | null>(null);

/** Read the nearest number field, refusing a part outside one. */
export function useNumberField(): NumberFieldState {
    const state = useContext(NumberFieldContext);
    if (state === null) {
        throw new TypeError("a part of a number field needs a number field around it");
    }

    return state;
}
