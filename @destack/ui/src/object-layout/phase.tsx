import { type Message, t } from "@destack/locale";
import type { ObjectRow, QueryPhase } from "@destack/object";
import type { IconName } from "@destack/icon";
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

/** Render the title of a layout's objects: the phase, the layout, else the type's plural. */
export function ObjectLayoutTitle<Row extends ObjectRow>(properties: {
    /** The objects the layout shows. */
    readonly query: Pick<LayoutQuery<Row>, "catalog" | "name" | "phase">;
}): JSX.Element {
    // read the title of what the address picks
    const locale = useLocale();
    const title = () => {
        // read the phase and the layout
        const phase = properties.query.phase();
        const { catalog } = properties.query;
        const layoutTitle = catalog.title(properties.query.name());

        // the phase, such as the trash
        if (phase !== undefined) {
            return locale().render(LAYOUT_PHASES[phase].title);
        }
        // the layout, where it has a title of its own
        else if (layoutTitle !== undefined) {
            return locale().render(layoutTitle);
        }
        // the type's plural
        else {
            return locale().capitalize(locale().render(catalog.type.declared.title, { count: 2 }));
        }
    };

    return <>{title()}</>;
}
