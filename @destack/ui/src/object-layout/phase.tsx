import { type Message, t } from "@destack/locale";
import type { ObjectRow, QueryPhase } from "@destack/object";
import type { IconName } from "@destack/icon";
import { type JSX, type LayoutQuery, useContext, useLocale } from "@destack/view";
import { FrameContext } from "../frame/context.ts";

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

/** Render the title of a layout's objects: the phase, the place, else the type's plural. */
export function ObjectLayoutTitle<Row extends ObjectRow>(properties: {
    /** The objects the layout shows. */
    readonly query: LayoutQuery<Row>;
}): JSX.Element {
    // read the title of what the address picks
    const locale = useLocale();
    const view = useContext(FrameContext);
    const title = () => {
        const phase = properties.query.phase();
        const { type } = properties.query.catalog;

        // the phase, such as the trash
        if (phase !== undefined) {
            return locale().render(LAYOUT_PHASES[phase].title);
        }
        // the layout, where each is a place of its own
        else if (view?.listing(type)?.layouts === "sidebar") {
            return locale().render(properties.query.layout().title);
        }
        // the type's plural
        else {
            return locale().capitalize(locale().render(type.declared.title, { count: 2 }));
        }
    };

    return <>{title()}</>;
}
