import { t } from "@destack/locale";
import { MemoryNavigation } from "@destack/environment/browser";
import { ViewPath } from "@destack/package/manifest";
import { present } from "@destack/schema";
import {
    createEffect,
    createMemo,
    createSignal,
    type JSX,
    LOADING_DELAY,
    LocationState,
    onCleanup,
    Show,
    untrack,
    useActions,
    useContext,
    useEnvironment,
    useLocale,
    useMount,
    useView,
    usePrincipals,
} from "@destack/view";
import type * as style from "@destack/style";
import { FOCUS_PARAMETER, ViewAddress } from "@destack/view/declare";
import type { Address } from "@destack/object";
import { ViewError } from "@destack/view/error";
import { Frame, type FrameInstallation, FrameNavigation, useFrames } from "@destack/view/frame";
import { FramePane } from "../frame/pane.tsx";
import { Palette, type PaletteOpening, usePalette } from "@destack/view/palette";
import { requestIdle } from "@destack/view/primitives/scheduled";
import { Timeout } from "@destack/view/primitives/timer";
import { CommandDialogContent, commandFrame } from "../command/index.ts";
import { Dialog, useDialog } from "../dialog/index.ts";
import { ObjectNavigationContext } from "../object-chip/index.ts";
import { useToast } from "../toast/index.ts";

/** How long the page rests before the closed palette loads: 1 s, past its last reads. */
const EARLY_PAUSE = 1000;

/** Home as another app's page shows it: in a frame of its own. */
const FRAMED_HOME: FrameInstallation = { trust: "untrusted", revision: undefined };

/** Show the space's command palette over the page in a command dialog, opened by its action. */
export function PaletteDialog(): JSX.Element {
    // open the palette on its action until the dialog goes
    const palette = usePalette();
    onCleanup(palette.handle());

    // mount the palette in Home once its apps show, elsewhere at its first opening
    const frames = useFrames();
    const view = useView();
    const isHome = useIsHome();
    const isSettled = () => {
        const all = frames().frames();

        return all.length > 0 && all.every((frame) => frame.isShown());
    };
    const [isEarly, setEarly] = createSignal(false, { ownedWrite: true });
    const { clock, display } = useEnvironment();
    createEffect(
        () => isHome() && isSettled() && !isEarly(),
        (isWaiting) => {
            // load it after a pause, in idle time
            if (!isWaiting) {
                return undefined;
            }
            let cancel: (() => void) | undefined;
            const load = () => {
                cancel = requestIdle(() => setEarly(true), undefined, display);
            };
            const pause = clock.setTimeout(load, EARLY_PAUSE);

            return () => {
                clock.clearTimeout(pause);
                cancel?.();
            };
        },
    );
    const isReady = createMemo<boolean>(
        (wasReady) => wasReady === true || palette.opening() !== null || isEarly(),
    );

    // show the palette in a command dialog while open, closing it with the dialog
    const locale = useLocale();
    const title = () => locale().render(t.context("title")`Command palette`);

    // wait for the frame's first render, a slow one with its own indicator
    const [isLoading, setLoading] = createSignal(true, { ownedWrite: true });

    return (
        <Dialog
            open={palette.opening() !== null}
            onOpenChange={(isOpen) => void (isOpen || palette.close())}
        >
            <CommandDialogContent keepMounted title={title()} isLoading={isLoading()}>
                <Show when={isReady()}>
                    <Show when={Palette.view(view().address)} keyed>
                        <PaletteDialogContent title={title()} onLoadingChange={setLoading} />
                    </Show>
                </Show>
            </CommandDialogContent>
        </Dialog>
    );
}

/** Read whether the page is of Home, whose view the palette is. */
function useIsHome(): () => boolean {
    const view = useView();

    return () => {
        const { address, installation } = view();
        const palette = present(ViewAddress.from(Palette.view(address)), "the palette's address");

        return installation.name === palette.installation;
    };
}

/** Render the palette in the dialog, over the page it was opened on. */
function PaletteDialogContent(properties: {
    /** The palette's title. */
    readonly title: string;
    /** Handle the palette starting to load, and showing, failing or taking long. */
    readonly onLoadingChange: (isLoading: boolean) => void;
}): JSX.Element {
    // show the last opening until the dialog leaves the page
    const palette = usePalette();
    const dialog = useDialog();
    const opening = createMemo<PaletteOpening | null>(
        (last) => palette.opening() ?? (dialog.state.isPresent() ? (last ?? null) : null),
    );

    // read the page's address below its view
    const view = useView();
    const mount = useMount();
    const { navigation } = useEnvironment();
    const location = () => {
        // read the path below the view
        const url = new URL(navigation.currentEntry.url);
        const path = ViewPath.relative(mount().context.root, url.pathname);
        url.pathname = present(path, `the path of '${url.pathname}' below the view`);

        return url.href;
    };

    // address the palette over the page
    const address = createMemo(() => {
        const current = opening();

        return current === null
            ? Palette.view(view().address)
            : Palette.address(
                  untrack(() => view().address),
                  untrack(location),
                  current.action,
              );
    });

    return (
        <PaletteWindow
            address={address()}
            opening={opening()}
            title={properties.title}
            onClose={() => palette.close()}
            onLoadingChange={properties.onLoadingChange}
            xstyle={commandFrame.window}
        />
    );
}

