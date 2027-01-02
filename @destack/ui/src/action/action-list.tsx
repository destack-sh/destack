import { Action } from "@destack/object";
import { isSameList } from "@destack/schema";
import {
    type Accessor,
    createEffect,
    createMemo,
    createSignal,
    For,
    type JSX,
    untrack,
    useActions,
} from "@destack/view";
import { ActionButton } from "./action-button.tsx";

/** The element whose actions to follow. */
export interface ListedActionsPlace {
    /** The element, null before the mount. */
    readonly element: Element | null;
    /** The object the actions depend on. */
    readonly row: unknown;
}

/** Follow the actions a person may run where an element stands. */
export function useListedActions(place: Accessor<ListedActionsPlace>): Accessor<readonly Action[]> {
    // start without any
    const actions = useActions();
    const [listed, setListed] = createSignal<readonly Action[]>([], { ownedWrite: true });

    // read them again for another element or object
    createEffect(place, ({ element }) => {
        // ignore an older answer
        let isLast = true;
        if (element !== null) {
            void untrack(() => actions.on(element)).then(
                (found) => isLast && setListed(found),
                reportError,
            );
        }

        return () => {
            isLast = false;
        };
    });

    return listed;
}

/** The properties of an object's main actions. */
export interface ObjectActionsProperties extends ListedActionsPlace {
    /** The most actions shown, every main one by default. */
    readonly limit?: number;
    /** Render one action, an icon button by default. */
    readonly children?: ((action: Action) => JSX.Element) | undefined;
}

/** Follow the main actions on the object of an element. */
export function useObjectActions(properties: ObjectActionsProperties): Accessor<readonly Action[]> {
    const listed = useListedActions(() => ({
        element: properties.element,
        row: properties.row,
    }));

    return createMemo(() => Action.main(listed()).slice(0, properties.limit), {
        equals: isSameList,
    });
}

/** Render the main actions on an object. */
export function ObjectActions(properties: ObjectActionsProperties): JSX.Element {
    const main = useObjectActions(properties);

    return <ActionList actions={main()}>{properties.children}</ActionList>;
}

/** Render some actions in order. */
export function ActionList(properties: {
    /** The actions. */
    readonly actions: readonly Action[];
    /** Render one action, an icon button by default. */
    readonly children?: ((action: Action) => JSX.Element) | undefined;
}): JSX.Element {
    return (
        <For each={properties.actions}>
            {(action) =>
                properties.children?.(action) ?? (
                    <ActionButton action={action} variant="ghost" size="sm" isIconOnly />
                )
            }
        </For>
    );
}
