import * as style from "@destack/style";
import { text } from "@destack/theme/text";
import {
    createContext,
    For,
    type JSX,
    Match,
    omit,
    Outlet,
    PanelOutlet,
    useContext,
    useLink,
    useLocale,
    useSetting,
    Show,
    Switch,
} from "@destack/view";
import { useHost } from "@destack/view/frame";
import type { ObjectReference } from "@destack/sync";
import { color } from "@destack/theme/tokens.stylex";
import type { View } from "@destack/view/declare";
import type { PanelRegion } from "@destack/package/manifest";
import { present } from "@destack/schema";
import { sidebar } from "@destack/view/setting";
import { ActionDialog, ActionMenu, ShortcutDialog, ShortcutHint } from "../action/index.ts";
import { Header, type HeaderElementProperties, HeaderTitle } from "../header/index.ts";
import {
    Sidebar,
    SidebarInset,
    SidebarProvider,
    SidebarRail,
    SidebarTrigger,
} from "../sidebar/index.ts";
import { ObjectLinkContext } from "../object-chip/index.ts";
import { Toaster } from "../toast/index.ts";

/** The styles of a frame's parts. */
const styles = style.create({
    // fill a panel's own frame with its content
    panel: {
        display: "flex",
        flexDirection: "column",
        flexGrow: 1,
        blockSize: "100dvh",
        overflow: "hidden",
        backgroundColor: color.sidebar,
        color: color.foreground,
    },
    // stack the screen and its bottom panels in a column
    column: {
        display: "flex",
        flexDirection: "column",
        flexGrow: 1,
        minHeight: 0,
    },
    // set the screen beside its end panels
    row: {
        display: "flex",
        flexGrow: 1,
        minHeight: 0,
    },
    // let the screen take the room its panels leave
    main: {
        display: "flex",
        flexDirection: "column",
        flexGrow: 1,
        minWidth: 0,
    },
});

/** The view a frame shows, absent outside a frame. */
const FrameContext = createContext<View | undefined>(undefined);

/** The properties of a frame. */
export interface FrameProperties {
    /** The view whose screens and panels the frame shows. */
    readonly view: View;
    /** The app's own dialogs, beside the screens and panels. */
    readonly children?: JSX.Element;
}

/**
 * Render an app's frame: the panel its shell opens, else its screens, with the dialogs of actions.
 *
 * Outside a shell, the frame lays out the view's panels around its screens itself.
 */
export function Frame(properties: FrameProperties): JSX.Element {
    // store the sidebar's state as the person leaves it on this device
    const [layout, store] = useSetting(sidebar);

    // show what the host opens, the same on the server and in the browser
    const host = useHost();
    const panel = host?.panel ?? null;

    // link objects to their pages: the view's own screen, else Home's at the host, none without either
    const link = useLink(properties.view);
    const linkObject = (reference: ObjectReference) =>
        host === null && properties.view.destination(reference) === undefined
            ? undefined
            : link(reference);

    return (
        <FrameContext value={properties.view}>
            <ObjectLinkContext value={linkObject}>
                <Toaster>
                    <SidebarProvider
                        scroll="inset"
                        open={layout().isOpen}
                        onOpenChange={(isOpen) => void store({ ...layout(), isOpen }, "device")}
                        width={layout().width ?? undefined}
                        onWidthCommit={(width) => void store({ ...layout(), width }, "device")}
                    >
                        <Switch>
                            {/* The panel the shell opens */}
                            <Match when={panel !== null}>
                                <div {...style.attrs(text.sm, styles.panel)}>
                                    <PanelOutlet
                                        view={properties.view}
                                        name={present(panel, "the host's panel")}
                                    />
                                </div>
                            </Match>

                            {/* The screens of the shell's tab */}
                            <Match when={host !== null}>
                                <FrameScreens view={properties.view} />
                            </Match>

                            {/* The panels around the screens, outside a shell */}
                            <Match when={host === null}>
                                <FrameLayout view={properties.view} />
                            </Match>
                        </Switch>
                        {properties.children}
                    </SidebarProvider>

                    {/* Dialogs of actions, which a panel leaves to the shell */}
                    <Show when={panel === null}>
                        <ActionDialog />
                    </Show>
                    <ActionMenu />
                    <ShortcutDialog />
                    <ShortcutHint />
                </Toaster>
            </ObjectLinkContext>
        </FrameContext>
    );
}

/** Render the view's screen for the address, inset beside the sidebar. */
function FrameScreens(properties: { readonly view: View }): JSX.Element {
    return (
        <SidebarInset>
            <div {...style.attrs(text.sm, styles.column)}>
                <Outlet view={properties.view} />
            </div>
        </SidebarInset>
    );
}

/** Render the view's panels around its screens: start in the sidebar, end beside, bottom below. */
function FrameLayout(properties: { readonly view: View }): JSX.Element {
    // group the panels by their region
    const locale = useLocale();
    const placed = (region: PanelRegion) =>
        properties.view.panels.filter((panel) => panel.region === region);

    return (
        <>
            {/* Start panels, under the view's title */}
            <Show when={placed("start").length > 0}>
                <Sidebar collapsible="offcanvas">
                    <Header>
                        <HeaderTitle>{locale().render(properties.view.title)}</HeaderTitle>
                    </Header>
                    <For each={placed("start")}>
                        {(panel) => <PanelOutlet view={properties.view} name={panel.name} />}
                    </For>
                    <SidebarRail />
                </Sidebar>
            </Show>

            {/* The screen, its end panels beside it and its bottom panels below */}
            <SidebarInset>
                <div {...style.attrs(text.sm, styles.column)}>
                    <div {...style.attrs(styles.row)}>
                        <div {...style.attrs(styles.main)}>
                            <Outlet view={properties.view} />
                        </div>
                        <For each={placed("end")}>
                            {(panel) => <PanelOutlet view={properties.view} name={panel.name} />}
                        </For>
                    </div>
                    <For each={placed("bottom")}>
                        {(panel) => <PanelOutlet view={properties.view} name={panel.name} />}
                    </For>
                </div>
            </SidebarInset>
        </>
    );
}

/** Render the header atop a screen in a frame: the sidebar's toggle, then where the person is. */
export function FrameHeader(properties: HeaderElementProperties): JSX.Element {
    // toggle the sidebar outside a shell, where the frame lays out the start panels itself
    const view = useFrame();
    const isLaidOut = useHost() === null && view.panels.some(({ region }) => region === "start");

    return (
        <Header {...omit(properties, "children")}>
            <Show when={isLaidOut}>
                <SidebarTrigger />
            </Show>
            {properties.children}
        </Header>
    );
}

/** Read the view of the nearest frame. */
function useFrame(): View {
    const view = useContext(FrameContext);
    if (view === undefined) {
        throw new TypeError("a frame's part needs a frame around it");
    }

    return view;
}
