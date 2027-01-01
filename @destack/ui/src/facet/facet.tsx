import type { JsonCondition } from "@destack/db";
import type { IconName } from "@destack/icon";
import { t } from "@destack/locale";
import {
    Choice,
    ChoiceValue,
    type ObjectFacet,
    type ObjectFacetValue,
    type ObjectType,
    type QuickFilter,
    revision,
} from "@destack/object";
import { canonicalize, present } from "@destack/schema";
import * as style from "@destack/style";
import { media } from "@destack/style/media.stylex";
import { ObjectReference, ObjectTypeReference } from "@destack/sync";
import { transition } from "@destack/theme/motion";
import { color, icon, radius, size, space, weight } from "@destack/theme/tokens.stylex";
import {
    type Accessor,
    createContext,
    createMemo,
    createSignal,
    For,
    type JSX,
    Show,
    scopeOf,
    untrack,
    useContext,
    useLocale,
    useMount,
    useObjectTypes,
} from "@destack/view";
import { ObjectAvatar, ObjectTitle, ReferenceIcon } from "../avatar/index.ts";
import { Button, type ButtonProperties } from "../button/index.ts";
import { ChoiceIcon } from "../choice-icon/index.ts";
import { Icon } from "../icon/index.ts";
import { Item, ItemContent, ItemGroup, ItemMedia } from "../item/index.ts";
import { useObjectFilter } from "../object-filter/index.ts";
import {
    ObjectFieldLabel,
    ObjectProperties,
    ObjectPropertiesHeader,
    ObjectPropertiesTitle,
} from "../object-properties/index.ts";
import { ObjectTag, type ObjectTagRow } from "../object-tags/index.ts";
import { contentOr } from "../render/index.ts";
import { Hint } from "../tooltip/index.ts";
import { row } from "./marker.stylex.ts";

/** The most values a facet shows at first, as few as a person compares at a glance. */
const FEW_VALUES = 6;

