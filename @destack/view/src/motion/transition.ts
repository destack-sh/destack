import { createContext, flush } from "solid-js";
import { present } from "@destack/schema";
import { isMotionReduced, readMotionTiming } from "./motion.ts";

/** An element that runs view transitions of its own subtree, as browsers with scoped ones do. */
interface TransitionScope extends Element {
    /** Start a view transition of the element's subtree. */
    readonly startViewTransition: (update: () => Promise<void>) => ViewTransition;
}

/** The attribute that marks an element to morph as itself in a running view transition. */
const MORPH = "data-view-transition-morph";

/** The attribute that gives an element the key of what it shows across view transitions. */
const KEY = "data-view-transition-key";

/** The attribute that gives a keyed element its group's name in a running view transition. */
const GROUP = "data-view-transition-group";

/**
 * The key of what an element shows, which morphs into the element showing it after a change.
 *
 * The last element with a key in document order shows it, as a drag's preview after its source.
 */
export const TransitionKey = {
    /** Read the attributes that key an element, none while the key is absent. */
    of(key: () => string | undefined): { readonly [KEY]: string | undefined } {
        return {
            get [KEY]() {
                return key();
            },
        };
    },
};

/** Run a change as one view transition of a region. */
export type Transition = (update: () => unknown) => void;

/** The region whose parts run their transitions as its one, such as a group of panes. */
export const TransitionContext = createContext<Transition | null>(null);

/**
 * Run a change as a view transition of an element's subtree, at the theme's short timing.
 *
 * The given elements each morph from where they were to where the change puts them,
 * and the element showing a key before the change morphs into the one showing it after.
 * A change whose promise settles later, such as a predicted write, holds the old frame until then.
 * The page transitions where the browser scopes none, or a keyed element is in the top layer.
 * The change runs at once for a person wanting less motion, or a browser without view transitions.
 */
export async function startViewTransition(
    scope: Element,
    update: () => unknown,
    elements: readonly HTMLElement[],
): Promise<void> {
    // change at once where nothing would move
    const document = scope.ownerDocument;
    if (isMotionReduced(scope) || !("startViewTransition" in document)) {
        await update();

        return;
    }

    // name each key shown in scope, unique in the transition, as a scoped one scopes its names
    const before = shownIn(scope);
    const names = new Map(
        [...before.keys()].map((key, index) => [key, `${GROUP}-${String(index)}`]),
    );

    // morph each element as itself and each key as its name for this transition alone,
    //  through rules a render leaves alone, the pictures clipped at their size, as a window's are
    const named = [...names.values()].map(
        (name) =>
            `[${GROUP}="${name}"] { view-transition-name: ${name}; view-transition-class: ${MORPH}; }`,
    );
    const sheet = new CSSStyleSheet();
    sheet.replaceSync(`
        [${MORPH}] { view-transition-name: match-element; view-transition-class: ${MORPH}; }
        ${named.join("\n")}
        ::view-transition-group(*.${MORPH}) { overflow: clip; }
        ::view-transition-old(*.${MORPH}), ::view-transition-new(*.${MORPH}) {
            block-size: 100%; inline-size: 100%; object-fit: none; object-position: 0 0;
        }
    `);
    document.adoptedStyleSheets = [...document.adoptedStyleSheets, sheet];
    for (const element of elements) {
        element.setAttribute(MORPH, "");
    }

    // name the element showing each key before the change
    for (const [key, element] of before) {
        element.setAttribute(GROUP, present(names.get(key), `the name of key '${key}'`));
    }
    let after = new Map<string, HTMLElement>();

    // run the change, rendered once settled, inside the element's own transition, else the page's
    const run = async (): Promise<void> => {
        // render the change
        await update();
        flush();

        // move each key's name to the element showing it after the change, as two never share one
        for (const element of before.values()) {
            element.removeAttribute(GROUP);
        }
        after = shownIn(scope);
        for (const [key, element] of after) {
            const name = names.get(key);
            if (name !== undefined) {
                element.setAttribute(GROUP, name);
            }
        }
    };
    // run it as the page's where a keyed element stands in the top layer, which only the page captures
    const isTopLayer = [...before.values()].some(
        (element) => element.closest(":popover-open") !== null,
    );
    const isScoped = isTransitionScope(scope) && !isTopLayer;
    const root = isScoped ? scope : document.documentElement;
    const transition = isScoped
        ? scope.startViewTransition(run)
        : document.startViewTransition(run);

    // time its animations by the theme once they start, a skipped transition having none
    void transition.ready.then(
        () => {
            const timing = readMotionTiming(scope);
            for (const animation of root.getAnimations({ subtree: true })) {
                const effect = animation.effect;
                if (
                    effect instanceof KeyframeEffect &&
                    effect.target === root &&
                    effect.pseudoElement?.startsWith("::view-transition") === true
                ) {
                    effect.updateTiming(timing);
                }
            }
        },
        () => undefined,
    );

    // skip it at the person's next press or key
    const skip = () => transition.skipTransition();
    const view = present(document.defaultView, "the window of a transition");
    view.addEventListener("pointerdown", skip, { capture: true });
    view.addEventListener("keydown", skip, { capture: true });

    // let the elements and the input go once it ends, a failed change included
    try {
        await transition.finished;
    } finally {
        view.removeEventListener("pointerdown", skip, { capture: true });
        view.removeEventListener("keydown", skip, { capture: true });
        for (const element of [...elements, ...before.values(), ...after.values()]) {
            element.removeAttribute(MORPH);
            element.removeAttribute(GROUP);
        }
        document.adoptedStyleSheets = document.adoptedStyleSheets.filter((each) => each !== sheet);
    }
}

/** Read the element showing each key in scope: the last in document order with it. */
function shownIn(scope: Element): Map<string, HTMLElement> {
    return new Map(
        [...scope.querySelectorAll<HTMLElement>(`[${KEY}]`)].map((element) => [
            present(element.getAttribute(KEY), "a keyed element's key"),
            element,
        ]),
    );
}

/** Report whether an element runs view transitions of its own subtree. */
function isTransitionScope(element: Element): element is TransitionScope {
    return "startViewTransition" in element;
}
