import type { IconName } from "@destack/icon";
import { present } from "@destack/schema";
import * as style from "@destack/style";
import type { Hue } from "@destack/style";
import { color, radius, space } from "@destack/theme/tokens.stylex";
import { Button } from "@destack/ui/button";
import { Icon } from "@destack/ui/icon";
import {
    Pane,
    PaneContent,
    PaneGroup,
    PaneTab,
    PaneTabLink,
    PaneTabs,
    PaneTabsList,
} from "@destack/ui/pane";
import { Shell, ShellContent } from "@destack/ui/shell";
import { ShellLayout } from "@destack/view/frame/layout";
import { type PaneChange, PaneLayout } from "@destack/view/frame/pane";
import { TabsClose, TabsTitle } from "@destack/ui/tabs";
import { Cluster } from "@destack/ui/cluster";
import {
    Item,
    ItemContent,
    ItemDescription,
    ItemGroup,
    ItemMedia,
    ItemTitle,
} from "@destack/ui/item";
import { Section, SectionHeader, SectionTitle } from "@destack/ui/section";
import { createEffect, createSignal, type JSX, untrack } from "@destack/view";
import { AppRail } from "../figure/app";
import { browserStyles } from "../figure/browser";
import { TrafficLights } from "../../layout/window";
import { Cast } from "../figure/cast";
import { Calendar, Chat, Mail, Pages, Piano, Tasks, View } from "./apps";
import { messages, useStory } from "./story";

/** An app of your space: its name, icon, address and view. */
export type App = {
    /** The app's name. */
    name: string;
    /** The app's icon on the rail. */
    icon: IconName;
    /** The hue its tile on the rail fills with. */
    color: Hue;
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
        color: "orange",
        path: "/pages/welcome",
        view: Pages,
    },
    {
        name: "Tasks",
        icon: "app/tasks",
        color: "blue",
        path: "/tasks",
        view: Tasks,
    },
    {
        name: "Mail",
        icon: "app/mail",
        color: "blue",
        path: "/mail",
        view: Mail,
    },
    {
        name: "Chat",
        icon: "app/chat",
        color: "green",
        path: "/chat/move-in",
        view: Chat,
    },
    {
        name: "Calendar",
        icon: "app/calendar",
        color: "red",
        path: "/calendar",
        view: Calendar,
    },
    {
        name: "Piano",
        icon: "app/piano",
        color: "pink",
        path: "/piano",
        view: Piano,
    },
];

/** Your space's Home, which the mark on the rail opens. */
export const home: App = {
    name: "Home",
    icon: "app/home",
    color: "orange",
    path: "",
    view: Home,
};

/** Return an app by its name, Home included. */
export function appOf(name: string): App {
    return present(
        [home, ...apps].find((app) => app.name === name),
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
                        <Icon icon="arrow-left" />
                        <Icon icon="arrow-right" />
                        <Icon icon="rotate-cw" />
                    </span>
                    <span data-component="AddressBar" {...style.attrs(browserStyles.omnibox)}>
                        <Icon icon="lock" size={12} />
                        <span {...style.attrs(browserStyles.url)}>
                            <span {...style.attrs(browserStyles.host)}>destack.app</span>
                            <span {...style.attrs(browserStyles.path)}>
                                /@florian{properties.shown.path}
                            </span>
                        </span>
                        <Icon icon="star" />
                    </span>
                    <span {...style.attrs(browserStyles.tools)}>
                        <span {...style.attrs(browserStyles.profile, browserStyles.desktopOnly)}>
                            F
                        </span>
                        <Icon icon="ellipsis-vertical" />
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

/** Draw your space as Home frames it: its rail and its apps in tabs. */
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
            <AppRail
                open={properties.shown.name}
                home={home}
                apps={apps}
                onOpen={properties.onShow}
            />

            {/* Open apps, each in its tab */}
            <ShellContent xstyle={styles.content}>
                <PaneGroup
                    layout={layout()}
                    onLayoutChange={select}
                    label={(item) => item.value}
                    icon={(item) => appOf(item.value).icon}
                    content={(item) => {
                        const AppView = appOf(item().value).view;

                        return <AppView isChanged={properties.isChanged} />;
                    }}
                    xstyle={styles.panes}
                >
                    {() => <SpacePane />}
                </PaneGroup>
            </ShellContent>
        </Shell>
    );
}

