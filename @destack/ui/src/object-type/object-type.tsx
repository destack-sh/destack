import type { ObjectType } from "@destack/object";
import * as style from "@destack/style";
import { text } from "@destack/theme/text";
import { color, icon, space, weight } from "@destack/theme/tokens.stylex";
import { type JSX, Show, untrack, useContext, useLink, useLocale } from "@destack/view";
import type { Route, View } from "@destack/view/declare";
import { Button } from "../button/index.ts";
import { FrameContext } from "../frame/context.ts";
import { Icon } from "../icon/index.ts";
import { icons } from "../icon/icons.stylex.ts";

/** The styles of an object's type. */
const styles = style.create({
    // set the type at the end of its row
    type: {
        display: "inline-flex",
        flexShrink: 0,
        marginInlineStart: "auto",
    },
    // end the title at the edge, the button's padding outside
    link: {
        marginInlineEnd: `calc(-1 * ${space[2]})`,
        fontWeight: weight.regular,
        color: color.mutedForeground,
    },
    // lay the title out as the button does, without its padding
    plain: {
        [icons.size]: icon.base,
        display: "inline-flex",
        alignItems: "center",
        gap: space[2],
        fontWeight: weight.regular,
        color: color.mutedForeground,
    },
});

/** The properties of an object's type. */
export interface ObjectTypeLinkProperties {
    /** The type. */
    readonly object: ObjectType;
    /** The StyleX styles applied after its own. */
    readonly xstyle?: style.Styles;
}

/** Render a type's icon and title, linked to its list where the frame's view has one. */
export function ObjectTypeLink(properties: ObjectTypeLinkProperties): JSX.Element {
    // find the list in the view around
    const view = useContext(FrameContext);
    const listing = () => {
        const route = view?.listing(properties.object);

        return view === null || route === undefined ? undefined : { view, route };
    };

    return (
        <span {...style.attrs(text.xs, styles.type, properties.xstyle)}>
            <Show
                when={listing()}
                fallback={
                    <span {...style.attrs(styles.plain)}>
                        <ObjectTypeTitle object={properties.object} />
                    </span>
                }
            >
                {(found) => (
                    <ListingLink {...found()}>
                        <ObjectTypeTitle object={properties.object} />
                    </ListingLink>
                )}
            </Show>
        </span>
    );
}

/** Render a button opening a route that lists a type. */
function ListingLink(properties: {
    /** The view of the route. */
    readonly view: View;
    /** The route. */
    readonly route: Route;
    /** What the button shows. */
    readonly children: JSX.Element;
}): JSX.Element {
    const link = useLink(untrack(() => properties.view));

    return (
        <Button
            variant="ghost"
            size="sm"
            xstyle={[text.xs, styles.link]}
            render={(attributes) => (
                <a {...attributes} {...link({ route: properties.route, parameters: {} })} />
            )}
        >
            {properties.children}
        </Button>
    );
}

/** Render a type's icon and its title for one object. */
function ObjectTypeTitle(properties: Pick<ObjectTypeLinkProperties, "object">): JSX.Element {
    const locale = useLocale();

    return (
        <>
            <Show when={properties.object.declared.icon}>{(name) => <Icon icon={name()} />}</Show>
            {locale().capitalize(locale().render(properties.object.declared.title, { count: 1 }))}
        </>
    );
}
