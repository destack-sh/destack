import { type Message } from "@destack/locale";
import * as style from "@destack/style";
import type { ObjectReference } from "@destack/sync";
import { color, space, weight } from "@destack/theme/tokens.stylex";
import { type JSX, omit, Show, useLocale } from "@destack/view";
import type { ActionInputs, Choice } from "@destack/object";
import { ActionButton, type ActionButtonProperties } from "../action/index.ts";
import { ChoiceIcon } from "../choice-icon/index.ts";
import { useChoice } from "../avatar/index.ts";
import {
    Item,
    ItemButton,
    ItemContent,
    type ItemElementProperties,
    ItemGroup,
    ItemTitle,
} from "../item/index.ts";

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
    /** Open the object. */
    readonly onOpen: (reference: ObjectReference) => void;
}

/** Render the link to an object as its face, nothing while the object is unread. */
export function ObjectLinkItem(properties: ObjectLinkItemProperties): JSX.Element {
    const choice = useChoice(() => properties.reference);

    return (
        <Show when={choice()}>
            {(shown) => (
                <LinkItem
                    title={properties.title}
                    choice={shown()}
                    onClick={() => properties.onOpen(properties.reference)}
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
    /** Open the object there. */
    readonly onClick: () => void;
}

/** Render one end of a link: its kind, then the object's icon and title. */
export function LinkItem(properties: LinkItemProperties): JSX.Element {
    const locale = useLocale();

    return (
        <LinkListItem choice={properties.choice} onClick={() => properties.onClick()}>
            <span {...style.attrs(styles.kind)}>{locale().render(properties.title)}</span>{" "}
            {properties.choice.title}
        </LinkListItem>
    );
}

/** The properties of an object's row in a list of links. */
export type LinkListItemProperties = ItemElementProperties & {
    /** How the object shows: its icon and color. */
    readonly choice: Choice;
    /** Open the object. */
    readonly onClick: () => void;
    /** The row's title. */
    readonly children: JSX.Element;
};

/** Render an object's row in a list of links: its icon, then its title opening it. */
export function LinkListItem(properties: LinkListItemProperties): JSX.Element {
    return (
        <Item {...omit(properties, "choice", "onClick", "children")} size="xs">
            <ChoiceIcon choice={properties.choice} />
            <ItemContent>
                <ItemTitle>
                    <ItemButton onClick={() => properties.onClick()}>
                        {properties.children}
                    </ItemButton>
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
