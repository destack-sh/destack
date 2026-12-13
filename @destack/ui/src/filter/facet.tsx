import { t } from "@destack/locale";
import { Choice, type ObjectFacet, type ObjectFacetValue } from "@destack/object";
import { canonicalize, type JsonValue, present } from "@destack/schema";
import * as style from "@destack/style";
import { ObjectReference } from "@destack/sync";
import { color, size, space, weight } from "@destack/theme/tokens.stylex";
import { For, type JSX, Show, useLocale } from "@destack/view";
import { ObjectAvatar, ObjectTitle } from "../avatar/index.ts";
import { ChoiceIcon } from "../choice-icon/index.ts";
import { Item, ItemContent, ItemGroup, ItemMedia, ItemTitle } from "../item/index.ts";
import { ObjectFieldLabel } from "../object-properties/index.ts";
import { Section, SectionHeader, SectionTitle } from "../section/index.ts";
import { useFilter } from "./control.ts";

/** The styles of a facet: its rows, icons, counts and the value it picks. */
const styles = style.create({
    values: {
        // line the icons up with the heading, the rows' padding outside it
        marginInline: `calc(-1 * ${space[4]})`,
    },
    media: {
        // give every row one icon's width, so titles line up
        width: size[1],
    },
    count: {
        marginInlineStart: "auto",
        color: color.mutedForeground,
        fontVariantNumeric: "tabular-nums",
    },
    picked: {
        fontWeight: weight.semibold,
    },
});

/** The properties of a facet. */
export interface FilterFacetProperties {
    /** The field's values, each counted. */
    readonly facet: ObjectFacet;
}

/** Render a field's values with how many objects have each, each picking itself in the filter. */
export function FilterFacet(properties: FilterFacetProperties): JSX.Element {
    // read the value the filter picks on the field, none for every value
    const control = useFilter();
    const locale = useLocale();
    const name = () => properties.facet.name;
    const picked = () => {
        const value = control.picked(name());

        return value === undefined ? undefined : canonicalize(value);
    };

    // pick a value, or every value again by picking the one picked
    const pick = (value: JsonValue) =>
        control.pick(name(), canonicalize(value) === picked() ? undefined : value);

    return (
        <Section>
            {/* Heading */}
            <SectionHeader>
                <SectionTitle>
                    <ObjectFieldLabel object={properties.facet.object} name={name()} />
                </SectionTitle>
            </SectionHeader>

            {/* Every value, then each value */}
            <ItemGroup xstyle={styles.values}>
                <FacetItem
                    count={locale().number(properties.facet.total)}
                    isPicked={picked() === undefined}
                    onPick={() => control.pick(name(), undefined)}
                >
                    <ItemMedia xstyle={styles.media} />
                    <ItemContent>
                        <ItemTitle>{locale().render(t.context("option")`All`)}</ItemTitle>
                    </ItemContent>
                </FacetItem>
                <For each={properties.facet.values} keyed={(each) => canonicalize(each.value)}>
                    {(each) => (
                        <FacetItem
                            count={locale().number(each().count)}
                            isPicked={picked() === canonicalize(each().value)}
                            onPick={() => pick(each().value)}
                        >
                            <FacetLabel facet={properties.facet} value={each()} />
                        </FacetItem>
                    )}
                </For>
            </ItemGroup>
        </Section>
    );
}

/** Render one item of a facet as a button: its label, its count, and whether it is picked. */
function FacetItem(properties: {
    /** The count, as the locale writes it. */
    readonly count: string;
    /** Whether the filter picks it. */
    readonly isPicked: boolean;
    /** Pick it. */
    readonly onPick: () => void;
    /** The icon and title. */
    readonly children: JSX.Element;
}): JSX.Element {
    return (
        <Item
            size="sm"
            aria-current={properties.isPicked ? "true" : undefined}
            xstyle={properties.isPicked && styles.picked}
            render={(attributes) => (
                <button {...attributes} type="button" onClick={() => properties.onPick()} />
            )}
        >
            {properties.children}
            <span {...style.attrs(styles.count)}>{properties.count}</span>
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
    const reference = () => ObjectReference.safeParse(properties.value.stored).data;
    const choice = (): Choice => {
        const { value } = properties.value;

        return value === null
            ? Choice.none(locale(), field())
            : field().choice(scalarOf(value), locale());
    };

    return (
        <Show
            when={reference()}
            fallback={
                <>
                    <ItemMedia xstyle={styles.media}>
                        <ChoiceIcon choice={choice()} />
                    </ItemMedia>
                    <ItemContent>
                        <ItemTitle>{choice().title}</ItemTitle>
                    </ItemContent>
                </>
            }
        >
            {(object) => (
                <>
                    <ItemMedia xstyle={styles.media}>
                        <ObjectAvatar reference={object()} size="sm" />
                    </ItemMedia>
                    <ItemContent>
                        <ItemTitle>
                            <ObjectTitle reference={object()} />
                        </ItemTitle>
                    </ItemContent>
                </>
            )}
        </Show>
    );
}

/** Read a facet's value as the scalar of a field's choice. */
function scalarOf(value: JsonValue): string | number {
    if (typeof value !== "string" && typeof value !== "number") {
        throw new TypeError(`facet value is invalid: ${JSON.stringify(value)} is no scalar`);
    }

    return value;
}