/** The styles of a facet. */
const styles = style.create({
    list: {
        // take no room without a value
        display: { default: null, ":empty": "none" },
    },
    item: { position: "relative" },
    // run the values as close as the rows of a menu
    button: {
        minBlockSize: size.row,
        paddingBlock: 0,
    },
    // give every row one icon's width, so titles line up
    icon: { width: icon.base },
    // cut long titles
    label: {
        display: "block",
        minInlineSize: 0,
        overflow: "hidden",
        textOverflow: "ellipsis",
        whiteSpace: "nowrap",
    },
    included: { fontWeight: weight.semibold },
    excluded: { color: color.mutedForeground, textDecorationLine: "line-through" },
    // draw a value's count as a thin bar beside those of the others
    track: {
        flexShrink: 0,
        inlineSize: `calc(1.5 * ${size[2]})`,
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
    // take the width of the list's total, so the bars line up
    digits: (length: number) => ({ minInlineSize: `max(${size[2]}, ${String(length)}ch)` }),
    count: {
        textAlign: "end",
        color: color.foreground,
        fontVariantNumeric: "tabular-nums",
    },
    // leave the bar's place to the actions while a person points at the row
    resting: {
        opacity: {
            default: 1,
            [media.hover]: {
                default: 1,
                [style.when.ancestor(":hover", row)]: 0,
                [style.when.ancestor(":has(:focus-visible)", row)]: 0,
            },
        },
    },
    // stand over the bar, before the count
    actions: (length: number) => ({
        position: "absolute",
        insetBlock: 0,
        insetInlineEnd: `calc(${space[4]} + max(${size[2]}, ${String(length)}ch) + ${space[1]})`,
        display: { default: "none", [media.hover]: "flex" },
        alignItems: "center",
        opacity: {
            default: 0,
            [style.when.ancestor(":hover", row)]: 1,
            [style.when.ancestor(":has(:focus-visible)", row)]: 1,
        },
    }),
});

/** A facet, which its parts read. */
interface FacetState {
    /** The field's values, each counted. */
    readonly facet: ObjectFacet;
    /** Whether a value has an icon, for which every row leaves room. */
    readonly hasIcons: boolean;
    /** Whether it shows every value. */
    readonly isWhole: Accessor<boolean>;
    /** Show every value, or the first few. */
    readonly toggle: () => void;
}

/** The nearest facet, null outside one. */
const FacetContext = createContext<FacetState | null>(null);

/** Read the nearest facet, refusing a caller outside one. */
export function useFacet(): FacetState {
    return present(useContext(FacetContext), "a facet around");
}

/** What one row of a facet counts, which its parts read. */
interface FacetItemState {
    /** How many objects have it. */
    readonly count: number;
    /** The count that fills the bar. */
    readonly most: number;
    /** How many objects there are, the longest number a count reaches. */
    readonly total: number;
    /** Whether the filter takes it, leaves it out, or says nothing of it. */
    readonly choice: "included" | "excluded" | undefined;
}

/** The nearest row, null outside one. */
const FacetItemContext = createContext<FacetItemState | null>(null);

/** Read the nearest row, refusing a caller outside one. */
function useFacetItem(): FacetItemState {
    return present(useContext(FacetItemContext), "a facet's item around");
}

/** The value of the nearest row, null outside one. */
const FacetValueContext = createContext<Accessor<ObjectFacetValue> | null>(null);

/** Read the value of the nearest row, refusing a caller outside one. */
export function useFacetValue(): Accessor<ObjectFacetValue> {
    return present(useContext(FacetValueContext), "a facet's value around");
}

/** Render a field's values with how many objects have each, by default its title and values. */
export function Facet(properties: {
    /** The field's values, each counted. */
    readonly facet: ObjectFacet;
    /** The parts. */
    readonly children?: JSX.Element;
}): JSX.Element {
    // show the first few values until the person asks for all
    const locale = useLocale();
    const [isWhole, setWhole] = createSignal(false, { ownedWrite: true });

    // leave room for icons only where a value has one
    const hasIcons = () => {
        const { object, name, values } = properties.facet;
        const field = present(object.field(name), `the facet's field '${name}'`);

        return values.some(
            ({ stored, value }) =>
                ObjectReference.safeParse(stored).success ||
                ObjectTypeReference.safeParse(stored).success ||
                (value !== null &&
                    field.choice(ChoiceValue.parse(value), locale()).icon !== undefined),
        );
    };

    return (
        <FacetContext
            value={{
                get facet() {
                    return properties.facet;
                },
                get hasIcons() {
                    return hasIcons();
                },
                isWhole,
                toggle: () => void setWhole((is) => !is),
            }}
        >
            <ObjectProperties>
                {contentOr(properties, () => (
                    <>
                        <ObjectPropertiesHeader>
                            <FacetTitle />
                            <FacetClear />
                        </ObjectPropertiesHeader>
                        <FacetList />
                        <FacetMore />
                    </>
                ))}
            </ObjectProperties>
        </FacetContext>
    );
}

/** Render the title of the facet's field, or of the types it refers to. */
export function FacetTitle(): JSX.Element {
    // find whether its values are types
    const state = useFacet();
    const locale = useLocale();
    const isType = () => state.facet.object.typeColumns(state.facet.name) !== undefined;

    return (
        <ObjectPropertiesTitle>
            <Show
                when={isType()}
                fallback={<ObjectFieldLabel object={state.facet.object} name={state.facet.name} />}
            >
                {locale().render(t.context("title")`Type`)}
            </Show>
        </ObjectPropertiesTitle>
    );
}

/** Render the button that removes the field from the filter, nothing while it is not in it. */
export function FacetClear(properties: ButtonProperties): JSX.Element {
    // read the filter
    const state = useFacet();
    const filter = useObjectFilter();
    const locale = useLocale();

    return (
        <Show when={filter.choice(state.facet.name) !== undefined}>
            <Button
                variant="ghost"
                size="sm"
                {...properties}
                onClick={() => filter.choose(state.facet.name, { values: [], isExcluded: false })}
            >
                {contentOr(properties, () => locale().render(t.context("action")`Clear`))}
            </Button>
        </Show>
    );
}

/** Render a row for each value, the most common few until the person asks for all. */
export function FacetList(properties: {
    /** The row of a value, by default all its parts. */
    readonly children?: () => JSX.Element;
}): JSX.Element {
    // take the most common few values in the field's order, with those of the filter
    const state = useFacet();
    const filter = useObjectFilter();
    const chosen = () => {
        const values = filter.choice(state.facet.name)?.values ?? [];

        return new Set(values.map((value) => canonicalize(value)));
    };
    const shown = () => {
        const { values } = state.facet;
        const few = new Set(
            values.toSorted((one, other) => other.count - one.count).slice(0, FEW_VALUES),
        );

        return state.isWhole()
            ? values
            : values.filter((each) => few.has(each) || chosen().has(canonicalize(each.value)));
    };

    return (
        <ItemGroup xstyle={styles.list}>
            <For each={shown()} keyed={(each) => canonicalize(each.value)}>
                {(value) => (
                    <FacetValueContext value={value}>
                        {properties.children?.() ?? <FacetValue />}
                    </FacetValueContext>
                )}
            </For>
        </ItemGroup>
    );
}

/** Render the row of a value: a click adds it to the filter, its actions take it alone or out. */
export function FacetValue(properties: {
    /** The parts of the row's button. */
    readonly children?: JSX.Element;
}): JSX.Element {
    // read what the filter says of the value
    const locale = useLocale();
    const state = useFacet();
    const filter = useObjectFilter();
    const value = useFacetValue();
    const most = () => Math.max(...state.facet.values.map((each) => each.count));
    const choice = () => {
        const current = filter.choice(state.facet.name);
        const isChosen = current?.values.some(
            (each) => canonicalize(each) === canonicalize(value().value),
        );

        return isChosen === true
            ? current?.isExcluded === true
                ? ("excluded" as const)
                : ("included" as const)
            : undefined;
    };

    return (
        <FacetItem count={value().count} most={most()} total={state.facet.total} choice={choice()}>
            <FacetButton
                onClick={() =>
                    filter.toggleValue(state.facet.name, value().value, choice() === "excluded")
                }
            >
                {contentOr(properties, () => (
                    <>
                        <FacetIcon />
                        <FacetLabel />
                        <FacetBar />
                        <FacetCount />
                    </>
                ))}
            </FacetButton>
            <FacetActions>
                <FacetAction
                    icon="circle-dot"
                    title={locale().render(t.context("action")`Only this`)}
                    onClick={() =>
                        filter.choose(state.facet.name, {
                            values: [value().value],
                            isExcluded: false,
                        })
                    }
                />
                <Show when={filter.isExcludable(state.facet.name, value().value)}>
                    <FacetAction
                        icon="circle-slash"
                        title={locale().render(t.context("action")`Leave out`)}
                        onClick={() => filter.toggleValue(state.facet.name, value().value, true)}
                    />
                </Show>
            </FacetActions>
        </FacetItem>
    );
}

/** Render a condition with how many objects it finds, which a click adds to the filter. */
export function FacetQuickFilter(properties: {
    /** The condition. */
    readonly where: JsonCondition;
    /** How many objects it finds. */
    readonly count: number;
    /** How many objects there are without it. */
    readonly total: number;
    /** The count that fills the bar, by default the total. */
    readonly most?: number | undefined;
    /** What it is called, as an icon and a label. */
    readonly children: JSX.Element;
}): JSX.Element {
    // read whether the filter has it
    const filter = useObjectFilter();
    const isIncluded = () => filter.has(properties.where);

    return (
        <FacetItem
            count={properties.count}
            most={properties.most ?? properties.total}
            total={properties.total}
            choice={isIncluded() ? "included" : undefined}
        >
            <FacetButton onClick={() => filter.toggle(properties.where)}>
                {properties.children}
                <FacetBar />
                <FacetCount />
            </FacetButton>
        </FacetItem>
    );
}

/** Render the icon and the title of a type's quick filter. */
export function FacetQuickLabel(properties: {
    /** The quick filter. */
    readonly filter: QuickFilter;
}): JSX.Element {
    const locale = useLocale();
    const state = useFacetItem();

    return (
        <>
            <ItemMedia xstyle={styles.icon}>
                <Icon icon={properties.filter.icon} />
            </ItemMedia>
            <ItemContent xstyle={[styles.label, state.choice === "included" && styles.included]}>
                {locale().render(properties.filter.title)}
            </ItemContent>
        </>
    );
}

/** Render the pill of a tag, its count beside it. */
export function FacetTag(properties: {
    /** The tag. */
    readonly tag: ObjectTagRow;
}): JSX.Element {
    return (
        <ItemContent xstyle={styles.label}>
            <ObjectTag tag={properties.tag} />
        </ItemContent>
    );
}

/** Render a row of a facet: its button, then its actions. */
export function FacetItem(
    properties: FacetItemState & {
        /** The parts. */
        readonly children: JSX.Element;
    },
): JSX.Element {
    return (
        <FacetItemContext value={properties}>
            <div
                data-slot="facet-item"
                data-choice={properties.choice}
                {...style.attrs(row, styles.item)}
            >
                {properties.children}
            </div>
        </FacetItemContext>
    );
}

/** Render the button that fills a row. */
export function FacetButton(properties: {
    /** Handle a click. */
    readonly onClick: () => void;
    /** The icon, the label, the bar and the count. */
    readonly children: JSX.Element;
}): JSX.Element {
    const state = useFacetItem();

    return (
        <Item
            size="sm"
            aria-current={state.choice === "included" ? "true" : undefined}
            xstyle={styles.button}
            render={(attributes) => (
                <button {...attributes} type="button" onClick={() => properties.onClick()} />
            )}
        >
            {properties.children}
        </Item>
    );
}

/** Read the choice a value is, the field's none for none. */
function useChoice(): Accessor<Choice> {
    // read the value, its field and the type it is
    const locale = useLocale();
    const state = useFacet();
    const value = useFacetValue();
    const type = useValueType();

    return () => {
        // find the field
        const { object, name } = state.facet;
        const field = present(object.field(name), `the facet's field '${name}'`);

        // no value
        const { value: chosen } = value();
        const shown = type();
        if (chosen === null) {
            return Choice.none(locale(), field);
        }
        // a type by its entries in a history, else by its plural
        else if (shown !== undefined) {
            const { title, tracked } = shown.declared;
            const isHistory = ObjectTypeReference.isSame(
                object.typeReference,
                revision.typeReference,
            );
            const entries = isHistory ? tracked?.entries : undefined;

            return {
                value: chosen,
                title: locale().capitalize(
                    entries === undefined
                        ? locale().render(title, { count: 2 })
                        : locale().render(entries.title),
                ),
                icon: { icon: entries?.icon ?? shown.declared.icon ?? "box" },
            };
        }
        // a value of the field
        else {
            return field.choice(ChoiceValue.parse(chosen), locale());
        }
    };
}

/** Follow the object a value refers to, undefined for another value. */
function useReference(): Accessor<ObjectReference | undefined> {
    const value = useFacetValue();

    return createMemo(() => ObjectReference.safeParse(value().stored).data, {
        equals: (one, other) => canonicalize(one ?? null) === canonicalize(other ?? null),
    });
}

/** Follow the object type a value is, undefined for another value. */
function useValueType(): Accessor<ObjectType | undefined> {
    // skip a facet of values
    const state = useFacet();
    const value = useFacetValue();
    const mount = useMount();
    const isType = untrack(() => state.facet.object.typeColumns(state.facet.name) !== undefined);
    if (!isType) {
        return () => undefined;
    }

    // declare the type where the objects live
    const reference = createMemo(() => ObjectTypeReference.safeParse(value().stored).data, {
        equals: (one, other) => canonicalize(one ?? null) === canonicalize(other ?? null),
    });
    const types = useObjectTypes(
        () => [reference() ?? []].flat(),
        () => scopeOf(mount().context, state.facet.object, {}),
    );

    return () => types()[0];
}

/** Render a value's icon or avatar, nothing in a facet without any. */
export function FacetIcon(): JSX.Element {
    // read the icon of the type, the choice or the object
    const state = useFacet();
    const choice = useChoice();
    const reference = useReference();

    // show a principal by its avatar
    const { object: type, name } = untrack(() => state.facet);
    const isPerson = type.field(name)?.valueType.kind === "person";

    return (
        <Show when={state.hasIcons}>
            <ItemMedia xstyle={styles.icon}>
                <Show when={reference()} fallback={<ChoiceIcon choice={choice()} />}>
                    {(object) =>
                        isPerson ? (
                            <ObjectAvatar reference={object()} size="xs" />
                        ) : (
                            <ReferenceIcon reference={object()} />
                        )
                    }
                </Show>
            </ItemMedia>
        </Show>
    );
}

/** Render a value's title. */
export function FacetLabel(): JSX.Element {
    // read the title of the type, the choice or the object
    const state = useFacetItem();
    const choice = useChoice();
    const reference = useReference();

    return (
        <ItemContent
            xstyle={[
                styles.label,
                state.choice === "included" && styles.included,
                state.choice === "excluded" && styles.excluded,
            ]}
        >
            <Show when={reference()} fallback={choice().title}>
                {(object) => <ObjectTitle reference={object()} />}
            </Show>
        </ItemContent>
    );
}

/** Render a row's count as a bar beside the others. */
export function FacetBar(): JSX.Element {
    // read the share of the longest bar
    const state = useFacetItem();
    const share = () => state.count / Math.max(state.most, 1);

    return (
        <span aria-hidden="true" {...style.attrs(styles.track, styles.resting, transition.reveal)}>
            <span {...style.attrs(styles.bar, styles.share(share()))} />
        </span>
    );
}

/** Render a row's count. */
export function FacetCount(): JSX.Element {
    // read the count, as wide as the longest
    const state = useFacetItem();
    const locale = useLocale();
    const digits = () => locale().number(state.total).length;

    return (
        <span {...style.attrs(styles.count, styles.digits(digits()))}>
            {locale().number(state.count)}
        </span>
    );
}

/** Render the actions of a row, shown while a person points at it or is in it. */
export function FacetActions(properties: {
    /** The actions. */
    readonly children: JSX.Element;
}): JSX.Element {
    // stand before the count
    const state = useFacetItem();
    const locale = useLocale();
    const digits = () => locale().number(state.total).length;

    return (
        <div {...style.attrs(styles.actions(digits()), transition.reveal)}>
            {properties.children}
        </div>
    );
}

/** Render an action of a row as an icon with a hint. */
export function FacetAction(properties: {
    /** The icon. */
    readonly icon: IconName;
    /** What it does. */
    readonly title: string;
    /** Handle a click. */
    readonly onClick: () => void;
}): JSX.Element {
    return (
        <Hint text={properties.title}>
            {(attributes) => (
                <Button
                    {...attributes}
                    variant="ghost"
                    size="sm"
                    isIconOnly
                    aria-label={properties.title}
                    onClick={() => properties.onClick()}
                >
                    <Icon icon={properties.icon} />
                </Button>
            )}
        </Hint>
    );
}

/** Render the button that shows every value, or the first few again, nothing for a few. */
export function FacetMore(): JSX.Element {
    const state = useFacet();
    const locale = useLocale();

    return (
        <Show when={state.facet.values.length > FEW_VALUES}>
            <Button
                variant="quiet"
                aria-expanded={state.isWhole() ? "true" : "false"}
                onClick={() => state.toggle()}
            >
                <Icon icon={state.isWhole() ? "chevron-up" : "chevron-down"} />
                {state.isWhole()
                    ? locale().render(t.context("action")`Show less`)
                    : locale().render(t.context("action")`Show more`)}
            </Button>
        </Show>
    );
}
