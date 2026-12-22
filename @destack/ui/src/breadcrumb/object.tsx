import { ObjectAppearance, type ObjectType } from "@destack/object";
import type { schema } from "@destack/schema";
import * as style from "@destack/style";
import { color, space } from "@destack/theme/tokens.stylex";
import { ObjectReference } from "@destack/sync";
import {
    createMemo,
    type JSX,
    Loading,
    Show,
    useContext,
    useLink,
    useLocale,
    useObject,
} from "@destack/view";
import { useApp } from "@destack/view/frame";
import type { View } from "@destack/view/declare";
import { ObjectTitle } from "../avatar/index.ts";
import { Glyph } from "../glyph/index.ts";
import { ObjectTitleInput } from "../object-header/index.ts";
import { icons } from "../icon/icons.stylex.ts";
import {
    OverflowContext,
    OverflowMenu,
    OverflowMenuContent,
    OverflowMenuTrigger,
} from "../overflow/index.ts";
import {
    BreadcrumbItem,
    BreadcrumbLink,
    BreadcrumbPage,
    BreadcrumbSeparator,
} from "./breadcrumb.tsx";

/** The styles of an object's steps. */
const styles = style.create({
    // size the app's glyph as the trail's icons, in the step's color
    glyph: {
        width: "1em",
        height: "1em",
        fontSize: icons.size,
        color: "inherit",
    },
    identifier: {
        color: color.mutedForeground,
        marginInlineEnd: space[1],
    },
});

/** The properties of an object's trail. */
export interface ObjectTrailProperties<State extends schema.Object> {
    /** The view whose routes the trail links to. */
    readonly view: View<State>;
    /** The object the trail leads to. */
    readonly reference: ObjectReference;
}

/** Render an object's trail in a breadcrumb: the steps before it, then its title to rename. */
export function ObjectTrail<State extends schema.Object>(
    properties: ObjectTrailProperties<State>,
): JSX.Element {
    // show the steps all at once, without holding back the view around them
    return (
        <Loading>
            <ObjectTrailSteps view={properties.view} reference={properties.reference} />
        </Loading>
    );
}

/** Render the steps before an object, then its title. */
function ObjectTrailSteps<State extends schema.Object>(
    properties: ObjectTrailProperties<State>,
): JSX.Element {
    // read the identifier of a numbered type, such as TSK-12
    const found = useObject(() => properties.reference);
    const identifier = () => {
        const object = found();

        return object !== undefined && object.type.isIdentified
            ? ObjectAppearance.identifier(object.type, object.row)
            : undefined;
    };

    return (
        <>
            <ObjectTrailParents view={properties.view} reference={properties.reference} />
            <BreadcrumbItem>
                <BreadcrumbPage>
                    <Show when={identifier()}>
                        {(shown) => <span {...style.attrs(styles.identifier)}>{shown()}</span>}
                    </Show>
                    {/* Title: an input once the object is read */}
                    <Show
                        when={found()}
                        fallback={<ObjectTitle reference={properties.reference} />}
                    >
                        {(object) => <ObjectTitleInput object={object().type} row={object().row} />}
                    </Show>
                </BreadcrumbPage>
            </BreadcrumbItem>
        </>
    );
}

/** Render the steps before an object: its parents, else the app and its type's list. */
function ObjectTrailParents<State extends schema.Object>(
    properties: ObjectTrailProperties<State>,
): JSX.Element {
    // follow the object to read its type and its parent, none for a type without parents
    const found = useObject(() => properties.reference);
    const parent = createMemo(
        () => {
            const object = found();
            const given = object?.type.parent === undefined ? null : object.row["parent"];

            return given === null || given === undefined ? null : ObjectReference.parse(given);
        },
        { equals: (one, other) => ObjectReference.isSame(one ?? undefined, other ?? undefined) },
    );

    return (
        <Show when={found()}>
            {(object) => (
                <Show
                    when={parent()}
                    fallback={
                        <>
                            <ObjectTrailApp view={properties.view} />
                            <ObjectTrailListing view={properties.view} type={object().type} />
                            <ObjectTrailMenu />
                        </>
                    }
                >
                    {(shown) => (
                        <>
                            <ObjectTrailParents view={properties.view} reference={shown()} />
                            <ObjectTrailLink view={properties.view} reference={shown()} />
                        </>
                    )}
                </Show>
            )}
        </Show>
    );
}

