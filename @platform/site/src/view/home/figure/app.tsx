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
    RailGroup,
    RailGroupContent,
    RailGroupMark,
    RailGroupTrigger,
    RailItem,
    RailTile,
} from "@destack/ui/rail";
import { Mark } from "@destack/ui/mark";
import type { Hue } from "@destack/style";
import * as style from "@destack/style";
import { color, radius } from "@destack/theme/tokens.stylex";
import { createEffect, createSignal, type JSX, useLocale } from "@destack/view";
import { type Message, t } from "@destack/locale";
import type { App } from "../../demo/app";
import { windows } from "../../demo/window.stylex";
import { Portrait } from "./portrait";

/** Draw the rail every app of your space shares, its apps clickable given an open handler. */
export function AppRail(properties: {
    open: string;
    unread: number;
    home: App;
    apps: readonly App[];
    ownApps: readonly App[];
    settings: App;
    onOpen: (app: App) => void;
    onAdd: () => void;
}) {
    // tell whether one of your own apps is open
    const locale = useLocale();
    const isOwn = () => properties.ownApps.some(({ name }) => name === properties.open);

    return (
        <Rail aria-label={locale().render(t.context("label")`Apps`)} data-component="AppRail">
            <RailContent>
                {/* Your space under Destack's mark, its apps below it */}
                <RailTile>
                    <RailItem
                        data-app={properties.home.name}
                        aria-label={locale().render(properties.home.title)}
                        active={properties.open === properties.home.name}
                        onClick={() => properties.onOpen(properties.home)}
                    >
                        <Mark variant="tile" xstyle={styles.mark} />
                    </RailItem>
                </RailTile>
                {/* The standard apps and your own, each in a folder */}
                <AppFolder
                    title={t.context("title")`Standard apps`}
                    note="standard-apps"
                    color="orange"
                    apps={properties.apps}
                    open={properties.open}
                    unread={properties.unread}
                    isOpen={!isOwn()}
                    onOpen={properties.onOpen}
                />
                <AppFolder
                    title={t.context("title")`Your apps`}
                    note="own-apps"
                    color="green"
                    apps={properties.ownApps}
                    open={properties.open}
                    unread={0}
                    isOpen={isOwn()}
                    onOpen={properties.onOpen}
                />

                {/* Adding an app */}
                <RailAction
                    aria-label={locale().render(t.context("action")`Add app`)}
                    onClick={() => properties.onAdd()}
                >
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

/** Draw apps in a folder of the rail, open at first as given, then by its tile. */
function AppFolder(properties: {
    title: Message;
    note: string;
    color: Hue;
    apps: readonly App[];
    open: string;
    unread: number;
    isOpen: boolean;
    onOpen: (app: App) => void;
}) {
    // forget the reader's choice once another folder is in use
    const locale = useLocale();
    const [isToggled, setToggled] = createSignal<boolean | undefined>(undefined);
    const isOpen = () => isToggled() ?? properties.isOpen;
    createEffect(
        () => properties.isOpen,
        () => {
            setToggled(undefined);
        },
    );

    return (
        <RailGroup data-note={properties.note} isOpen={isOpen()} color={properties.color}>
            <RailGroupTrigger
                aria-label={locale().render(properties.title)}
                onClick={() => setToggled(!isOpen())}
            >
                {properties.apps.slice(0, 4).map((app) => (
                    <RailGroupMark color={app.color}>
                        <Emblem icon={app.icon} />
                    </RailGroupMark>
                ))}
            </RailGroupTrigger>
            <RailGroupContent>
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
            </RailGroupContent>
        </RailGroup>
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
