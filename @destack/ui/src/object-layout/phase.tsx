import { type Message, t } from "@destack/locale";
import type { ObjectRow, QueryPhase } from "@destack/object";
import type { IconName } from "@destack/icon/name";
import { type JSX, type LayoutQuery, useLocale } from "@destack/view";

/** The title, icon and empty title of each lifecycle phase a layout shows. */
export const LAYOUT_PHASES: Readonly<
    Record<
        QueryPhase,
        { readonly title: Message; readonly icon: IconName; readonly empty: Message }
    >
> = {
    trashed: {
        title: t.context("title")`Trash`,
        icon: "trash",
        empty: t.context("title")`Trash is empty`,
    },
    archived: {
        title: t.context("title")`Archive`,
        icon: "archive",
        empty: t.context("title")`Archive is empty`,
    },
    template: {
        title: t.context("title")`Templates`,
        icon: "layout-template",
        empty: t.context("title")`No templates`,
    },
};

/** Render the title of a layout's objects: their type's plural, or the phase it shows. */
export function ObjectLayoutTitle<Row extends ObjectRow>(properties: {
    /** The objects the layout shows. */
    readonly query: LayoutQuery<Row>;
}): JSX.Element {
    const locale = useLocale();
    const title = () => {
        const phase = properties.query.phase();
        const { type } = properties.query.catalog;

        return phase === undefined
            ? locale().capitalize(locale().render(type.declared.title, { count: 2 }))
            : locale().render(LAYOUT_PHASES[phase].title);
    };

    return <>{title()}</>;
}
