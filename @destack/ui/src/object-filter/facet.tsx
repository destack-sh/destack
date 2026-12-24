import { t } from "@destack/locale";
import {
    Choice,
    ChoiceValue,
    type ObjectFacet,
    type ObjectFacetValue,
    type QuickFilter,
} from "@destack/object";
import { canonicalize, type JsonValue, present } from "@destack/schema";
import * as style from "@destack/style";
import { ObjectReference } from "@destack/sync";
import { color, radius, size, space, weight } from "@destack/theme/tokens.stylex";
import { createMemo, createSignal, For, type JSX, Show, useLocale } from "@destack/view";
import { ObjectAvatar, ObjectTitle } from "../avatar/index.ts";
import { Button } from "../button/index.ts";
import { ChoiceIcon } from "../choice-icon/index.ts";
import { Icon } from "../icon/index.ts";
import { Item, ItemContent, ItemGroup, ItemMedia } from "../item/index.ts";
import {
    ObjectFieldLabel,
    ObjectProperties,
    ObjectPropertiesHeader,
    ObjectPropertiesTitle,
} from "../object-properties/index.ts";
import { useObjectFilter } from "./state.ts";

/** The most values a facet shows at first, as few as a person compares at a glance. */
const FEW_VALUES = 6;

/** The styles of a facet: its rows, icons, counts and the value it picks. */
const styles = style.create({
    values: {
        // line the icons up with the heading, the rows' padding outside it
        marginInline: `calc(-1 * ${space[4]})`,
    },
    // run the values as close as the rows of a menu
    value: {
        minBlockSize: size[2],
        paddingBlock: 0,
    },
    media: {
        // give every row one icon's width, so titles line up
        width: size[1],
    },
    none: {
        color: color.mutedForeground,
    },
    // cut long titles
    title: {
        display: "block",
        minInlineSize: 0,
        overflow: "hidden",
        textOverflow: "ellipsis",
        whiteSpace: "nowrap",
    },
    // draw a value's count as a thin bar beside those of the others
    track: {
        flexShrink: 0,
        inlineSize: `calc(2 * ${size[2]})`,
        blockSize: space[1],
        borderRadius: radius[2],
        backgroundColor: color.muted,
        overflow: "hidden",
    },
    bar: {
        display: "block",
        blockSize: "100%",
        borderRadius: "inherit",
        // stand out from the track, quieter than the count beside it
        backgroundColor: `color-mix(in oklab, ${color.mutedForeground} 60%, transparent)`,
    },
    share: (share: number) => ({ inlineSize: `${String(share * 100)}%` }),
    more: {
        alignSelf: "flex-start",
        marginInlineStart: `calc(-1 * ${space.controlSm})`,
        color: color.mutedForeground,
    },
    // take the width of the list's total, so the bars line up
    digits: (length: number) => ({ minInlineSize: `max(${size[2]}, ${String(length)}ch)` }),
    count: {
        textAlign: "end",
        color: color.foreground,
        fontVariantNumeric: "tabular-nums",
    },
    picked: {
        fontWeight: weight.semibold,
    },
});

/** The properties of a facet. */
export interface ObjectFilterFacetProperties {
    /** The field's values, each counted. */
    readonly facet: ObjectFacet;
}

/** Render a field's values with how many objects have each, each picking itself in the filter. */
export function ObjectFilterFacet(properties: ObjectFilterFacetProperties): JSX.Element {
    // read the value the filter picks on the field, none for every value
    const state = useObjectFilter();
    const locale = useLocale();
    const name = () => properties.facet.name;
    const picked = () => {
        const value = state.picked(name());

        return value === undefined ? undefined : canonicalize(value);
    };

    // show the most common few values, in the field's order, with the one picked
    const [isWhole, setWhole] = createSignal(false, { ownedWrite: true });
    const most = () => Math.max(...properties.facet.values.map((each) => each.count));
    const shown = () => {
        const { values } = properties.facet;
        const few = new Set(
            values.toSorted((one, other) => other.count - one.count).slice(0, FEW_VALUES),
        );

        return isWhole()
            ? values
            : values.filter((each) => few.has(each) || canonicalize(each.value) === picked());
    };

    // pick a value, or every value again by picking the one picked
    const pick = (value: JsonValue) =>
        state.pick(name(), canonicalize(value) === picked() ? undefined : value);

    return (
        <ObjectProperties>
            {/* Heading */}
            <ObjectPropertiesHeader>
                <ObjectPropertiesTitle>
                    <ObjectFieldLabel object={properties.facet.object} name={name()} />
                </ObjectPropertiesTitle>
            </ObjectPropertiesHeader>

            {/* Each value, the first few until the person asks for all */}
            <ItemGroup xstyle={styles.values}>
                <For each={shown()} keyed={(each) => canonicalize(each.value)}>
                    {(each) => (
                        <FacetItem
                            count={each().count}
                            most={most()}
                            total={properties.facet.total}
                            isPicked={picked() === canonicalize(each().value)}
                            onPick={() => pick(each().value)}
                        >
                            <FacetLabel facet={properties.facet} value={each()} />
                        </FacetItem>
                    )}
                </For>
            </ItemGroup>

            {/* The other values */}
            <Show when={properties.facet.values.length > FEW_VALUES}>
                <Button
                    variant="ghost"
                    size="sm"
                    aria-expanded={isWhole() ? "true" : "false"}
                    onClick={() => void setWhole((is) => !is)}
                    xstyle={styles.more}
                >
                    {isWhole()
                        ? locale().render(t.context("action")`Show less`)
                        : locale().render(t.context("action")`Show more`)}
                </Button>
            </Show>
        </ObjectProperties>
    );
}

