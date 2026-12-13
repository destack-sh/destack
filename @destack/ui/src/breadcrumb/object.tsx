import type { ObjectType } from "@destack/object";
import type { schema } from "@destack/schema";
import { ObjectReference } from "@destack/sync";
import { type JSX, Show, useContext, useLink, useLocale, useObject } from "@destack/view";
import type { View } from "@destack/view/declare";
import { ObjectTitle } from "../avatar/index.ts";
import {
    OverflowContext,
    OverflowMenu,
    OverflowMenuContent,
    OverflowMenuTrigger,
} from "../overflow/index.ts";
import { BreadcrumbItem, BreadcrumbLink, BreadcrumbSeparator } from "./breadcrumb.tsx";

/** The properties of the steps before an object. */
export interface ObjectTrailProperties<State extends schema.Object> {
    /** The view whose screens the trail links to. */
    readonly view: View<State>;
    /** The object the steps lead to. */
    readonly reference: ObjectReference;
}

/** Render the steps before an object in a breadcrumb: its parents, else its type's list. */
export function ObjectTrail<State extends schema.Object>(
    properties: ObjectTrailProperties<State>,
): JSX.Element {
    // follow the object to read its type and its parent, none for a type without parents
    const found = useObject(() => properties.reference);
    const parent = () => {
        const object = found();
        const given = object?.type.parent === undefined ? null : object.row["parent"];

        return given === null || given === undefined ? null : ObjectReference.parse(given);
    };

    return (
        <Show when={found()}>
            {(object) => (
                <Show
                    when={parent()}
                    fallback={
                        <>
                            <ObjectTrailListing view={properties.view} type={object().type} />
                            <ObjectTrailMenu />
                        </>
                    }
                >
                    {(shown) => (
                        <>
                            <ObjectTrail view={properties.view} reference={shown()} />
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

/** Render a link to the screen listing a type's objects, nothing where the view lists none. */
function ObjectTrailListing<State extends schema.Object>(properties: {
    /** The view whose screens the trail links to. */
    readonly view: View<State>;
    /** The type. */
    readonly type: ObjectType;
}): JSX.Element {
    const locale = useLocale();
    const link = useLink(properties.view);

    return (
        <Show when={properties.view.listing(properties.type)}>
            {(screen) => (
                <>
                    <BreadcrumbItem>
                        <BreadcrumbLink {...link({ screen: screen(), parameters: {} })}>
                            {locale().render(properties.type.declared.title, { count: 2 })}
                        </BreadcrumbLink>
                    </BreadcrumbItem>
                    <BreadcrumbSeparator />
                </>
            )}
        </Show>
    );
}

/** Render a link to the screen showing an object, its title alone where the view shows none. */
function ObjectTrailLink<State extends schema.Object>(
    properties: ObjectTrailProperties<State>,
): JSX.Element {
    // follow the object to find the screen showing its type, and the parameter taking it
    const link = useLink(properties.view);
    const found = useObject(() => properties.reference);
    const to = () => {
        // take the object's screen and the parameter taking it
        const object = found();
        const screen = object === undefined ? undefined : properties.view.showing(object.type);
        const name = object === undefined ? undefined : screen?.parameter(object.type);

        return screen === undefined || name === undefined
            ? undefined
            : { screen, parameters: { [name]: properties.reference } };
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
