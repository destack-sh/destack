import { t } from "@destack/locale";
import { present } from "@destack/schema";
import * as style from "@destack/style";
import { surfaces } from "@destack/theme/surface.stylex";
import { swatches } from "@destack/theme/swatch";
import { text } from "@destack/theme/text";
import { swatch } from "@destack/theme/tokens.stylex";
import { Icon } from "@destack/ui/icon";
import { Mark } from "@destack/ui/mark";
import { Shell, ShellBar, ShellBarItem, useShell } from "@destack/ui/shell";
import {
    ActionRegistry,
    ActionRegistryContext,
    createSignal,
    createUniqueId,
    type JSX,
    PageWindow,
    PageWindowContext,
    Show,
    useEnvironment,
    useLocale,
    usePageWindow,
} from "@destack/view";
import { ShellLayout } from "@destack/view/frame/layout";
import { AppRail } from "../home/figure/app";
import { browserStyles } from "../home/figure/browser";
import { Cast } from "../home/figure/cast";
import { Portrait } from "../home/figure/portrait";
import { TrafficLights } from "../layout/window";
import { type App, appOf, apps, ownApps, home, SAMPLE, settings } from "./app";
import { Schedule } from "./calendar";
import { Canvases } from "./canvas";
import { Contacts } from "./contacts";
import { Create } from "./create";
import { useDemo } from "./demo";
import { Home } from "./home";
import { NOTICE_COUNT } from "./inbox";
import { Mail } from "./mail";
import { Books } from "./books";
import { Cookbook } from "./cookbook";
import { Finance } from "./finance";
import { TimeTracker } from "./time";
import { Workouts } from "./workouts";
import { Pages } from "./pages";
import { Search } from "./search";
import { Settings } from "./settings";
import { StatusBar } from "./status";
import { Tasks } from "./tasks";

/** The radius of a phone's screen: its corners less the bezel of 7px. */
const SCREEN_RADIUS = "37px";

/** The sizes of the sidebar and the inspector in the smaller window, in pixels. */
const SIZES = { start: 184, end: 236 } as const;

/** The view of each app, by its name. */
const VIEWS: Readonly<Record<string, () => JSX.Element>> = {
    Home,
    Pages,
    Tasks,
    Time: TimeTracker,
    Workouts,
    Books,
    Finance,
    Cookbook,
    Mail,
    Calendar: Schedule,
    Canvas: Canvases,
    Contacts,
    Settings,
};

/** Draw your space in a window: a tab of a browser, or the desktop app. */
export function SpaceWindow() {
    // read the form
    const demo = useDemo();
    const isDesktop = () => demo().form() === "desktop";

    // open the sheets of a phone inside its bezel
    const { size } = usePageWindow();
    const anchor = `--window-${createUniqueId().replaceAll(/[^\w-]/gu, "")}`;
    const pageWindow = new PageWindow(size, () => 0, { anchor, radius: SCREEN_RADIUS });

    return (
        <Cast xstyle={browserStyles.cast}>
            <div
                data-component="Browser"
                {...style.attrs(browserStyles.browser, browserStyles.phone)}
            >
                {/* Screen that sheets rise in */}
                <span {...style.attributes([browserStyles.screen], { "anchor-name": anchor })} />

                {/* Status bar on a phone, over the address of an app on its own domain */}
                <div {...style.attrs(text.sm, browserStyles.status)}>
                    <StatusBar device="phone" xstyle={browserStyles.clock} />
                    <Show when={demo().isStandalone()}>
                        <span {...style.attrs(browserStyles.site)}>
                            <Icon icon="lock" size={12} />
                            <span data-note="address" {...style.attrs(browserStyles.host)}>
                                {demo().host()}
                            </span>
                        </span>
                    </Show>
                </div>

                {/* Tabs and address of a browser, or the buttons of the desktop app */}
                <Show when={isDesktop()} fallback={<BrowserBars />}>
                    <span {...style.attrs(browserStyles.lights)}>
                        <TrafficLights />
                    </span>
                </Show>

                {/* Page */}
                <div
                    data-component="SitePage"
                    {...style.attrs(browserStyles.viewport, isDesktop() && browserStyles.native)}
                >
                    <PageWindowContext value={pageWindow}>
                        <Space />
                        <Search />
                        <Create />
                    </PageWindowContext>
                </div>
            </div>
        </Cast>
    );
}

