import { RETURN_PARAMETER, UniverseOrigin } from "@destack/account/address";
import type { StorageArea } from "@destack/environment/browser";
import { Failure } from "@destack/error";
import { t } from "@destack/locale";
import type { PackageId } from "@destack/package";
import { DeclarationReference } from "@destack/package/declare";
import {
    createSignal,
    onCleanup,
    useActions,
    useEnvironment,
    useLocale,
    useView,
} from "@destack/view";
import { useShell } from "@destack/view/frame";

/** The time between two checks for a new account, as a person waits for it. */
const LOOK_MILLISECONDS = 2000;

/** The key of a sign-in that left the page, in the storage of the tab. */
const RETURN_KEY = "connection.return";

/** The sign-in that left a page for Home, which the page continues once it is back. */
export const ConnectionReturn = {
    /** Note a source before the page leaves. */
    note(storage: StorageArea, source: DeclarationReference): void {
        storage.setItem(RETURN_KEY, DeclarationReference.key(source));
    },

    /** Report whether a source left for a sign-in, once. */
    take(storage: StorageArea, source: DeclarationReference): boolean {
        const isBack = storage.getItem(RETURN_KEY) === DeclarationReference.key(source);
        if (isBack) {
            storage.removeItem(RETURN_KEY);
        }

        return isBack;
    },
};

/** What a person waits for at a bridge, or what went wrong. */
export interface ConnectionProgress {
    /** What they wait for, absent for nothing. */
    readonly note: string | undefined;
    /** What went wrong, absent for nothing. */
    readonly problem: string | undefined;
}

/** How a person connects bridges to the sources of apps. */
export interface ConnectionRequest {
    /** Sign in to an account of a bridge, true once the person is back in this page. */
    readonly signIn: (bridge: PackageId, source: DeclarationReference) => Promise<boolean>;
    /** Add a bridge that needs no account to the space, true once it runs. */
    readonly add: (bridge: PackageId, source: DeclarationReference) => Promise<boolean>;
    /** Show the progress or failure of a bridge. */
    readonly progress: (bridge: PackageId) => ConnectionProgress;
}

/** The state of the last request. */
interface RequestState extends Partial<ConnectionProgress> {
    /** The bridge. */
    readonly bridge: PackageId;
}

/**
 * Connect bridges through Home: in place, or in a window beside the page for an account.
 *
 * It looks every two seconds while the window is open, and whenever the person comes back.
 */
export function useConnectionRequest(
    look: (isBack: boolean) => Promise<void>,
    report: (error: unknown) => void,
): ConnectionRequest {
    // follow the last request until the page ends
    const actions = useActions();
    const locale = useLocale();
    const shell = useShell();
    const view = useView();
    const { clock, navigation, storage } = useEnvironment();
    const [state, setState] = createSignal<RequestState>();
    let stop: (() => void) | undefined;
    onCleanup(() => stop?.());

    // look for the account until the window closes
    const follow = (opened: Window): Promise<boolean> => {
        // tell a failing look once
        const { promise, resolve } = Promise.withResolvers<boolean>();
        let isReported = false;
        const check = async (isBack: boolean) => {
            try {
                await look(isBack);
            } catch (error) {
                // keep looking after a failure
                if (!isReported) {
                    isReported = true;
                    report(error);
                }
            }
        };

        // look a last time once the window is closed, or left for a page that hides it
        const back = new AbortController();
        const timer = clock.setInterval(() => {
            const { closed: isClosed } = opened;
            if (isClosed) {
                end(true);
                setState(undefined);
            }
            check(isClosed).catch(report);
        }, LOOK_MILLISECONDS);
        window.addEventListener("focus", () => void check(true), { signal: back.signal });

        // end with the window or the next request
        const end = (isBack: boolean) => {
            clock.clearInterval(timer);
            back.abort();
            resolve(isBack);
        };
        stop = () => end(false);

        return promise;
    };

    // open Home's page for the bridge and the source
    const signIn = async (bridge: PackageId, source: DeclarationReference) => {
        // address the page
        const url = new URL(UniverseOrigin.page("connect"), view().universe);
        const parameters = {
            space: view().space,
            bridge,
            package: source.packageId,
            source: source.name,
        };
        for (const [key, value] of Object.entries(parameters)) {
            url.searchParams.set(key, value);
        }

        // wait for the window
        const opened = window.open(url.href, "destack-connect", "popup,width=520,height=720");
        if (opened !== null) {
            stop?.();
            setState({ bridge, note: locale().render(t`Continue in the other window.`) });

            return await follow(opened);
        }
        // tell a refused window in a frame, which Home cannot open inside
        else if (window.parent !== window) {
            setState({ bridge, problem: locale().render(t`Your browser blocked the window.`) });
        }
        // go there in this page
        else {
            ConnectionReturn.note(storage.session, source);
            url.searchParams.set(RETURN_PARAMETER, navigation.currentEntry.url);
            navigation.assign(url.href);
        }

        return false;
    };

    // ask the shell to add the bridge
    const add = async (bridge: PackageId, source: DeclarationReference) => {
        // open Home's page without a shell around the app
        if (shell === null) {
            return await signIn(bridge, source);
        }

        // wait for the bridge to run
        stop?.();
        setState({ bridge, note: locale().render(t.context("label")`Adding…`) });
        try {
            const isAdded = await shell.add(bridge);
            if (isAdded) {
                await look(true);
            }
            setState(undefined);

            return isAdded;
        } catch (error) {
            // tell the refusal where the person asked
            const told = actions.describe(Failure.of(error), []);
            const problem = told.description ?? t`This cannot be added now.`;
            setState({ bridge, problem: locale().render(problem, told.arguments) });

            return false;
        }
    };

    return {
        signIn,
        add,
        progress: (bridge) => {
            const current = state();

            return current?.bridge === bridge
                ? { note: current.note, problem: current.problem }
                : { note: undefined, problem: undefined };
        },
    };
}
