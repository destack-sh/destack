import { t } from "@destack/locale";
import { canonicalize, type RecurrenceRule, Repeat } from "@destack/schema";
import * as style from "@destack/style";
import { text } from "@destack/theme/text";
import { space } from "@destack/theme/tokens.stylex";
import { createSignal, For, type JSX, Show, useLocale } from "@destack/view";
import { useFieldSize } from "../field/index.ts";
import { Select, SelectItem } from "../select/index.ts";
import { RecurrenceInput } from "./recurrence.tsx";
import type { ValueInputProperties } from "./value-field.tsx";

/** The key of a repeat set by hand. */
const CUSTOM = "custom";

/** The repeats people pick most, as calendars offer them. */
const PRESETS = [
    { key: "daily", title: t.context("option")`Every day`, rule: { frequency: "daily" } },
    {
        key: "weekdays",
        title: t.context("option")`Every weekday`,
        rule: {
            frequency: "weekly",
            byDay: [{ day: 1 }, { day: 2 }, { day: 3 }, { day: 4 }, { day: 5 }],
        },
    },
    { key: "weekly", title: t.context("option")`Every week`, rule: { frequency: "weekly" } },
    { key: "monthly", title: t.context("option")`Every month`, rule: { frequency: "monthly" } },
    { key: "yearly", title: t.context("option")`Every year`, rule: { frequency: "yearly" } },
] as const satisfies readonly {
    readonly key: string;
    readonly title: ReturnType<ReturnType<typeof t.context>>;
    readonly rule: RecurrenceRule;
}[];

/** The styles of a repeat's input. */
const styles = style.create({
    repeat: {
        display: "flex",
        flexDirection: "column",
        gap: space[2],
        minWidth: 0,
    },
    choice: {
        width: "100%",
    },
});

/** Render the input of when something repeats: a common repeat, or a rule set by hand. */
export function RepeatInput(properties: ValueInputProperties): JSX.Element {
    // read the repeat and its first rule, which the input sets
    const locale = useLocale();
    const fieldSize = useFieldSize();
    const repeat = (): Repeat | undefined => Repeat.safeParse(properties.value).data;
    const rule = (): RecurrenceRule | undefined => repeat()?.rules[0];

    // write a rule in place of the first one, keeping the dates added and skipped
    const change = (next: RecurrenceRule): void => {
        const { rules, firstDay, added, skipped } = repeat() ?? {
            rules: [],
            firstDay: locale().week.firstDay,
            added: [],
            skipped: [],
        };
        properties.onValueChange({ rules: [next, ...rules.slice(1)], firstDay, added, skipped });
    };

    // find the common repeat it is, unless the person sets it by hand
    const [isCustom, setCustom] = createSignal(false);
    const chosen = (): string => {
        // read none without a repeat
        const given = repeat();
        if (given === undefined) {
            return "";
        }

        // compare its first rule with the common ones
        const [first, ...rest] = given.rules;
        const written = first === undefined ? undefined : canonicalize(first);
        const preset = PRESETS.find((each) => canonicalize(each.rule) === written);

        return isCustom() || rest.length > 0 ? CUSTOM : (preset?.key ?? CUSTOM);
    };
    const choose = (key: string | undefined): void => {
        // set it by hand from the rule it has
        setCustom(key === CUSTOM);
        const preset = PRESETS.find((each) => each.key === key);
        if (key === CUSTOM) {
            change(rule() ?? { frequency: "weekly" });
        }
        // take a common repeat
        else if (preset !== undefined) {
            change(preset.rule);
        }
        // else repeat no more
        else {
            properties.onValueChange(undefined);
        }
    };

    return (
        <div {...style.attrs(fieldSize === "sm" ? text.chrome : text.sm, styles.repeat)}>
            {/* Common repeats */}
            <Select
                xstyle={styles.choice}
                size={fieldSize}
                aria-label={properties["aria-label"]}
                aria-describedby={properties["aria-describedby"]}
                disabled={properties.disabled}
                value={chosen()}
                onValueChange={choose}
            >
                <SelectItem value="">
                    {locale().render(t.context("option")`Does not repeat`)}
                </SelectItem>
                <For each={PRESETS}>
                    {({ key, title }) => (
                        <SelectItem value={key}>{locale().render(title)}</SelectItem>
                    )}
                </For>
                <SelectItem value={CUSTOM}>
                    {locale().render(t.context("option")`Custom`)}
                </SelectItem>
            </Select>

            {/* The rule set by hand */}
            <Show when={chosen() === CUSTOM}>
                <RecurrenceInput
                    aria-label={properties["aria-label"]}
                    mixed={properties.mixed}
                    disabled={properties.disabled}
                    value={rule()}
                    onValueChange={change}
                />
            </Show>
        </div>
    );
}