/** Draw the bars of a browser: its tabs, then the address of the app shown. */
function BrowserBars() {
    // title the tab by the object open in its app, and the address by the app
    const demo = useDemo();
    const locale = useLocale();
    const app = () => appOf(demo().app());
    const title = () => {
        // read the object open
        const id = demo().opened();
        const object = id === undefined ? undefined : demo().space.find(id);
        const own = locale().render(app().title);

        return object === undefined ? own : `${object.title} · ${own}`;
    };

    return (
        <div data-component="Toolbar" {...style.attrs(browserStyles.bars)}>
            {/* Tabs */}
            <div {...style.attrs(browserStyles.tabs)}>
                <TrafficLights />
                <span {...style.attrs(browserStyles.tab)}>
                    <TabIcon app={app()} />
                    <span {...style.attrs(browserStyles.name)}>{title()}</span>
                    <Icon icon="x" size={12} />
                </span>
                <Icon icon="plus" size={14} />
            </div>

            {/* Address */}
            <div {...style.attrs(browserStyles.toolbar)}>
                <span {...style.attrs(browserStyles.tools)}>
                    <Icon icon="arrow-left" />
                    <Icon icon="arrow-right" />
                    <Icon icon="rotate-cw" />
                </span>
                <span data-component="AddressBar" {...style.attrs(browserStyles.omnibox)}>
                    <Icon icon="lock" size={12} />
                    <span {...style.attrs(browserStyles.url)}>
                        <span data-note="address">
                            <span {...style.attrs(browserStyles.host)}>{demo().host()}</span>
                            {demo().path()}
                        </span>
                    </span>
                    <Icon icon="star" />
                </span>
                <span {...style.attrs(browserStyles.tools)}>
                    <Portrait size="sm" />
                    <Icon icon="ellipsis-vertical" />
                </span>
            </div>
        </div>
    );
}

/** Draw an app's favicon as Home does: its icon on its tile, with a dot for new notices. */
function TabIcon(properties: { readonly app: App }) {
    return (
        <Show
            when={properties.app !== home}
            fallback={<Mark variant="tile" xstyle={browserStyles.favicon} />}
        >
            <span
                data-favicon={properties.app.name}
                {...style.attrs(
                    browserStyles.favicon,
                    styles.favicon(
                        swatches[properties.app.color].solid,
                        swatches[properties.app.color].label,
                    ),
                )}
            >
                <Icon icon={properties.app.icon} size={12} xstyle={styles.glyph} />
                <Show when={NOTICE_COUNT > 0}>
                    <span {...style.attrs(styles.dot)} />
                </Show>
            </span>
        </Show>
    );
}

/** Draw your space as Home frames it: its rail beside the app shown. */
export function Space() {
    // read the app shown
    const demo = useDemo();

    // arrange the shell's regions as the visitor folds and resizes them
    const [shell, setShell] = createSignal<ShellLayout>({
        ...ShellLayout.of(),
        sizes: SIZES,
    });

    // register the figure's actions apart from the page's
    const actions = new ActionRegistry({ environment: useEnvironment() });

    return (
        <ActionRegistryContext value={actions}>
            <Shell layout={shell()} onLayoutChange={setShell} place={demo().app()}>
                {/* Space and its apps, none around an app on its own domain */}
                <Show when={!demo().isStandalone()}>
                    <AppRail
                        open={demo().app()}
                        unread={
                            demo()
                                .space.emails.all()
                                .filter(({ isUnread }) => isUnread).length
                        }
                        home={home}
                        apps={apps}
                        ownApps={ownApps}
                        settings={settings}
                        onOpen={(app) => demo().show(app.name)}
                        onAdd={() => demo().show(SAMPLE)}
                    />
                </Show>

                {/* App shown */}
                <Show when={demo().app()} keyed>
                    {(name) => {
                        const AppView = present(VIEWS[name], "the view of an app");

                        return <AppView />;
                    }}
                </Show>

                {/* Bar of a phone */}
                <SpaceBar />
            </Shell>
        </ActionRegistryContext>
    );
}

/** Draw the bar of a phone: the rail of apps, your Home and your settings. */
function SpaceBar() {
    // open the rail from the bar
    const demo = useDemo();
    const shell = useShell();
    const locale = useLocale();

    return (
        <ShellBar aria-label={locale().render(t.context("label")`Bar`)}>
            <ShellBarItem
                aria-label={locale().render(t.context("title")`Apps`)}
                onClick={() => shell.toggle("start")}
            >
                <span data-note="apps-bar" {...style.attrs(styles.mark)}>
                    <Icon icon="layout-grid" />
                </span>
            </ShellBarItem>
            <ShellBarItem
                aria-label={locale().render(t.context("action")`Search`)}
                onClick={() => demo().find("")}
            >
                <Icon icon="search" />
            </ShellBarItem>
            {(demo().isStandalone() ? [] : [home, settings]).map((app) => (
                <ShellBarItem
                    aria-label={locale().render(app.title)}
                    active={demo().app() === app.name}
                    onClick={() => demo().show(app.name)}
                >
                    <span data-bar={app.name} {...style.attrs(styles.mark)}>
                        <Icon icon={app.icon} />
                    </span>
                </ShellBarItem>
            ))}
        </ShellBar>
    );
}

/** The styles of the bar. */
const styles = style.create({
    mark: { display: "inline-flex" },
    favicon: (fill: string, ink: string) => ({
        alignItems: "center",
        backgroundColor: fill,
        color: ink,
        display: "inline-flex",
        justifyContent: "center",
        position: "relative",
    }),
    // stroke the glyph as the real favicon does
    glyph: { strokeWidth: "1.25px" },
    dot: {
        backgroundColor: swatch.accentSolid,
        blockSize: "5px",
        borderRadius: "999px",
        boxShadow: `0 0 0 1px ${surfaces.ground}`,
        inlineSize: "5px",
        insetBlockStart: "-1px",
        insetInlineEnd: "-1px",
        position: "absolute",
    },
});
