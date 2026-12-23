import { type Message } from "@destack/locale";
import { AsyncBoundary } from "../boundary/index.ts";
import * as style from "@destack/style";
import type { ObjectReference } from "@destack/sync";
import { color, size, space, stroke } from "@destack/theme/tokens.stylex";
import { transition } from "@destack/theme/motion";
import { media } from "@destack/style/media.stylex";
import {
    type JSX,
    type LinkAttributes,
    omit,
    Show,
    useContext,
    useLocale,
    useObjectAppearance,
} from "@destack/view";
import { type ActionInputs, Choice } from "@destack/object";
import { ActionButton, type ActionButtonProperties } from "../action/index.ts";
import { ChoiceIcon } from "../choice-icon/index.ts";
import {
    Item,
    ItemActions,
    ItemContent,
    type ItemElementProperties,
    ItemGroup,
    ItemLink,
} from "../item/index.ts";
import { ObjectNavigationContext } from "../object-chip/index.ts";
import { linkRowMarker } from "./marker.stylex.ts";
import { LineText } from "../line-text/index.ts";
import { SkeletonText } from "../skeleton/index.ts";

/** The styles of a list of links: its rows and kinds. */
const styles = style.create({
    // line the icons up with the heading, the rows' padding outside it
    rows: {
        marginInline: `calc(-1 * (${space[4]} + ${stroke.border}))`,
    },
    // size each row as a control
    row: {
        minHeight: size[2],
        paddingBlock: 0,
    },
    kind: {
        color: color.mutedForeground,
    },
    // show a row's actions while it is pointed at or focused
    actions: {
        marginBlock: `calc(-1 * ${space.rowBlock})`,
        opacity: {
            default: 0,
            ":focus-within": 1,
            ":has(button[aria-expanded=true])": 1,
            [style.when.ancestor(":hover", linkRowMarker)]: { default: 0, [media.hover]: 1 },
        },
    },
    // set an action as a row, its icon in the column of the rows' icons
    action: {
        justifyContent: "flex-start",
        gap: space[2],
        paddingInline: space[4],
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
    /** The row's actions, such as removing the link. */
    readonly children?: JSX.Element;
}

/** Render the link to an object as its face, opened where the frame opens it, nothing unread. */
export function ObjectLinkItem(properties: ObjectLinkItemProperties): JSX.Element {
    return (
        <AsyncBoundary
            fallback={
                <Item size="xs" xstyle={styles.row}>
                    <SkeletonText lines={1} />
                </Item>
            }
        >
            <FoundLinkItem {...properties} />
        </AsyncBoundary>
    );
}

/** Render the link once the object is read, nothing for one the reader cannot see. */
function FoundLinkItem(properties: ObjectLinkItemProperties): JSX.Element {
    const appearance = useObjectAppearance(() => properties.reference);
    const navigation = useContext(ObjectNavigationContext);

    return (
        <Show when={appearance()}>
            {(shown) => (
                <LinkItem
                    title={properties.title}
                    choice={Choice.object(properties.reference, shown())}
                    link={navigation?.link(properties.reference)}
                >
                    {properties.children}
                </LinkItem>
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
    /** The row's actions, such as removing the link. */
    readonly children?: JSX.Element;
}

/** Render one end of a link: its kind, then the object's icon and title, then its actions. */
export function LinkItem(properties: LinkItemProperties): JSX.Element {
    const locale = useLocale();

    return (
        <LinkListItem choice={properties.choice}>
            <LinkListItemTitle link={properties.link}>
                <span {...style.attrs(styles.kind)}>{locale().render(properties.title)}</span>{" "}
                <LineText text={properties.choice.title} />
            </LinkListItemTitle>
            {properties.children}
        </LinkListItem>
    );
}

/** The properties of an object's row in a list of links. */
export type LinkListItemProperties = ItemElementProperties & {
    /** How the object shows: its icon and color. */
    readonly choice: Choice;
    /** The row's parts: its title, then its actions. */
    readonly children: JSX.Element;
};

/** Render an object's row in a list of links: its icon, then its parts. */
export function LinkListItem(properties: LinkListItemProperties): JSX.Element {
    return (
        <Item
            {...omit(properties, "choice", "children")}
            size="xs"
            xstyle={[linkRowMarker, styles.row, properties.xstyle]}
        >
            <ChoiceIcon choice={properties.choice} />
            {properties.children}
        </Item>
    );
}

/** The properties of a row's title. */
export interface LinkListItemTitleProperties {
    /** The link to the object's page, none where nothing opens it. */
    readonly link: LinkAttributes | undefined;
    /** The title, such as the object's. */
    readonly children: JSX.Element;
}

/** Render a row's title, linking the object's page where something opens it. */
export function LinkListItemTitle(properties: LinkListItemTitleProperties): JSX.Element {
    return (
        <ItemContent>
            <Show when={properties.link} fallback={<span>{properties.children}</span>}>
                {(link) => (
                    <ItemLink {...link()} data-drag-face="">
                        {properties.children}
                    </ItemLink>
                )}
            </Show>
        </ItemContent>
    );
}

/** Render a row's actions, shown while the row is pointed at or focused. */
export function LinkListItemActions(properties: ItemElementProperties): JSX.Element {
    return (
        <ItemActions
            data-slot="link-list-item-actions"
            {...properties}
            xstyle={[styles.actions, transition.reveal, properties.xstyle]}
        />
    );
}

/** Render a button running an action as a row of a list of links, such as adding an object. */
export function LinkListAction<Inputs extends ActionInputs>(
    properties: ActionButtonProperties<Inputs>,
): JSX.Element {
    return (
        <ActionButton variant="quiet" {...properties} xstyle={[styles.action, properties.xstyle]} />
    );
}
