import {
    type Accessor,
    CoverCaptureContext,
    createContext,
    createSignal,
    createEffect,
    isHydrating,
    isServer,
    onSettled,
    untrack,
    useContext,
} from "@destack/view";

/** How far outside the screen an element is near it, about a screen. */
const MARGIN = "800px 0px";

/** Whether what is far from the screen renders too, as while a whole canvas is exported. */
export const NearContext = createContext<Accessor<boolean>>(() => false);

/** Report whether everything renders at once, as on a server and while hydrating its markup. */
export function isRenderedAtOnce(): boolean {
    return isServer || isHydrating();
}

/** Run once an element comes near the screen, at once in a capture or where nothing observes it. */
export function onNear(element: () => Element | undefined, run: () => void): void {
    // look once the element is on the page
    const isCaptured = useContext(CoverCaptureContext) !== null;
    const isWhole = useContext(NearContext);
    const [isMounted, setMounted] = createSignal(false, { ownedWrite: true });
    onSettled(() => void setMounted(true));
    let isRun = false;
    createEffect(
        () => (isMounted() ? { isWhole: isWhole() } : undefined),
        (mounted) => {
            // wait for the element, and run once
            if (mounted === undefined || isRun) {
                return undefined;
            }

            // run at once
            const observed = untrack(element);
            if (
                isCaptured ||
                mounted.isWhole ||
                observed === undefined ||
                typeof IntersectionObserver === "undefined"
            ) {
                isRun = true;
                untrack(run);

                return undefined;
            }

            // run as it comes near
            const observer = new IntersectionObserver(
                (entries) => {
                    if (entries.some((entry) => entry.isIntersecting)) {
                        isRun = true;
                        untrack(run);
                        observer.disconnect();
                    }
                },
                { rootMargin: MARGIN },
            );
            observer.observe(observed);

            return () => observer.disconnect();
        },
    );
}