/** Render the palette in a page or in its own window. */
export function PaletteWindow(properties: {
    /** The palette's address, whose query says what it opens over. */
    readonly address: Address;
    /** The opening it shows, null for none. */
    readonly opening: PaletteOpening | null;
    /** The palette's title. */
    readonly title: string;
    /** Handle the palette closing. */
    readonly onClose: () => void;
    /** Handle the palette starting to load, and showing, failing or taking long. */
    readonly onLoadingChange?: (isLoading: boolean) => void;
    /** The StyleX styles of the pane. */
    readonly xstyle?: style.Styles;
}): JSX.Element {
    // read the environment and the views
    const palette = usePalette();
    const principals = usePrincipals();
    const actions = useActions();
    const toaster = useToast();
    const navigation = useContext(ObjectNavigationContext);
    const environment = useEnvironment();
    const address = untrack(() => properties.address);
    const focus = () => untrack(() => properties.opening?.focus ?? null);

    // keep the palette's own history in memory, showing each entry in its frame
    const history = new MemoryNavigation(new URL("/", document.baseURI).href);
    const listening = history.on((change) => frame.show(FrameNavigation.entry(change, "/")));
    onCleanup(() => listening[Symbol.dispose]());

    // answer the palette: run the page's actions and keys where it opened, open objects, and close
    const frame: Frame = new Frame({
        isOwn: true,
        path: () => undefined,
        add: async (id) =>
            await Promise.reject(
                ViewError.of(
                    "ACTION_DENIED",
                    `package '${id}' is forbidden: the palette adds none`,
                ),
            ),
        page: null,
        navigate: (path, type, state) =>
            history.navigate(new URL(path, history.currentEntry.url).href, {
                history: type,
                state,
            }),
        update: (key, change) => LocationState.update(history, key, change),
        traverse: (delta) => history.go(delta),
        leave: (url, type) => {
            // close, then leave the page for the URL
            properties.onClose();

            // keep the page in the history for a push
            if (type === "push") {
                environment.navigation.assign(url);
            }
            // replace the page otherwise
            else {
                environment.navigation.replace(url);
            }
        },
        open: (object, placement) => {
            properties.onClose();
            present(navigation, "the page's object navigation").open(object, placement);
        },
        show: (location, placement) => {
            properties.onClose();
            present(navigation, "the page's object navigation").show(location, placement);
        },
        run: (action, input) => palette.start(action, focus(), input),
        send: () =>
            reportError(
                ViewError.of("ACTION_DENIED", "transfer is forbidden: the palette sends nothing"),
            ),
        blur: (direction) => frame.focus(direction === "forward" ? "first" : "last"),
        prompt: async (question) => await actions.ask(question),
        actions: async () => await palette.actions(focus()),
        principals,
        start: (reference) => palette.start(reference, focus()),
        toast: async (toast, signal) => await toaster.receive(toast, signal),
        dismiss: (id) => toaster.dismiss(id),
        close: () => properties.onClose(),
        type: (text) => palette.type(text),
    });

    // report it loading until it shows or fails, or until a person would miss an answer
    const timeout = new Timeout();
    const [isSlow, setSlow] = createSignal(false, { ownedWrite: true });
    timeout.set(() => setSlow(true), LOADING_DELAY);
    createEffect(
        () => !frame.isShown() && frame.failure() === null && !isSlow(),
        (isLoading) => {
            properties.onLoadingChange?.(isLoading);
        },
    );
    onCleanup(() => properties.onLoadingChange?.(true));

    // read each opening's address, a repeated one included
    const shown = () => {
        const { path } = present(ViewAddress.from(properties.address), "the palette's address");
        const { search, searchParams } = new URL(path, document.baseURI);

        return { opening: properties.opening, search, isOver: searchParams.has(FOCUS_PARAMETER) };
    };

    // show it in the frame, and focus the search
    createEffect(shown, ({ search, isOver }, previous) => {
        // close the opening before
        if (isOver && previous?.isOver === true) {
            history.navigate(new URL("/", document.baseURI).href, { history: "replace" });
        }

        // show the next
        if (previous !== undefined) {
            history.navigate(new URL(`/${search}`, document.baseURI).href, { history: "replace" });
        }
        if (isOver) {
            untrack(() => frame.focus("first"));
        }
    });

    // send early keys to the palette
    onCleanup(palette.follow((text) => frame.type(text)));

    // mount the palette in Home, and frame it in another app's page
    const isHome = useIsHome();

    return (
        <FramePane
            address={address}
            category="command"
            {...(isHome() ? {} : { installation: FRAMED_HOME })}
            title={properties.title}
            frame={frame}
            xstyle={properties.xstyle}
        />
    );
}
