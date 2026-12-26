import { RETURN_PARAMETER, UniverseOrigin } from "@destack/account/address";
import type { SourceType } from "@destack/bridge/declare";
import type { StorageArea } from "@destack/environment/browser";
import { DeclarationReference } from "@destack/package/declare";
import { createEffect, createSignal, useEnvironment, useView } from "@destack/view";

/** The time between two checks for a new account, as a person waits for it. */
const LOOK_MILLISECONDS = 2000;

/** The key of a sign-in that left the page, in the storage of the tab. */
const RETURN_KEY = "connection.return";

/** The sign-in that left a page for Home, which the page continues once it is back. */
export const ConnectionReturn = {
    /** Note a source before the page leaves. */
    note(storage: StorageArea, definition: SourceType): void {
        storage.setItem(RETURN_KEY, DeclarationReference.key(definition.reference));
    },

    /** Report whether a source left for a sign-in, once. */
    take(storage: StorageArea, definition: SourceType): boolean {
        const isBack =
            storage.getItem(RETURN_KEY) === DeclarationReference.key(definition.reference);
        if (isBack) {
            storage.removeItem(RETURN_KEY);
        }

        return isBack;
    },
};

/**
 * Sign in to an account at Home, in a window beside the page.
 *
 * Bridges are given by the identifier of their installation.
 * It looks every two seconds while the window is open, and once the person is back.
 */
export function useConnectionRequest(
    definition: SourceType,
    look: (isBack: boolean) => Promise<void>,
    report: (error: unknown) => void,
): {
    /** Report whether the window of a bridge's sign-in is still open. */
    readonly isWaiting: (bridge: string) => boolean;
    /** Report whether the browser refused the window of a bridge's sign-in. */
    readonly isBlocked: (bridge: string) => boolean;
    /** Open the sign-in of a bridge. */
    readonly ask: (bridge: string) => void;
} {
    // look for the account while the window is open
    const view = useView();
    const { clock, navigation, storage } = useEnvironment();
    const [waiting, setWaiting] = createSignal<string>();
    const [blocked, setBlocked] = createSignal<string>();
    const [popup, setPopup] = createSignal<{ readonly window: Window }>();
    createEffect(popup, (opened) => {
        if (opened === undefined) {
            return undefined;
        }

        // tell a failing look once
        let isReported = false;
        const check = (isBack: boolean) =>
            void look(isBack).catch((error: unknown) => {
                if (!isReported) {
                    isReported = true;
                    report(error);
                }
            });

        // look a last time once the window is closed, or left for a page that hides it
        const timer = clock.setInterval(() => {
            const { closed: isClosed } = opened.window;
            if (isClosed) {
                clock.clearInterval(timer);
                setWaiting(undefined);
            }
            check(isClosed);
        }, LOOK_MILLISECONDS);

        // look again whenever the person comes back
        const back = new AbortController();
        window.addEventListener("focus", () => check(true), { signal: back.signal });

        return () => {
            clock.clearInterval(timer);
            back.abort();
        };
    });

    // open Home's page for the bridge and the source
    const ask = (bridge: string) => {
        // address the page
        const { packageId, name } = definition.reference;
        const url = new URL(UniverseOrigin.page("connect"), view().universe);
        const parameters = {
            space: view().space,
            installation: bridge,
            package: packageId,
            source: name,
        };

        // add what it asks for
        for (const [key, value] of Object.entries(parameters)) {
            url.searchParams.set(key, value);
        }

        // wait for the window
        const opened = window.open(url.href, "destack-connect", "popup,width=520,height=720");
        if (opened !== null) {
            setBlocked(undefined);
            setWaiting(bridge);
            setPopup({ window: opened });
        }
        // tell a refused window in a frame, which Home cannot open inside
        else if (window.parent !== window) {
            setBlocked(bridge);
        }
        // go there in this page
        else {
            ConnectionReturn.note(storage.session, definition);
            url.searchParams.set(RETURN_PARAMETER, navigation.currentEntry.url);
            navigation.assign(url.href);
        }
    };

    return {
        isWaiting: (bridge) => waiting() === bridge,
        isBlocked: (bridge) => blocked() === bridge,
        ask,
    };
}
