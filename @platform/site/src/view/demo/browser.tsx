import { t } from "@destack/locale";
import { present } from "@destack/schema";
import * as style from "@destack/style";
import { Icon } from "@destack/ui/icon";
import { Shell, ShellBar, ShellBarItem, useShell } from "@destack/ui/shell";
import {
    ActionRegistry,
    ActionRegistryContext,
    createSignal,
    type JSX,
    Show,
    useEnvironment,
    useLocale,
} from "@destack/view";
import { ShellLayout } from "@destack/view/frame/layout";
import { AppRail } from "../home/figure/app";
import { browserStyles } from "../home/figure/browser";
import { Cast } from "../home/figure/cast";
import { Portrait } from "../home/figure/portrait";
import { TrafficLights } from "../layout/window";
import { appOf, apps, home, settings } from "./app";
import { Calendar } from "./calendar";
import { Drawing } from "./canvas";
import { Contacts } from "./contacts";
import { Create } from "./create";
import { useDemo } from "./demo";
import { Home } from "./home";
import { Mail } from "./mail";
import { Observatory } from "./observatory";
import { Pages } from "./pages";
import { Search } from "./search";
import { Settings } from "./settings";
import { Tasks } from "./tasks";

/** The sizes of the sidebar and the inspector in the smaller window, in pixels. */
const SIZES = { start: 184, end: 236 } as const;

/** The view of each app, by its name. */
const VIEWS: Readonly<Record<string, () => JSX.Element>> = {
    Home,
    Pages,
    Tasks,
    Observatory,
    Mail,
    Calendar,
    Canvas: Drawing,
    Contacts,
    Settings,
};

/** Draw your space in a browser: its rail of apps beside the app shown. */
export function SpaceBrowser() {
    const demo = useDemo();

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
                            <span data-note="address">
                                <span {...style.attrs(browserStyles.host)}>destack.space</span>
                                <span {...style.attrs(browserStyles.path)}>
                                    /@florian{appOf(demo().app()).path}
                                </span>
                            </span>
                        </span>
                        <Icon icon="star" />
                    </span>
                    <span {...style.attrs(browserStyles.tools)}>
                        <span {...style.attrs(browserStyles.desktopOnly)}>
                            <Portrait size="sm" />
                        </span>
                        <Icon icon="ellipsis-vertical" />
                    </span>
                </div>

                {/* page */}
                <div data-component="SitePage" {...style.attrs(browserStyles.viewport)}>
                    <Space />
                    <Search />
                    <Create />
                </div>
            </div>
        </Cast>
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
                {/* Space and its apps */}
                <AppRail
                    open={demo().app()}
                    unread={
                        demo()
                            .space.emails.all()
                            .filter(({ isUnread }) => isUnread).length
                    }
                    home={home}
                    apps={apps}
                    settings={settings}
                    onOpen={(app) => demo().show(app.name)}
                />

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
            {[home, settings].map((app) => (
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
});
