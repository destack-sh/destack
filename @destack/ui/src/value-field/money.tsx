import { t } from "@destack/locale";
import { Currency, Money, present } from "@destack/schema";
import * as style from "@destack/style";
import { size } from "@destack/theme/tokens.stylex";
import { createMemo, type JSX, useLocale } from "@destack/view";
import { NumberField } from "../number-field/index.ts";
import {
    Combobox,
    ComboboxContent,
    ComboboxEmpty,
    ComboboxInput,
    ComboboxTrigger,
    ComboboxItem,
    ComboboxItems,
} from "../combobox/index.ts";
import { ValueSet, valueStyles } from "./group.tsx";
import type { InputProperties } from "./input.tsx";

/** The currencies of ISO 4217 the platform knows, as Intl lists them. */
const CURRENCIES: readonly string[] = Intl.supportedValuesOf("currency");

/** The money an input starts at, none in euros. */
const NO_MONEY: Money = { amount: 0, currency: "EUR" };

/** The styles of a money input. */
const styles = style.create({
    amount: {
        flex: 1,
        minWidth: `calc(2 * ${size[4]})`,
    },
    currency: {
        width: `calc(4 * ${size[4]})`,
    },
});

/** Render the input of money: its amount in the currency's major unit, and its currency. */
export function MoneyInput(properties: InputProperties<Money>): JSX.Element {
    // read the money, and the digits its currency writes past the major unit
    const locale = useLocale();
    const money = (): Money => properties.value ?? NO_MONEY;
    const scale = (): number => 10 ** Currency.digits(money().currency);
    const names = createMemo(() => new Intl.DisplayNames([locale().tag], { type: "currency" }));
    const titleOf = (code: string): string =>
        Currency.isCustom(code)
            ? code
            : `${locale().capitalize(present(names().of(code), "a currency's name"))} (${code})`;
    const currencies = (): readonly string[] =>
        CURRENCIES.includes(money().currency) ? CURRENCIES : [...CURRENCIES, money().currency];

    return (
        <ValueSet
            label={properties.label}
            aria-label={properties["aria-label"]}
            xstyle={valueStyles.row}
        >
            {/* Amount */}
            <NumberField
                aria-label={locale().render(t.context("label")`Amount`)}
                xstyle={styles.amount}
                required
                disabled={properties.disabled}
                format={
                    Currency.isCustom(money().currency)
                        ? {}
                        : { style: "currency", currency: money().currency }
                }
                value={money().amount / scale()}
                onValueChange={(amount) =>
                    properties.onValueChange({ ...money(), amount: Math.round(amount * scale()) })
                }
            />

            {/* Currency, found by its code or name */}
            <Combobox
                disallowEmptySelection
                value={money().currency}
                onValueChange={(key) =>
                    properties.onValueChange({ ...money(), currency: Currency.parse(key) })
                }
            >
                <ComboboxInput
                    aria-label={locale().render(t.context("label")`Currency`)}
                    disabled={properties.disabled}
                    xstyle={styles.currency}
                >
                    <ComboboxTrigger disabled={properties.disabled === true} />
                </ComboboxInput>
                <ComboboxContent>
                    <ComboboxEmpty status="complete">
                        {locale().render(t.context("title")`No results`)}
                    </ComboboxEmpty>
                    <ComboboxItems
                        items={currencies()}
                        itemValue={(code) => code}
                        itemText={titleOf}
                    >
                        {(code) => (
                            <ComboboxItem value={code} textValue={titleOf(code)}>
                                {titleOf(code)}
                            </ComboboxItem>
                        )}
                    </ComboboxItems>
                </ComboboxContent>
            </Combobox>
        </ValueSet>
    );
}
