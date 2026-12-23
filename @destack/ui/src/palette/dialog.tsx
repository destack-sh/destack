import { t } from "@destack/locale";
import { MemoryNavigation } from "@destack/environment/browser";
import { present } from "@destack/schema";
import {
    createEffect,
    createMemo,
    createSignal,
    type JSX,
    LocationState,
    onCleanup,
    onSettled,
    Show,
    untrack,
    useActions,
    useContext,
    useEnvironment,
    useLocale,
    useView,
    usePrincipals,
} from "@destack/view";
import type * as style from "@destack/style";
import { ViewState } from "@destack/view/declare";
import type { Address } from "@destack/object";
import { Frame, useFramePreload, useFrames } from "@destack/view/frame";
import { FramePane } from "../frame/pane.tsx";
import { Palette, usePalette } from "@destack/view/palette";
import { Timeout } from "@destack/view/primitives/timer";
import { CommandDialogContent, commandFrame } from "../command/index.ts";
import { Dialog } from "../dialog/index.ts";
import { LOADING_DELAY } from "../loader/index.ts";
import { ObjectNavigationContext } from "../object-chip/index.ts";
import { useToast } from "../toast/index.ts";

/** Show the space's command palette over the page in a command dialog, opened by its action. */
export function PaletteDialog(): JSX.Element {
    // open the palette on its action until the dialog goes
    const palette = usePalette();
    onCleanup(palette.handle());

    // load the palette's view once an app shows, before the person opens it
    const preload = useFramePreload();
    const frames = useFrames();
    const view = useView();
    const { navigation } = useEnvironment();
    const isReady = createMemo(() =>
        frames()
            .frames()
            .some((frame) => frame.isShown()),
    );
    const closing = new AbortController();
    onCleanup(() => closing.abort());
    createEffect(isReady, (ready) => {
        // load it until the dialog goes, as an opening palette shares the load
        if (ready) {
            const address = Palette.view(untrack(() => view().address));
            preload(address, closing.signal).catch((error: unknown) => {
                if (!closing.signal.aborted) {
                    ViewState.report(error);
                }
            });
        }
    });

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
            <CommandDialogContent title={title()} isLoading={isLoading()}>
                <Show when={palette.opening()} keyed>
                    {(opening) => (
                        <PaletteWindow
                            address={palette.address(view().address, navigation.currentEntry.url)}
                            focus={opening.focus}
                            title={title()}
                            onClose={() => palette.close()}
                            onLoadingChange={setLoading}
                            xstyle={commandFrame.window}
                        />
                    )}
                </Show>
            </CommandDialogContent>
        </Dialog>
    );
}

/** Render the palette in a page or in its own window. */
export function PaletteWindow(properties: {
    /** The palette's address. */
    readonly address: Address;
    /** The element focused before, null for none. */
    readonly focus: Element | null;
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
    const { focus, address } = untrack(() => ({
        focus: properties.focus,
        address: properties.address,
    }));

    // keep the palette's own history in memory, showing each entry in its frame
    const history = new MemoryNavigation(new URL("/", document.baseURI).href);
    const listening = history.on((change) => {
        const url = new URL(change.entry.url);
        frame.show({
            path: `${url.pathname}${url.search}`,
            key: change.entry.key,
            index: change.entry.index,
            state: LocationState.nullable().parse(change.entry.state ?? null),
            type: change.type,
        });
    });
    onCleanup(() => listening[Symbol.dispose]());

    // answer the palette: run the page's actions and keys where it opened, open objects, and close
    const frame: Frame = new Frame({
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
        run: (action, input) => {
            const running = present(
                actions.around(focus).find((each) => each.find(action) !== undefined),
                `the action ${action.name}`,
            );
            running.start(running.require(action), focus, input);
        },
        blur: (direction) => frame.focus(direction === "forward" ? "first" : "last"),
        prompt: async (question) => await actions.ask(question),
        actions: async () => await palette.actions(focus),
        principals,
        start: (reference) => palette.start(reference, focus),
        toast: (toast, run) => void toaster.receive(toast, run),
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

    // take the focus into the palette as it opens, to its search
    onSettled(() => frame.focus("first"));

    // send early keys to the palette
    onCleanup(palette.follow((text) => frame.type(text)));

    return (
        <FramePane
            address={address}
            category="command"
            title={properties.title}
            frame={frame}
            xstyle={properties.xstyle}
        />
    );
}
