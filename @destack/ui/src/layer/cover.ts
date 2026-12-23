import { type Accessor, back, createEffect, useActions, useEnvironment } from "@destack/view";
import { useShell } from "@destack/view/frame";

/** Close what is open on the way back, by the action or the browser, the latest first. */
export function createBack(isOpen: Accessor<boolean>, close: () => void): void {
    const actions = useActions();
    const { navigation } = useEnvironment();
    createEffect(isOpen, (isTaken) => {
        if (!isTaken) {
            return undefined;
        }
        const release = actions.handle(back, { run: async () => close() });
        const taking = navigation.onBack(close);

        return () => {
            release();
            taking[Symbol.dispose]();
        };
    });
}

/** Cover the page while an overlay dims it, which going back closes. */
export function createCover(isCovering: Accessor<boolean>, close: () => void): void {
    // close the latest overlay first on the way back
    createBack(isCovering, close);

    // cover a framed app while the shell shows it
    const shell = useShell();
    createEffect(
        () => isCovering() && shell !== null && shell.lifecycle() !== "hidden",
        (isCovered) => (isCovered ? shell?.cover() : undefined),
    );
}
