import { t } from "@destack/locale";
import { present, Uuid } from "@destack/schema";
import {
    type JSX,
    onCleanup,
    palette,
    Show,
    untrack,
    useActions,
    useEnvironment,
    useLocale,
    useView,
} from "@destack/view";
import { ObjectPath } from "@destack/view/declare";
import { Frame, FrameElement, type FrameEntry } from "@destack/view/frame";
import { type PaletteOpening, PaletteOverlay, usePalette } from "@destack/view/palette";
import { CommandDialogContent, commandFrame } from "../command/index.ts";
import { Dialog } from "../dialog/index.ts";

/** Show the space's command palette over the page in a command dialog, opened by its action. */
export function PaletteDialog(): JSX.Element {
    // open the palette on its action until the dialog goes
    const overlay = usePalette();
    const actions = useActions();
    onCleanup(actions.handle(palette, { run: (event) => overlay.open(event.element) }));

    // show the palette in a command dialog while open, closing it with the dialog
    const locale = useLocale();
    const title = () => locale().render(t.context("title")`Command palette`);

    return (
        <Dialog
            open={overlay.opening() !== null}
            onOpenChange={(isOpen) => void (isOpen || overlay.close())}
        >
            <CommandDialogContent title={title()}>
                <Show when={overlay.opening()} keyed>
                    {(opening) => <PaletteWindow opening={opening} title={title()} />}
                </Show>
            </CommandDialogContent>
        </Dialog>
    );
}

/** Frame the palette view of the space's Home over where the person opened it. */
function PaletteWindow(properties: {
    /** Where the palette opened. */
    readonly opening: PaletteOpening;
    /** The palette's title. */
    readonly title: string;
}): JSX.Element {
    // address the palette view over the page's location and at the asked action
    const overlay = usePalette();
    const actions = useActions();
    const environment = useEnvironment();
    const view = useView();
    const { focus } = properties.opening;
    const address = PaletteOverlay.address(
        untrack(view).address,
        environment.navigation.currentEntry.url,
        properties.opening,
    );
    // keep the palette's own history, as a shell keeps an app's: its entries and the one shown
    const first = { path: "/", key: Uuid.v4(environment.random), state: null };
    let entries: Omit<FrameEntry, "index" | "type">[] = [first];
    let index = 0;
    const show = (type: FrameEntry["type"]) => {
        const shown = present(entries[index], "the palette's shown entry");
        frame.show({ ...shown, index, type });
    };

    // answer the palette: run the page's actions and keys where it opened, open objects, and close
    const frame: Frame = new Frame({
        navigate: (path, history, state) => {
            // push a new entry past the shown one, else replace the shown one under its key
            if (history === "push") {
                const pushed = { path, key: Uuid.v4(environment.random), state };
                entries = [...entries.slice(0, index + 1), pushed];
                index += 1;
            } else {
                const { key } = present(entries[index], "the palette's shown entry");
                entries = entries.with(index, { path, key, state });
            }
            show(history);
        },
        traverse: (delta) => {
            // move by the delta within the history, refusing a move past its ends
            const next = index + delta;
            if (next < 0 || next >= entries.length) {
                throw new RangeError(`the palette has no entry ${String(delta)} steps away`);
            }
            index = next;
            show("traverse");
        },
        open: (object) => {
            overlay.close();
            environment.navigation.navigate(ObjectPath.of(object));
        },
        run: (keybinding) => {
            const nearest = actions.nearest(focus);
            const bound = present(nearest.find(keybinding.action), "the keybinding's action");
            nearest.start(bound, focus, keybinding.input);
        },
        blur: (direction) => frame.focus(direction === "forward" ? "first" : "last"),
        prompt: async (question) => await actions.ask(question),
        read: () => overlay.read(focus),
        start: (reference) => overlay.start(reference, focus),
        close: () => overlay.close(),
    });

    return (
        <FrameElement
            address={address}
            category="command"
            title={properties.title}
            frame={frame}
            xstyle={commandFrame.window}
        />
    );
}
