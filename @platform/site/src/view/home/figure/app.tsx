import { Emblem } from "@destack/ui/emblem";
import { Icon } from "@destack/ui/icon";
import {
    Breadcrumb,
    BreadcrumbItem,
    BreadcrumbList,
    BreadcrumbPage,
    BreadcrumbSeparator,
} from "@destack/ui/breadcrumb";
import { Header } from "@destack/ui/header";
import {
    Rail,
    RailAction,
    RailContent,
    RailFooter,
    RailItem,
    RailList,
    RailTile,
} from "@destack/ui/rail";
import { Mark } from "@destack/ui/mark";
import * as style from "@destack/style";
import { color, radius } from "@destack/theme/tokens.stylex";
import { type JSX, useLocale } from "@destack/view";
import { t } from "@destack/locale";
import type { App } from "../../demo/app";
import { windows } from "../../demo/window.stylex";
import { Portrait } from "./portrait";

/** Draw the rail every app of your space shares, its apps clickable given an open handler. */
export function AppRail(properties: {
    open: string;
    unread: number;
    home: App;
    apps: readonly App[];
    settings: App;
    onOpen: (app: App) => void;
}) {
    const locale = useLocale();

    return (
        <Rail aria-label={locale().render(t.context("label")`Apps`)} data-component="AppRail">
            <RailContent>
                {/* Your space under Destack's mark, its apps below it */}
                <RailTile>
                    <RailItem
                        aria-label={locale().render(properties.home.title)}
                        active={properties.open === properties.home.name}
                        onClick={() => properties.onOpen(properties.home)}
                    >
                        <Mark variant="tile" xstyle={styles.mark} />
                    </RailItem>
                </RailTile>
                <RailList data-note="apps-rail">
                    {properties.apps.map((app) => (
                        <RailItem
                            data-app={app.name}
                            aria-label={locale().render(app.title)}
                            badge={
                                app.name === "Mail" && properties.unread > 0
                                    ? { count: properties.unread, isUrgent: false }
                                    : undefined
                            }
                            active={app.name === properties.open}
                            color={app.color}
                            data-component="AppLink"
                            onClick={() => properties.onOpen(app)}
                        >
                            <Emblem icon={app.icon} />
                        </RailItem>
                    ))}
                </RailList>

                {/* Adding an app */}
                <RailAction aria-label={locale().render(t.context("action")`Add an app`)}>
                    <Icon icon="plus" />
                </RailAction>
            </RailContent>

            {/* Your settings under your avatar */}
            <RailFooter>
                <RailTile>
                    <RailItem
                        data-app="Settings"
                        aria-label={locale().render(properties.settings.title)}
                        active={properties.open === properties.settings.name}
                        onClick={() => properties.onOpen(properties.settings)}
                    >
                        <Portrait size="lg" shape="square" />
                    </RailItem>
                </RailTile>
            </RailFooter>
        </Rail>
    );
}

/** Draw a page's header: the way back and on, where you are as a trail, then its actions. */
export function AppHeader(properties: { trail: readonly JSX.Element[]; children?: JSX.Element }) {
    return (
        <Header data-component="PageHeader">
            <span {...style.attrs(styles.quiet, styles.history)}>
                <Icon icon="arrow-left" />
                <Icon icon="arrow-right" />
            </span>
            <Breadcrumb data-component="PageTitle">
                <BreadcrumbList>
                    {properties.trail.map((step, index, trail) =>
                        index < trail.length - 1 ? (
                            <>
                                <BreadcrumbItem>{step}</BreadcrumbItem>
                                <BreadcrumbSeparator />
                            </>
                        ) : (
                            <BreadcrumbItem>
                                <BreadcrumbPage>{step}</BreadcrumbPage>
                            </BreadcrumbItem>
                        ),
                    )}
                </BreadcrumbList>
            </Breadcrumb>
            <span {...style.attrs(styles.actions)}>{properties.children}</span>
        </Header>
    );
}

/** The app shell styles. */
const styles = style.create({
    // fill the space's tile with the mark, rounded as the rail's tiles
    mark: {
        inlineSize: "100%",
        blockSize: "100%",
        borderRadius: radius[5],
    },
    // set the actions at the end
    actions: {
        alignItems: "center",
        display: "flex",
        flexShrink: 0,
        marginInlineStart: "auto",
    },
    history: { display: { default: "flex", [windows.narrow]: "none" }, gap: "0.5rem" },
    quiet: {
        color: color.mutedForeground,
        flexShrink: 0,
    },
});