/** Render a quick filter with how many objects it finds, picking itself in the filter. */
export function ObjectQuickFilter(properties: {
    /** The quick filter. */
    readonly filter: QuickFilter;
    /** How many objects it finds. */
    readonly count: number;
    /** How many objects there are without it. */
    readonly total: number;
}): JSX.Element {
    const state = useObjectFilter();
    const locale = useLocale();

    return (
        <FacetItem
            count={properties.count}
            most={properties.total}
            total={properties.total}
            isPicked={state.has(properties.filter.where)}
            onPick={() => state.toggle(properties.filter.where)}
        >
            <ItemMedia xstyle={styles.media}>
                <Icon icon={properties.filter.icon} />
            </ItemMedia>
            <ItemContent xstyle={styles.title}>
                {locale().render(properties.filter.title)}
            </ItemContent>
        </FacetItem>
    );
}

/** Render one item of a facet as a button: its label, its count, and whether it is picked. */
function FacetItem(properties: {
    /** How many objects have it. */
    readonly count: number;
    /** The count that fills the bar. */
    readonly most: number;
    /** How many objects there are, the longest number a count reaches. */
    readonly total: number;
    /** Whether the filter picks it. */
    readonly isPicked: boolean;
    /** Pick it. */
    readonly onPick: () => void;
    /** The icon and title. */
    readonly children: JSX.Element;
}): JSX.Element {
    const locale = useLocale();
    const share = () => properties.count / Math.max(properties.most, 1);

    return (
        <Item
            size="sm"
            aria-current={properties.isPicked ? "true" : undefined}
            xstyle={[styles.value, properties.isPicked && styles.picked]}
            render={(attributes) => (
                <button {...attributes} type="button" onClick={() => properties.onPick()} />
            )}
        >
            {properties.children}
            <span aria-hidden="true" {...style.attrs(styles.track)}>
                <span {...style.attrs(styles.bar, styles.share(share()))} />
            </span>
            <span
                {...style.attrs(
                    styles.count,
                    styles.digits(locale().number(properties.total).length),
                )}
            >
                {locale().number(properties.count)}
            </span>
        </Item>
    );
}

/** Render a facet value's icon and title: an object's own, or the field's choice. */
function FacetLabel(properties: {
    /** The facet. */
    readonly facet: ObjectFacet;
    /** The value. */
    readonly value: ObjectFacetValue;
}): JSX.Element {
    // read the object the value refers to, else the field's choice, the field's none for none
    const locale = useLocale();
    const field = () => {
        const { object, name } = properties.facet;

        return present(object.field(name), `the facet's field '${name}'`);
    };
    const reference = createMemo(() => ObjectReference.safeParse(properties.value.stored).data, {
        equals: (one, other) => canonicalize(one ?? null) === canonicalize(other ?? null),
    });
    const choice = (): Choice => {
        const { value } = properties.value;

        return value === null
            ? Choice.none(locale(), field())
            : field().choice(ChoiceValue.parse(value), locale());
    };

    return (
        <Show
            when={reference()}
            fallback={
                <>
                    <ItemMedia
                        xstyle={[styles.media, properties.value.value === null && styles.none]}
                    >
                        <ChoiceIcon choice={choice()} />
                    </ItemMedia>
                    <ItemContent xstyle={styles.title}>{choice().title}</ItemContent>
                </>
            }
        >
            {(object) => (
                <>
                    <ItemMedia xstyle={styles.media}>
                        <ObjectAvatar reference={object()} size="xs" />
                    </ItemMedia>
                    <ItemContent xstyle={styles.title}>
                        <ObjectTitle reference={object()} />
                    </ItemContent>
                </>
            )}
        </Show>
    );
}
