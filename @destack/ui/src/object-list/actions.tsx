import type { Action } from "@destack/object";
import { isSameList } from "@destack/schema";
import * as style from "@destack/style";
import { media } from "@destack/style/media.stylex";
import { color, size, space, stroke } from "@destack/theme/tokens.stylex";
import {
    type Accessor,
    createContext,
    createEffect,
    createMemo,
    createSignal,
    For,
    type JSX,
    Show,
    untrack,
    useActions,
    useContext,
} from "@destack/view";
import { ActionButton } from "../action/index.ts";
import { cellMarker } from "../grid-list/marker.stylex.ts";

/** The most actions a row shows, as wide as its date. */
const ROW_ACTIONS = 3;

/** The width of a small date with its year, such as "12 Sept 2025", as `ObjectListItemLast` has. */
const DATE = "5.25rem";

/** The list width at which values move below the title. */
const STACKED = "@container object-list (width <= 28rem)";

/** The styles of a row's actions. */
const styles = style.create({
    // cover the end of the row inside its focus ring, whose text stays where it is
    actions: {
        position: "absolute",
        insetInlineEnd: stroke.ring,
        insetBlockStart: stroke.ring,
        height: { default: `calc(100% - 2 * ${stroke.ring})`, [STACKED]: size[2] },
        display: { default: "flex", [media.pointerCoarse]: "none" },
        alignItems: "center",
        // cover a date whole, also with fewer actions
        justifyContent: "flex-end",
        minWidth: `calc(${DATE} + ${space.rowInset})`,
        paddingInline: space[1],
        borderRadius: "inherit",
        backgroundColor: color.background,
        // repeat the fill of the row over the ground
        backgroundImage: {
            default: `linear-gradient(${color.hover}, ${color.hover})`,
            [style.when.ancestor(":is([data-selected], [aria-current])", cellMarker)]:
                `linear-gradient(${color.selected}, ${color.selected})`,
        },
        visibility: {
            default: "hidden",
            [style.when.ancestor(":hover", cellMarker)]: "visible",
            [style.when.ancestor(":focus-visible", cellMarker)]: "visible",
        },
    },
});

/** The row that a person points at or focuses, null before. */
export const RowContext = createContext<Accessor<Element | null>>(() => null);

/** Render actions on a row's object over the row's end, while it is pointed at or focused. */
export function ObjectListItemActions(properties: {
    /** The object as the row shows it, whose changes list the actions again. */
    readonly item: unknown;
    /** The names of the actions, in order, of which the first that apply show. */
    readonly names: readonly string[];
}): JSX.Element {
    // read the actions once the person reaches the row, leaving out the answer for an earlier state
    const actions = useActions();
    const row = useContext(RowContext);
    const [listed, setListed] = createSignal<readonly Action[]>([], { ownedWrite: true });
    createEffect(
        () => ({ at: row(), item: properties.item }),
        ({ at }) => {
            let isLast = true;
            if (at !== null) {
                void untrack(() => actions.on(at)).then(
                    (found) => isLast && setListed(found),
                    reportError,
                );
            }

            return () => {
                isLast = false;
            };
        },
    );

    // show those that the caller names
    const shown = createMemo(
        () =>
            properties.names
                .flatMap((name) => listed().find((action) => action.name === name) ?? [])
                .slice(0, ROW_ACTIONS),
        { equals: isSameList },
    );

    return (
        <Show when={shown().length > 0}>
            <span
                data-slot="object-list-item-actions"
                // run an action without opening or dragging the row
                onPointerDown={(event) => event.stopPropagation()}
                onClick={(event) => event.stopPropagation()}
                {...style.attrs(styles.actions)}
            >
                <For each={shown()}>
                    {(action) => (
                        <ActionButton
                            action={action}
                            variant="ghost"
                            size="sm"
                            isIconOnly
                            tabindex={-1}
                        />
                    )}
                </For>
            </span>
        </Show>
    );
}