/** Draw a pane of your space: its tabs and a new tab's button over the app its tab shows. */
function SpacePane() {
    return (
        <Pane>
            {/* Tabs, then a new one */}
            <PaneTabs>
                <PaneTabsList>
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

/** Draw your space's Home: its apps, then what needs you. */
function Home() {
    // read what needs you: your open tasks, then your agent's last message
    const story = useStory();
    const assigned = () =>
        story().tasks.filter(([, , state, owner]) => owner === "F" && state !== "done");
    const mention = present(
        messages.findLast(([author]) => author === "Claude"),
        "your agent's last message",
    );

    return (
        <View trail={["Home"]}>
            <div {...style.attrs(styles.home)}>
                {/* Apps */}
                <Section>
                    <SectionHeader>
                        <SectionTitle>Apps</SectionTitle>
                    </SectionHeader>
                    <Cluster space="2" align="start">
                        {apps.map((app) => (
                            <span {...style.attrs(styles.app)}>
                                <span {...style.attrs(styles.tile)}>
                                    <Icon icon={app.icon} size={22} />
                                </span>
                                {app.name}
                            </span>
                        ))}
                    </Cluster>
                </Section>

                {/* Inbox */}
                <Section>
                    <SectionHeader>
                        <SectionTitle>Inbox</SectionTitle>
                    </SectionHeader>
                    <ItemGroup>
                        {assigned().map(([id, title, state]) => (
                            <Item size="sm">
                                <ItemMedia variant="icon">
                                    <Icon icon="app/tasks" />
                                </ItemMedia>
                                <ItemContent>
                                    <ItemTitle>
                                        {id} {title}
                                    </ItemTitle>
                                    <ItemDescription>
                                        {state === "review"
                                            ? "Waiting for your review"
                                            : "Assigned to you"}
                                    </ItemDescription>
                                </ItemContent>
                            </Item>
                        ))}
                        <Item size="sm">
                            <ItemMedia variant="icon">
                                <Icon icon="app/chat" />
                            </ItemMedia>
                            <ItemContent>
                                <ItemTitle>{mention[0]} in #move-in</ItemTitle>
                                <ItemDescription>{mention[2]}</ItemDescription>
                            </ItemContent>
                        </Item>
                    </ItemGroup>
                </Section>
            </div>
        </View>
    );
}

/** The space styles. */
const styles = style.create({
    // lay Home's sections down the page with room around them
    home: {
        display: "flex",
        flexDirection: "column",
        gap: space[5],
        paddingBlock: space[5],
        paddingInline: space[6],
    },
    // stand an app as its tile over its name, as Home's tiles do
    app: {
        alignItems: "center",
        display: "inline-flex",
        flexDirection: "column",
        gap: space[2],
        inlineSize: "4rem",
    },
    // ground an app's icon on a rounded tile
    tile: {
        alignItems: "center",
        backgroundColor: color.selected,
        blockSize: "2.75rem",
        borderRadius: radius[5],
        display: "inline-flex",
        inlineSize: "2.75rem",
        justifyContent: "center",
    },
    panes: {
        flexGrow: 1,
        minBlockSize: 0,
    },
    // fade the app off its pane's bottom edge
    content: {
        maskImage: "linear-gradient(to bottom, black calc(100% - 1rem), transparent)",
        // fade on the app's own layer, so the mask is never redrawn as the app scrolls
        willChange: "transform",
    },
});