/** Render the menu of the steps a trail hides, inside an overflow line only. */
function ObjectTrailMenu(): JSX.Element {
    // show the menu only inside an overflow line
    const isLine = useContext(OverflowContext) !== null;

    return (
        <Show when={isLine}>
            <BreadcrumbItem>
                <OverflowMenu>
                    <OverflowMenuTrigger isIconOnly size="sm" />
                    <OverflowMenuContent />
                </OverflowMenu>
            </BreadcrumbItem>
            <BreadcrumbSeparator />
        </Show>
    );
}

/** Render a link to the app's start, as the person sees the app, nothing while unknown. */
function ObjectTrailApp<State extends schema.Object>(properties: {
    /** The view whose start the step links to. */
    readonly view: View<State>;
}): JSX.Element {
    const app = useApp();
    const link = useLink(properties.view);

    return (
        <Show when={app()}>
            {(shown) => {
                // show the app's icon and title, linked to its start where it has one
                const label = (
                    <>
                        <Glyph glyph={shown().icon} xstyle={styles.glyph} />
                        {shown().title}
                    </>
                );

                return (
                    <>
                        <BreadcrumbItem>
                            <Show when={properties.view.start()} fallback={<span>{label}</span>}>
                                {(start) => (
                                    <BreadcrumbLink {...link({ route: start(), parameters: {} })}>
                                        {label}
                                    </BreadcrumbLink>
                                )}
                            </Show>
                        </BreadcrumbItem>
                        <BreadcrumbSeparator />
                    </>
                );
            }}
        </Show>
    );
}

/** Render a link to the route listing a type's objects, unless the app's step links there. */
function ObjectTrailListing<State extends schema.Object>(properties: {
    /** The view whose routes the trail links to. */
    readonly view: View<State>;
    /** The type. */
    readonly type: ObjectType;
}): JSX.Element {
    // link the listing, leaving out the view's start where the app's step links there already
    const locale = useLocale();
    const link = useLink(properties.view);
    const app = useApp();
    const listing = () => {
        const route = properties.view.listing(properties.type);

        return app() !== null && route === properties.view.start() ? undefined : route;
    };

    return (
        <Show when={listing()}>
            {(route) => (
                <>
                    <BreadcrumbItem>
                        <BreadcrumbLink {...link({ route: route(), parameters: {} })}>
                            {locale().capitalize(
                                locale().render(properties.type.declared.title, { count: 2 }),
                            )}
                        </BreadcrumbLink>
                    </BreadcrumbItem>
                    <BreadcrumbSeparator />
                </>
            )}
        </Show>
    );
}

/** Render a link to the route showing an object, its title alone where the view shows none. */
function ObjectTrailLink<State extends schema.Object>(
    properties: ObjectTrailProperties<State>,
): JSX.Element {
    // follow the object to find the route showing its type, and the parameter taking it
    const link = useLink(properties.view);
    const found = useObject(() => properties.reference);
    const to = () => {
        // take the object's route and the parameter taking it
        const object = found();
        const route = object === undefined ? undefined : properties.view.showing(object.type);
        const name = object === undefined ? undefined : route?.parameter(object.type);

        return route === undefined || name === undefined
            ? undefined
            : { route, parameters: { [name]: properties.reference } };
    };

    return (
        <>
            <BreadcrumbItem>
                <Show
                    when={to()}
                    fallback={
                        <span>
                            <ObjectTitle reference={properties.reference} />
                        </span>
                    }
                >
                    {(destination) => (
                        <BreadcrumbLink {...link(destination())}>
                            <ObjectTitle reference={properties.reference} />
                        </BreadcrumbLink>
                    )}
                </Show>
            </BreadcrumbItem>
            <BreadcrumbSeparator />
        </>
    );
}
