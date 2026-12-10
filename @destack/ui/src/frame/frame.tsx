import * as style from "@destack/style";
import { text } from "@destack/theme/text";
import {
    createContext,
    isServer,
    type JSX,
    Match,
    omit,
    Outlet,
    useContext,
    useLink,
    useLocale,
    useLocation,
    useSetting,
    Show,
    Switch,
} from "@destack/view";
import { FrameLocation, useHost, useShell } from "@destack/view/frame";
import { present } from "@destack/schema";
import type { ObjectReference } from "@destack/sync";
import { color } from "@destack/theme/tokens.stylex";
import type { View } from "@destack/view/declare";
import type { ViewCategory } from "@destack/package/manifest";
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
import { ObjectLinkContext } from "../object-chip/index.ts";
import { Toaster } from "../toast/index.ts";

/** The styles of a frame's parts. */
const styles = style.create({
    // fill a sidebar's own frame with its content, across the provider's row
    navigation: {
        display: "flex",
        flexDirection: "column",
        flexGrow: 1,
        blockSize: "100dvh",
        overflow: "hidden",
        backgroundColor: color.sidebar,
        color: color.foreground,
    },
    // stack the screen in a column that scrolls inside
    main: {
        display: "flex",
        flexDirection: "column",
        flexGrow: 1,
        minHeight: 0,
    },
});

/**
 * The parts of a frame a page shows.
 *
 * A shell drawing the view's navigation shows its main area in a tab and its sidebar beside.
 */
export type FramePart = "whole" | "main" | "navigation";

/** The parts of a frame a page shows. */
export const FramePart = {
    /** Read the part a page shows of a view, in a shell opening it in a category or outside one. */
    of(view: View, category: ViewCategory | null): FramePart {
        // show the sidebar alone where the shell opens the view as navigation
        if (category === "navigation") {
            return "navigation";
        }
        // show the main area alone where the shell draws the view's navigation beside it
        else if (category !== null && view.categories.includes("navigation")) {
            return "main";
        }
        // show the whole frame outside a shell or for a view without navigation
        else {
            return "whole";
        }
    },
};

/** The view a frame shows and the part of it the page shows, absent outside a frame. */
const FrameContext = createContext<{ readonly view: View; readonly part: FramePart } | undefined>(
    undefined,
);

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
    const [layout, store] = useSetting(sidebar);

    // show the part of the view its host opens it as, the same on the server and in the browser
    const host = useHost();
    const part = FramePart.of(properties.view, host?.category ?? null);

    // link objects to their pages: the view's own screen, else Home's at the host, none without either
    const link = useLink(properties.view);
    const linkObject = (reference: ObjectReference) =>
        host === null && properties.view.destination(reference) === undefined
            ? undefined
            : link(reference);

    return (
        <FrameContext value={{ view: properties.view, part }}>
            <ObjectLinkContext value={linkObject}>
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
            </ObjectLinkContext>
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
    const { part } = useFrame();

    return (
        <Switch>
            {/* The page's whole content, as the shell's sidebar */}
            <Match when={part === "navigation"}>
                <div {...style.attrs(text.sm, styles.navigation)}>{properties.children}</div>
            </Match>

            {/* Beside the main area */}
            <Match when={part === "whole"}>
                <Sidebar collapsible="offcanvas">
                    {properties.children}
                    <SidebarRail />
                </Sidebar>
            </Match>
        </Switch>
    );
}

/** Render a frame's title: the view's own, atop the sidebar, then the actions given. */
export function FrameTitle(properties: HeaderElementProperties): JSX.Element {
    const locale = useLocale();
    const { view } = useFrame();

    return (
        <Header {...omit(properties, "children")}>
            <HeaderTitle>{locale.render(view.title)}</HeaderTitle>
            <HeaderActions>{properties.children}</HeaderActions>
        </Header>
    );
}

/** Render a frame's main area beside the sidebar: the screen the address shows. */
export function FrameMain(): JSX.Element {
    const { view, part } = useFrame();

    // show no screen as the server's sidebar
    if (part === "navigation" && isServer) {
        return <></>;
    }
    // follow the shell's tab of the view as the browser's sidebar, showing no screen
    else if (part === "navigation") {
        const shell = present(useShell(), "the shell of a frame's navigation");
        const [location, navigate] = useLocation(view);
        shell.follow(
            () => FrameLocation.of(location()),
            (at) => navigate.path(at.path, at.objects, { history: "replace" }),
        );

        return <></>;
    }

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
    const { part } = useFrame();

    return (
        <Header {...omit(properties, "children")}>
            <Show when={part === "whole"}>
                <SidebarTrigger />
            </Show>
            {properties.children}
        </Header>
    );
}

/** Read the view of the nearest frame and the part of it the page shows. */
function useFrame(): { readonly view: View; readonly part: FramePart } {
    const view = useContext(FrameContext);
    if (view === undefined) {
        throw new TypeError("a frame's part needs a frame around it");
    }

    return view;
}
