import type { ScreenWidget } from "@destack/object";
import { t } from "@destack/locale";
import { Button } from "../button/index.ts";
import { type JSX, useLocale } from "@destack/view";
import { type WidgetChip, WidgetChips, WidgetSection, WidgetSectionHeader } from "./setting.tsx";

/** The properties of a list of choices. */
export interface WidgetChoicesProperties {
    /** The title of the choices, such as Apps. */
    readonly title: string;
    /** The property of the widget with the chosen values, absent for all of them. */
    readonly name: string;
    /** The choices. */
    readonly choices: readonly WidgetChip[];
    /** What the person set on the widget, by property. */
    readonly values: ScreenWidget["properties"];
    /** Handle the person setting others. */
    readonly onValuesChange: (values: ScreenWidget["properties"]) => unknown;
}

/** Render a chip for each thing a widget shows, and a button for all, later ones too. */
export function WidgetChoices(properties: WidgetChoicesProperties): JSX.Element {
    // read the chosen ones
    const locale = useLocale();
    const all = () => properties.choices.map(({ value }) => value);
    const chosen = () => {
        const value = properties.values[properties.name];

        return Array.isArray(value) ? value : undefined;
    };
    const isChosen = (value: string) => chosen()?.includes(value) ?? true;

    // set the chosen ones, or leave the property out for all
    const choose = (values: readonly string[] | undefined) => {
        const { [properties.name]: _, ...rest } = properties.values;
        properties.onValuesChange(
            values === undefined ? rest : { ...rest, [properties.name]: [...values] },
        );
    };

    return (
        <WidgetSection title={properties.title}>
            <WidgetSectionHeader>
                {properties.title}
                <Button
                    variant="ghost"
                    size="sm"
                    disabled={chosen() === undefined}
                    onClick={() => choose(undefined)}
                >
                    {locale().render(t.context("option")`All`)}
                </Button>
            </WidgetSectionHeader>
            <WidgetChips
                title={properties.title}
                chips={properties.choices}
                value={all().filter(isChosen)}
                onChipChange={(value, isShown) =>
                    choose(all().filter((each) => (each === value ? isShown : isChosen(each))))
                }
            />
        </WidgetSection>
    );
}
