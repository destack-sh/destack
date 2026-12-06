import * as style from "@destack/style";
import { text } from "@destack/theme/text";
import {
    createContext,
    type JSX,
    omit,
    Outlet,
    useContext,
    useLocale,
    useSetting,
} from "@destack/view";
import type { View } from "@destack/view/declare";
import { sidebar } from "@destack/view/setting";
import { ActionDialog, ActionMenu, ShortcutDialog, ShortcutHint } from "../action/index.ts";
import {
    Header,
    HeaderActions,
    type HeaderElementProperties,
    HeaderTitle,
} from "../header/index.ts";
import {
    Sidebar,
    SidebarInset,
    SidebarProvider,
    SidebarRail,
    SidebarTrigger,
} from "../sidebar/index.ts";
import { Toaster } from "../toast/index.ts";

/** The styles of a frame's parts. */
const styles = style.create({
    // stack the screen in a column that scrolls inside
    main: {
        display: "flex",
        flexDirection: "column",
        flexGrow: 1,
        minHeight: 0,
    },
});

/** The view a frame shows, absent outside a frame. */
const FrameContext = createContext<View | undefined>(undefined);

/** The properties of a frame. */
export interface FrameProperties {
    /** The view whose screens the frame shows. */
    readonly view: View;
    /** The sidebar, the main area, and any dialogs of the app's own. */
    readonly children: JSX.Element;
}

/** Render an app's frame: its sidebar as the person leaves it, and the dialogs of actions. */
export function Frame(properties: FrameProperties): JSX.Element {
    // store the sidebar's state as the person leaves it on this device
    const [stored, store] = useSetting(sidebar);
    const layout = () => stored() ?? sidebar.definition.default;

    return (
        <FrameContext value={properties.view}>
            <Toaster>
                <SidebarProvider
                    scroll="inset"
                    open={layout().isOpen}
                    onOpenChange={(isOpen) => void store({ ...layout(), isOpen }, "device")}
                    width={layout().width ?? undefined}
                    onWidthCommit={(width) => void store({ ...layout(), width }, "device")}
                >
                    {properties.children}
                </SidebarProvider>
                <ActionDialog />
                <ActionMenu />
                <ShortcutDialog />
                <ShortcutHint />
            </Toaster>
        </FrameContext>
    );
}

/** The properties of a frame's sidebar. */
export interface FrameSidebarProperties {
    /** The header and the content of the sidebar. */
    readonly children: JSX.Element;
}

/** Render a frame's sidebar beside the main area, hidden off the canvas when closed. */
export function FrameSidebar(properties: FrameSidebarProperties): JSX.Element {
    return (
        <Sidebar collapsible="offcanvas">
            {properties.children}
            <SidebarRail />
        </Sidebar>
    );
}

/** Render a frame's title: the view's own, atop the sidebar, then the actions given. */
export function FrameTitle(properties: HeaderElementProperties): JSX.Element {
    const locale = useLocale();
    const view = useFrame();

    return (
        <Header {...omit(properties, "children")}>
            <HeaderTitle>{locale.render(view.title)}</HeaderTitle>
            <HeaderActions>{properties.children}</HeaderActions>
        </Header>
    );
}

/** Render a frame's main area beside the sidebar: the screen the address shows. */
export function FrameMain(): JSX.Element {
    const view = useFrame();

    return (
        <SidebarInset>
            <div {...style.attrs(text.sm, styles.main)}>
                <Outlet view={view} />
            </div>
        </SidebarInset>
    );
}

/** Render the header atop a screen in a frame: the sidebar's toggle, then where the person is. */
export function FrameHeader(properties: HeaderElementProperties): JSX.Element {
    return (
        <Header {...omit(properties, "children")}>
            <SidebarTrigger />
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
