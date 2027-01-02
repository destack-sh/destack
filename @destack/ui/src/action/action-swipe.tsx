import type { Clock } from "@destack/environment";
import { Action } from "@destack/object";
import { DeclarationReference } from "@destack/package/declare";
import * as style from "@destack/style";
import { text } from "@destack/theme/text";
import { color, space, swatch, weight } from "@destack/theme/tokens.stylex";
import {
    type Accessor,
    type ActionRegistry,
    createSignal,
    type JSX,
    type MenuEntry,
    type Setter,
    Show,
    untrack,
    useActions,
    useEnvironment,
    useLocale,
} from "@destack/view";
import { Icon } from "../icon/index.ts";
import { Swipe } from "../interaction/index.ts";
import type { Side } from "../position/index.ts";
import { mergeProperties } from "../render/index.ts";

/** The distance a finger travels before a row follows it, past a wavering tap, in pixels. */
const DISTANCE = 12;

/** The styles of a swiped row and the action beside it. */
const styles = style.create({
    // leave the row's vertical movement to the list's scrolling
    row: {
        position: "relative",
        touchAction: "pan-y pinch-zoom",
    },
    action: {
        position: "absolute",
        insetBlock: 0,
        inlineSize: "100%",
        display: "flex",
        alignItems: "center",
        gap: space[2],
        paddingInline: space[4],
        backgroundColor: color.muted,
        color: color.mutedForeground,
        fontWeight: weight.medium,
        whiteSpace: "nowrap",
    },
    // stand before the row, or after it
    before: {
        right: "100%",
        justifyContent: "flex-end",
    },
    after: {
        left: "100%",
        justifyContent: "flex-start",
    },
    // fill once letting go runs the action
    ready: {
        backgroundColor: swatch.accentSolid,
        color: swatch.accentLabel,
    },
});

/** An action a swipe may run, with its entry in a menu. */
interface SwipeAction {
    /** The action. */
    readonly action: Action;
    /** The entry a menu lists it as. */
    readonly entry: MenuEntry;
}

/** The actions of a row's two swipes. */
export interface ActionSwipeSides {
    /** The action of a swipe to the right. */
    readonly right: Action;
    /** The action of a swipe to the left. */
    readonly left: Action;
}

/** The actions a finger runs by swiping an object's row, picked from those its menu lists. */
export class ActionSwipe {
    /** The swipe the row follows. */
    readonly #swipe: Swipe;
    /** The page's actions. */
    readonly #actions: ActionRegistry;
    /** The person's language. */
    readonly #locale: ReturnType<typeof useLocale>;
    /** Read the actions on the row. */
    readonly #listed: Accessor<readonly SwipeAction[]>;
    /** Replace the actions on the row. */
    readonly #setListed: Setter<readonly SwipeAction[]>;
    /** The row's own swipe actions, the first two main ones by default. */
    readonly #sides: ActionSwipeSides | undefined;

    /** Create a row's swipe that runs the page's actions. */
    constructor(
        actions: ActionRegistry,
        locale: ReturnType<typeof useLocale>,
        clock: Pick<Clock, "setTimeout" | "clearTimeout">,
        sides?: ActionSwipeSides,
    ) {
        // start without actions
        const [listed, setListed] = createSignal<readonly SwipeAction[]>([], { ownedWrite: true });
        this.#actions = actions;
        this.#locale = locale;
        this.#listed = listed;
        this.#setListed = setListed;
        this.#sides = sides;

        // run the action of the side the row leaves to
        this.#swipe = new Swipe(
            {
                sides: () => ["right", "left"],
                distance: DISTANCE,
                canStart: (event) => event.pointerType === "touch",
                onSwipeEnd: ({ side, target }) => {
                    const run = this.at(side);
                    if (run !== undefined) {
                        actions.start(run.action, target);
                    }
                },
            },
            clock,
        );
    }

    /** The side the row moves to, undefined while it rests. */
    side(): "left" | "right" | undefined {
        const offset = this.#swipe.offset() ?? 0;

        return offset === 0 ? undefined : offset > 0 ? "right" : "left";
    }

    /** Report whether letting go now runs the side's action. */
    isReady(): boolean {
        return this.#swipe.leaving() !== undefined;
    }

    /** Find the action of a swipe. */
    at(side: Side | undefined): SwipeAction | undefined {
        // run nothing for a row that springs back
        if (side !== "left" && side !== "right") {
            return undefined;
        }

        // run the first two main actions on the object itself
        const listed = this.#listed();
        const sides = this.#sides;
        if (sides === undefined) {
            const [left, right] = Action.main(listed.map(({ action }) => action)).filter(
                ({ call }) => call?.target !== undefined && !call.isDeletion,
            );
            const main = side === "left" ? left : right;

            return listed.find(({ action }) => action === main);
        }

        // run the row's own actions
        const key = DeclarationReference.key(sides[side].reference);

        return listed.find(
            ({ action, entry }) =>
                DeclarationReference.key(action.reference) === key && entry.state.kind === "run",
        );
    }

    /** Read the handlers and state the row spreads. */
    attributes() {
        const read = {
            onPointerDown: (event: PointerEvent & { readonly currentTarget: HTMLElement }) => {
                if (event.pointerType === "touch") {
                    this.#read(event.currentTarget).catch(reportError);
                }
            },
        };

        return mergeProperties(read, this.#swipe.attributes());
    }

    /** Read the styles that move the row, which rests where its side runs nothing. */
    style(): style.Styles {
        return [styles.row, this.at(this.side()) === undefined ? undefined : this.#swipe.style()];
    }

    /** Read the actions on the row, as its menu does. */
    async #read(row: Element): Promise<void> {
        const found = await this.#actions.on(row);
        const listed = found.flatMap((action) => {
            const entry = untrack(() => this.#actions.entry(action, row, this.#locale(), {}));

            return entry === undefined ? [] : [{ action, entry }];
        });
        this.#setListed(listed);
    }
}

/** Create the swipe of a row. */
export function useActionSwipe(sides?: ActionSwipeSides): ActionSwipe {
    return new ActionSwipe(useActions(), useLocale(), useEnvironment().clock, sides);
}

/** Render the action a swiped row runs, in the room the row leaves. */
export function ActionSwipeMark(properties: {
    /** The row's swipe. */
    readonly swipe: ActionSwipe;
}): JSX.Element {
    const swipe = (): ActionSwipe => properties.swipe;

    return (
        <Show when={swipe().at(swipe().side())}>
            {(listed) => (
                <span
                    aria-hidden="true"
                    data-slot="action-swipe-mark"
                    data-ready={swipe().isReady() ? "" : undefined}
                    {...style.attrs(
                        text.sm,
                        styles.action,
                        swipe().side() === "right" ? styles.before : styles.after,
                        swipe().isReady() && styles.ready,
                    )}
                >
                    <Show when={listed().entry.icon}>{(icon) => <Icon icon={icon()} />}</Show>
                    {listed().entry.title}
                </span>
            )}
        </Show>
    );
}
