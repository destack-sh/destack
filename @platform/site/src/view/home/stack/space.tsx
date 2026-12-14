import type { IconName } from "@destack/icon";
import { present } from "@destack/schema";
import * as style from "@destack/style";
import { Button } from "@destack/ui/button";
import { Icon } from "@destack/ui/icon";
import {
    Pane,
    type PaneChange,
    PaneContent,
    PaneGroup,
    PaneLayout,
    PaneTab,
    PaneTabLink,
    PaneTabs,
    PaneTabsList,
} from "@destack/ui/pane";
import { Shell, ShellContent } from "@destack/ui/shell";
import { ShellLayout } from "@destack/view/frame/layout";
import { StatusBar, StatusBarGroup, StatusBarItem } from "@destack/ui/status-bar";
import { TabsClose, TabsTitle } from "@destack/ui/tabs";
import { createEffect, createSignal, type JSX, untrack } from "@destack/view";
import { AppRail } from "../figure/app";
import { browserStyles } from "../figure/browser";
import { TrafficLights } from "../../layout/window";
import { Cast } from "../figure/cast";
import { Glyph } from "../figure/glyph";
import { Calendar, Chat, Mail, Pages, Piano, Tasks } from "./apps";

/** An app of your space: its name, icon, address and view. */
export type App = {
    /** The app's name. */
    name: string;
    /** The app's icon on the rail. */
    icon: IconName;
    /** The address of its page in your space. */
    path: string;
    /** The app's view, told whether your agent changed it. */
    view: (properties: { isChanged: boolean }) => JSX.Element;
};

/** The apps open as tabs before you open another. */
const OPENED = ["Pages", "Tasks"] as const;

/** The apps of your space, in the order the rail and the tabs show them. */
export const apps: readonly App[] = [
    {
        name: "Pages",
        icon: "app/pages",
        path: "/pages/welcome",
        view: Pages,
    },
    {
        name: "Tasks",
        icon: "app/tasks",
        path: "/tasks",
        view: Tasks,
    },
    {
        name: "Mail",
        icon: "app/mail",
        path: "/mail",
        view: Mail,
    },
    {
        name: "Chat",
        icon: "app/chat",
        path: "/chat/move-in",
        view: Chat,
    },
    {
        name: "Calendar",
        icon: "app/calendar",
        path: "/calendar",
        view: Calendar,
    },
    {
        name: "Piano",
        icon: "app/piano",
        path: "/piano",
        view: Piano,
    },
];

/** Return an app by its name. */
export function appOf(name: string): App {
    return present(
        apps.find((app) => app.name === name),
        `app ${name}`,
    );
}

/** Draw your space in a browser: its rail of apps beside the app shown. */
export function SpaceBrowser(properties: {
    shown: App;
    isChanged: boolean;
    onShow: (app: App) => void;
}) {
    return (
        <Cast>
            <div data-component="Browser" {...style.attrs(browserStyles.browser)}>
                {/* address */}
                <div data-component="Toolbar" {...style.attrs(browserStyles.toolbar)}>
                    <TrafficLights />
                    <span {...style.attrs(browserStyles.tools, browserStyles.desktopOnly)}>
                        <Glyph name="back" />
                        <Glyph name="forward" />
                        <Glyph name="reload" />
                    </span>
                    <span data-component="AddressBar" {...style.attrs(browserStyles.omnibox)}>
                        <Glyph name="lock" size={12} />
                        <span {...style.attrs(browserStyles.url)}>
                            <span {...style.attrs(browserStyles.host)}>destack.app</span>
                            <span {...style.attrs(browserStyles.path)}>
                                /@florian{properties.shown.path}
                            </span>
                        </span>
                        <Glyph name="star" />
                    </span>
                    <span {...style.attrs(browserStyles.tools)}>
                        <span {...style.attrs(browserStyles.profile, browserStyles.desktopOnly)}>
                            F
                        </span>
                        <Glyph name="menu" />
                    </span>
                </div>

                {/* page */}
                <div data-component="SitePage" {...style.attrs(browserStyles.viewport)}>
                    <Space
                        shown={properties.shown}
                        isChanged={properties.isChanged}
                        onShow={properties.onShow}
                    />
                </div>
            </div>
        </Cast>
    );
}

/** Draw your space as Home frames it: its rail, its apps in tabs, and its status bar. */
export function Space(properties: { shown: App; isChanged: boolean; onShow: (app: App) => void }) {
    // open the shown app as a tab, selecting it when open already
    const [layout, setLayout] = createSignal(
        PaneLayout.open(
            PaneLayout.of([...OPENED]),
            untrack(() => properties.shown.name),
        ),
    );
    createEffect(
        () => properties.shown.name,
        (name) => {
            setLayout((all) => PaneLayout.open(all, name));
        },
    );

    // show the app of the tab selected
    const select = (change: PaneChange) => {
        // apply the change and follow the active pane's selected tab
        const next = PaneLayout.apply(layout(), change);
        setLayout(next);
        const selected = PaneLayout.selected(PaneLayout.active(next));
        if (selected !== undefined && selected.value !== properties.shown.name) {
            properties.onShow(appOf(selected.value));
        }
    };

    // arrange the shell's regions as the visitor folds and resizes them
    const [shell, setShell] = createSignal(ShellLayout.of());

    return (
        <Shell layout={shell()} onLayoutChange={setShell}>
            {/* Space and its apps */}
            <AppRail open={properties.shown.name} apps={apps} onOpen={properties.onShow} />

            {/* Open apps, each in its tab */}
            <ShellContent xstyle={styles.content}>
                <PaneGroup
                    layout={layout()}
                    onLayoutChange={select}
                    label={(item) => item.value}
                    content={(item) => {
                        const View = appOf(item().value).view;

                        return <View isChanged={properties.isChanged} />;
                    }}
                    xstyle={styles.panes}
                >
                    {() => <SpacePane />}
                </PaneGroup>
            </ShellContent>

            {/* The space's status */}
            <StatusBar>
                <StatusBarGroup>
                    <StatusBarItem priority={100}>
                        <Icon icon="cloud" />
                        Synced
                    </StatusBarItem>
                </StatusBarGroup>
            </StatusBar>
        </Shell>
    );
}

/** Draw a pane of your space: its tabs and a new tab's button over the app its tab shows. */
function SpacePane() {
    return (
        <Pane>
            {/* Tabs, then a new one */}
            <PaneTabs>
                <PaneTabsList sizing="fixed">
                    {(item) => (
                        <PaneTab item={item()}>
                            <PaneTabLink item={item()}>
                                <Icon icon={appOf(item().value).icon} />
                                <TabsTitle>{item().value}</TabsTitle>
                            </PaneTabLink>
                            <TabsClose />
                        </PaneTab>
                    )}
                </PaneTabsList>
                <Button variant="ghost" size="sm" aria-label="New tab">
                    <Icon icon="plus" />
                </Button>
            </PaneTabs>

            {/* The app its tab shows */}
            <PaneContent />
        </Pane>
    );
}

/** The space styles. */
const styles = style.create({
    panes: {
        flexGrow: 1,
        minBlockSize: 0,
    },
    // fade the app off its pane's bottom edge, over the status bar
    content: {
        maskImage: "linear-gradient(to bottom, black calc(100% - 1rem), transparent)",
        // fade on the app's own layer, so the mask is never redrawn as the app scrolls
        willChange: "transform",
    },
});
