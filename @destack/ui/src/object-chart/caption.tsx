import { t } from "@destack/locale";
import { Layout, type ObjectRow } from "@destack/object";
import * as style from "@destack/style";
import { text } from "@destack/theme/text";
import { space, weight } from "@destack/theme/tokens.stylex";
import { type JSX, type LayoutQuery, Show, useLocale } from "@destack/view";
import { Button } from "../button/index.ts";
import { bar } from "../shell/bands.stylex.ts";

/** The styles of the row between a chart and the list. */
const styles = style.create({
    row: {
        display: "flex",
        alignItems: "center",
        gap: space[2],
        flexShrink: 0,
        paddingInline: bar.inset,
        paddingBlockEnd: space[2],
    },
    title: { fontWeight: weight.medium },
});

/** Render what a chart selects in the list below, and the way back to all objects. */
export function ObjectChartSelection<Row extends ObjectRow>(properties: {
    /** The objects. */
    readonly query: LayoutQuery<Row>;
}): JSX.Element {
    // leave a group's title to the heading in the list
    const locale = useLocale();
    const isTitled = (field: string) => !Layout.values(properties.query.layout()).includes(field);

    return (
        <Show when={properties.query.selection()}>
            {(selection) => (
                <div data-slot="object-chart-selection" {...style.attrs(text.sm, styles.row)}>
                    <Show when={isTitled(selection().field)}>
                        <span {...style.attrs(styles.title)}>{selection().title}</span>
                    </Show>
                    <Button
                        variant="ghost"
                        size="sm"
                        onClick={() => properties.query.select(undefined)}
                    >
                        {locale().render(t.context("action")`Show all`)}
                    </Button>
                </div>
            )}
        </Show>
    );
}
