import type { IconName } from "@destack/icon";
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
import type { SwatchName } from "@destack/style";
import { Avatar, AvatarFallback } from "@destack/ui/avatar";
import { color, radius } from "@destack/theme/tokens.stylex";
import { type JSX } from "@destack/view";

/** Draw the rail every app of your space shares, its apps clickable given an open handler. */
export function AppRail<
    App extends { name: string; icon: IconName; color: SwatchName },
>(properties: { open: string; home: App; apps: readonly App[]; onOpen: (app: App) => void }) {
    return (
        <Rail aria-label="Spaces and apps" data-component="AppRail">
            <RailContent>
                {/* Your space under Destack's mark, its apps below it */}
                <RailTile>
                    <RailItem
                        aria-label="Your space"
                        badge={{ count: 3, isUrgent: true }}
                        active={properties.open === properties.home.name}
                        onClick={() => properties.onOpen(properties.home)}
                    >
                        <Mark variant="tile" xstyle={styles.mark} />
                    </RailItem>
                </RailTile>
                <RailList>
                    {properties.apps.map((app) => (
                        <RailItem
                            aria-label={app.name}
                            active={app.name === properties.open}
                            color={app.color}
                            data-component="AppLink"
                            onClick={() => properties.onOpen(app)}
                        >
                            <Icon icon={app.icon} />
                        </RailItem>
                    ))}
                </RailList>

                {/* Adding an app */}
                <RailAction aria-label="Add an app">
                    <Icon icon="plus" />
                </RailAction>
            </RailContent>

            {/* Your account */}
            <RailFooter>
                <RailTile>
                    <RailItem aria-label="Account">
                        <Avatar size="lg" shape="square" color="yellow">
                            <AvatarFallback>
                                <Icon icon="sheep" />
                            </AvatarFallback>
                        </Avatar>
                    </RailItem>
                </RailTile>
            </RailFooter>
        </Rail>
    );
}

/** Draw a page's header: where you are as a trail, the page's views, then its actions. */
export function AppHeader(properties: {
    trail: readonly JSX.Element[];
    tabs?: JSX.Element;
    children?: JSX.Element;
}) {
    return (
        <Header data-component="PageHeader">
            <Icon icon="panel-left" xstyle={styles.quiet} />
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
            {properties.tabs}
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
    quiet: {
        color: color.mutedForeground,
        flexShrink: 0,
    },
});
