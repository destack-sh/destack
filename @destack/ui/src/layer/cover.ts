import {
    type Accessor,
    back,
    createEffect,
    onCleanup,
    useActions,
    useEnvironment,
} from "@destack/view";
import { useShell } from "@destack/view/frame";

/** Close what is open on the way back, by the action or the browser, the latest first. */
export function createBack(isOpen: Accessor<boolean>, close: () => void): void {
    // read the page's actions and history
    const actions = useActions();
    const { navigation } = useEnvironment();

    // go back by the action while it is open
    onCleanup(actions.handle(back, { isEnabled: isOpen, run: async () => navigation.goBack() }));

    // take the way back while it is open, after what opened before it
    createEffect(isOpen, (isTaken) => {
        const taking = isTaken ? navigation.onBack(close) : undefined;

        return () => taking?.[Symbol.dispose]();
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
