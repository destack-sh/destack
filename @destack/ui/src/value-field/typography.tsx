import { t } from "@destack/locale";
import { present } from "@destack/schema";
import {
    type Bindable,
    Dimension,
    Reference,
    type Typeface,
    type Typography,
} from "@destack/style";
import { type JSX, Show, useLocale } from "@destack/view";
import { FieldGroup } from "../field/field.tsx";
import { Icon } from "../icon/index.ts";
import { InputGroup } from "../input-group/index.ts";
import { TokenBinding } from "./bindable.tsx";
import { ValueNone, ValueSet, ValueSetActions } from "./group.tsx";
import { TypefaceCatalog, TypefaceContext } from "./typeface.ts";
import { DimensionInput, NumberInput } from "./dimension.tsx";
import { FontFamilyInput, FontWeightInput } from "./font.tsx";
import type { InputProperties } from "./input.tsx";
import { NumberFieldInput, NumberFieldPrefix } from "../number-field/index.ts";

/** The typography a person adds, the browser's body text. */
const NEW_TYPOGRAPHY: Typography = {
    fontFamily: ["sans-serif"],
    fontSize: { value: 1, unit: "rem" },
    fontWeight: 400,
    letterSpacing: Dimension.zero,
    lineHeight: 1.5,
};

/** Render the input of typography: its fonts, size, weight, letter spacing and line height. */
export function TypographyInput(properties: InputProperties<Bindable<Typography>>): JSX.Element {
    // read the typography itself, none while a token stands in its place
    const locale = useLocale();
    const typography = (): Typography | undefined =>
        Reference.is(properties.value) ? undefined : properties.value;
    const change = (next: Partial<Typography>): void =>
        properties.onValueChange({ ...present(typography(), "the value changed"), ...next });

    // find the typeface of the first font set, whose faces the weight lists
    const catalog = new TypefaceCatalog(document);
    const typeface = (): Typeface | undefined => {
        const families = typography()?.fontFamily;

        return families === undefined || Reference.is(families)
            ? undefined
            : catalog.find(families[0] ?? "");
    };

    return (
        <TokenBinding
            type="typography"
            label={properties["aria-label"] ?? properties.label}
            disabled={properties.disabled}
            value={properties.value}
            onValueChange={properties.onValueChange}
            detach={(reader, reference) => reader.typography(reference)}
            bound={(token, unbind) => (
                <ValueSet label={properties.label} aria-label={properties["aria-label"]}>
                    <ValueSetActions>{unbind}</ValueSetActions>
                    <InputGroup>{token}</InputGroup>
                </ValueSet>
            )}
        >
            {(current, bind) => (
                <Show
                    when={current()}
                    fallback={
                        <ValueNone
                            label={properties.label}
                            aria-label={properties["aria-label"]}
                            disabled={properties.disabled}
                            onAdd={() => properties.onValueChange(NEW_TYPOGRAPHY)}
                        >
                            {bind}
                        </ValueNone>
                    }
                >
                    {(shown) => (
                        <TypefaceContext value={typeface}>
                            <ValueSet
                                label={properties.label}
                                aria-label={properties["aria-label"]}
                            >
                                <ValueSetActions>{bind}</ValueSetActions>
                                {/* Fonts */}
                                <FieldGroup columns={1}>
                                    <FontFamilyInput
                                        mixed={properties.mixed}
                                        aria-label={locale().render(
                                            t.context("label")`Font family`,
                                        )}
                                        value={shown().fontFamily}
                                        disabled={properties.disabled}
                                        onValueChange={(fontFamily) => change({ fontFamily })}
                                    />
                                </FieldGroup>

                                {/* Weight and size */}
                                <FieldGroup columns={2}>
                                    <FontWeightInput
                                        mixed={properties.mixed}
                                        aria-label={locale().render(t.context("label")`Weight`)}
                                        value={shown().fontWeight}
                                        disabled={properties.disabled}
                                        onValueChange={(fontWeight) => change({ fontWeight })}
                                    />
                                    <DimensionInput
                                        mixed={properties.mixed}
                                        aria-label={locale().render(t.context("label")`Size`)}
                                        units={["px", "rem", "em"]}
                                        disabled={properties.disabled}
                                        value={shown().fontSize}
                                        onValueChange={(fontSize) => change({ fontSize })}
                                    >
                                        <NumberFieldPrefix>
                                            <Icon icon="case-sensitive" />
                                        </NumberFieldPrefix>
                                        <NumberFieldInput />
                                    </DimensionInput>
                                </FieldGroup>

                                {/* Line height and letter spacing */}
                                <FieldGroup columns={2}>
                                    <NumberInput
                                        mixed={properties.mixed}
                                        aria-label={locale().render(
                                            t.context("label")`Line height`,
                                        )}
                                        min={0.5}
                                        max={4}
                                        step={0.05}
                                        disabled={properties.disabled}
                                        value={shown().lineHeight}
                                        onValueChange={(lineHeight) => change({ lineHeight })}
                                    >
                                        <NumberFieldPrefix>
                                            <Icon icon="move-vertical" />
                                        </NumberFieldPrefix>
                                        <NumberFieldInput />
                                    </NumberInput>
                                    <DimensionInput
                                        mixed={properties.mixed}
                                        aria-label={locale().render(
                                            t.context("label")`Letter spacing`,
                                        )}

                                        units={["px", "em"]}
                                        disabled={properties.disabled}
                                        value={shown().letterSpacing}
                                        onValueChange={(letterSpacing) => change({ letterSpacing })}
                                    >
                                        <NumberFieldPrefix>
                                            <Icon icon="move-horizontal" />
                                        </NumberFieldPrefix>
                                        <NumberFieldInput />
                                    </DimensionInput>
                                </FieldGroup>
                            </ValueSet>
                        </TypefaceContext>
                    )}
                </Show>
            )}
        </TokenBinding>
    );
}
