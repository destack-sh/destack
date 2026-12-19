import { argument, type Message, plural, t } from "@destack/locale";
import { type ObjectRow, Place, type QueryPhase } from "@destack/object";
import type { IconName } from "@destack/icon/name";
import { Duration } from "@destack/schema";
import { type JSX, type LayoutQuery, place, Show, untrack, useLocale } from "@destack/view";
import { ActionButton } from "../action/index.ts";
import { Banner, BannerAction, BannerDescription } from "../banner/index.ts";
import { Icon } from "../icon/index.ts";

/** The milliseconds of a day, which the trash's window counts in. */
const DAY = 24 * 60 * 60 * 1000;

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

/** Tell how long a layout's trash keeps its objects, with a button to empty it. */
export function ObjectLayoutTrash<Row extends ObjectRow>(properties: {
    /** The objects the layout shows, in its phase. */
    readonly query: LayoutQuery<Row>;
}): JSX.Element {
    // read the type, its trash's window and its purge, which stay for the part's lifetime
    const query = untrack(() => properties.query);
    const { type } = query.catalog;
    const { trashable } = type.lifecycle;
    const purge = Object.entries(type.methods).find(([, method]) => method.kind === "purge");
    const locale = useLocale();
    const plurals = () => locale().render(type.declared.title, { count: 2 });

    // empty the trash by purging every object it shows
    const all = () =>
        query
            .groups()
            .flatMap((group) => group.rows)
            .map((row) => type.reference(row.scope, row.id));

    return (
        <Show when={query.phase() === "trashed" ? trashable : undefined}>
            {(trash) => (
                <Banner>
                    <Icon icon="trash" />
                    <BannerDescription>
                        {locale().render(
                            t`${argument("type")} in the trash are deleted forever after ${plural(argument("days"), { one: "# day", other: "# days" })}.`,
                            {
                                type: locale().capitalize(plurals()),
                                days: Math.round(Duration.milliseconds(trash().within) / DAY),
                            },
                        )}
                    </BannerDescription>

                    {/* Empty the trash, while it holds any */}
                    <Show when={purge !== undefined && all().length > 0 ? purge : undefined}>
                        {(found) => (
                            <BannerAction ref={place(() => Place.current(...all()))}>
                                <ActionButton
                                    action={type.action(found()[0])}
                                    variant="outline"
                                    size="sm"
                                >
                                    {locale().render(t.context("action")`Empty trash`)}
                                </ActionButton>
                            </BannerAction>
                        )}
                    </Show>
                </Banner>
            )}
        </Show>
    );
}

/** Tell what a layout's templates start, with a button to create one. */
export function ObjectLayoutTemplates<Row extends ObjectRow>(properties: {
    /** The objects the layout shows, in its phase. */
    readonly query: LayoutQuery<Row>;
}): JSX.Element {
    // read the type and its template creation, which stay for the part's lifetime
    const query = untrack(() => properties.query);
    const { type } = query.catalog;
    const create = Object.hasOwn(type.methods, "createTemplate") ? "createTemplate" : undefined;
    const locale = useLocale();
    const plurals = () => locale().render(type.declared.title, { count: 2 });

    return (
        <Show when={query.phase() === "template" ? create : undefined}>
            {(name) => (
                <Banner>
                    <Icon icon="layout-template" />
                    <BannerDescription>
                        {locale().render(t`These ${argument("type")} are templates.`, {
                            type: plurals(),
                        })}
                    </BannerDescription>

                    {/* Create a template */}
                    <BannerAction>
                        <ActionButton action={type.action(name())} variant="outline" size="sm" />
                    </BannerAction>
                </Banner>
            )}
        </Show>
    );
}
