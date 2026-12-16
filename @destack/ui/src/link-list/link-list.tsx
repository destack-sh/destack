import { type Message } from "@destack/locale";
import * as style from "@destack/style";
import type { ObjectReference } from "@destack/sync";
import { color, space, weight } from "@destack/theme/tokens.stylex";
import { type JSX, type LinkAttributes, omit, Show, useContext, useLocale } from "@destack/view";
import type { ActionInputs, Choice } from "@destack/object";
import { ActionButton, type ActionButtonProperties } from "../action/index.ts";
import { ChoiceIcon } from "../choice-icon/index.ts";
import { useChoice } from "../avatar/index.ts";
import {
    Item,
    ItemContent,
    type ItemElementProperties,
    ItemGroup,
    ItemLink,
    ItemTitle,
} from "../item/index.ts";
import { ObjectNavigationContext } from "../object-chip/index.ts";

/** The styles of a list of links: its rows and kinds. */
const styles = style.create({
    // line the icons up with the heading, the rows' padding outside it
    rows: {
        marginInline: `calc(-1 * ${space[4]})`,
    },
    kind: {
        color: color.mutedForeground,
        fontWeight: weight.regular,
    },
    // set an action as a row, its icon in the column of the rows' icons
    action: {
        justifyContent: "flex-start",
        gap: space[2],
        paddingInline: space[4],
        color: color.mutedForeground,
    },
});

/** Render a list of an object's links, the rows lined up with the heading above. */
export function LinkList(properties: ItemElementProperties): JSX.Element {
    return (
        <ItemGroup
            data-slot="link-list"
            {...properties}
            xstyle={[styles.rows, properties.xstyle]}
        />
    );
}

/** The properties of the link to an object. */
export interface ObjectLinkItemProperties {
    /** The link's kind, titled from this side, such as "Blocked by". */
    readonly title: Message | string;
    /** The object at the other end. */
    readonly reference: ObjectReference;
}

/** Render the link to an object as its face, opened where the frame opens it, nothing unread. */
export function ObjectLinkItem(properties: ObjectLinkItemProperties): JSX.Element {
    const choice = useChoice(() => properties.reference);
    const navigation = useContext(ObjectNavigationContext);

    return (
        <Show when={choice()}>
            {(shown) => (
                <LinkItem
                    title={properties.title}
                    choice={shown()}
                    link={navigation?.link(properties.reference)}
                />
            )}
        </Show>
    );
}

/** The properties of one end of a link. */
export interface LinkItemProperties {
    /** The link's kind, titled from this side, such as "Blocked by". */
    readonly title: Message | string;
    /** How the object at the other end shows: its title, icon and color. */
    readonly choice: Choice;
    /** The link to the object's page, none where nothing opens it. */
    readonly link: LinkAttributes | undefined;
}

/** Render one end of a link: its kind, then the object's icon and title. */
export function LinkItem(properties: LinkItemProperties): JSX.Element {
    const locale = useLocale();

    return (
        <LinkListItem choice={properties.choice} link={properties.link}>
            <span {...style.attrs(styles.kind)}>{locale().render(properties.title)}</span>{" "}
            {properties.choice.title}
        </LinkListItem>
    );
}

/** The properties of an object's row in a list of links. */
export type LinkListItemProperties = ItemElementProperties & {
    /** How the object shows: its icon and color. */
    readonly choice: Choice;
    /** The link to the object's page, none where nothing opens it. */
    readonly link: LinkAttributes | undefined;
    /** The row's title. */
    readonly children: JSX.Element;
};

/** Render an object's row in a list of links: its icon, then its title linking its page. */
export function LinkListItem(properties: LinkListItemProperties): JSX.Element {
    return (
        <Item {...omit(properties, "choice", "link", "children")} size="xs">
            <ChoiceIcon choice={properties.choice} />
            <ItemContent>
                {/* Title, a link where something opens the object */}
                <ItemTitle>
                    <Show when={properties.link} fallback={<span>{properties.children}</span>}>
                        {(link) => <ItemLink {...link()}>{properties.children}</ItemLink>}
                    </Show>
                </ItemTitle>
            </ItemContent>
        </Item>
    );
}

/** Render a button running an action as a row of a list of links, such as adding an object. */
export function LinkListAction<Inputs extends ActionInputs>(
    properties: ActionButtonProperties<Inputs>,
): JSX.Element {
    return (
        <ActionButton variant="ghost" {...properties} xstyle={[styles.action, properties.xstyle]} />
    );
}
