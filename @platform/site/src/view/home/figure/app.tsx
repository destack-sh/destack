import type { IconDrawing } from "@destack/icon";
import house from "@destack/icon/phosphor/house";
import plus from "@destack/icon/phosphor/plus";
import sidebarSimple from "@destack/icon/phosphor/sidebar-simple";
import { Icon } from "@destack/ui/icon";
import {
    Breadcrumb,
    BreadcrumbItem,
    BreadcrumbList,
    BreadcrumbPage,
    BreadcrumbSeparator,
} from "@destack/ui/breadcrumb";
import { Header, HeaderActions } from "@destack/ui/header";
import { Rail, RailContent, RailFooter, RailHeader, RailItem } from "@destack/ui/rail";
import * as style from "@destack/style";
import { Avatar, AvatarFallback } from "@destack/ui/avatar";
import { color } from "@destack/theme/tokens.stylex";
import { type JSX } from "@destack/view";

/** A space narrower than a phone screen, which then hides its rail. */
const NARROW = "@container (max-width: 479px)";

/** Draw the rail every app of your space shares, its apps clickable given an open handler. */
export function AppRail<App extends { name: string; icon: IconDrawing }>(properties: {
    open: string;
    apps: readonly App[];
    onOpen: (app: App) => void;
}) {
    return (
        <Rail aria-label="Apps" data-component="AppRail" xstyle={styles.rail}>
            {/* space */}
            <RailHeader>
                <RailItem aria-label="Your space" data-xray="Identity">
                    <Avatar shape="square" size="sm" color="cyan">
                        <AvatarFallback>F</AvatarFallback>
                    </Avatar>
                </RailItem>
            </RailHeader>

            {/* home, then each app */}
            <RailContent>
                <RailItem aria-label="Home" count={3}>
                    <Icon icon={house} />
                </RailItem>
                {properties.apps.map((app) => (
                    <RailItem
                        aria-label={app.name}
                        active={app.name === properties.open}
                        data-component="AppLink"
                        onClick={() => properties.onOpen(app)}
                    >
                        <Icon icon={app.icon} />
                    </RailItem>
                ))}
            </RailContent>

            {/* adding an app, then your account */}
            <RailFooter>
                <RailItem aria-label="Add an app">
                    <Icon icon={plus} />
                </RailItem>
                <RailItem aria-label="Account">
                    <Avatar size="sm" color="cyan">
                        <AvatarFallback>F</AvatarFallback>
                    </Avatar>
                </RailItem>
            </RailFooter>
        </Rail>
    );
}

/** Draw a page's header: where you are as a trail, the page last, then its actions. */
export function AppHeader(properties: { trail: readonly JSX.Element[]; children?: JSX.Element }) {
    return (
        <Header data-component="PageHeader">
            <Icon icon={sidebarSimple} xstyle={styles.quiet} />
            <Breadcrumb data-component="PageTitle">
                <BreadcrumbList>
                    {properties.trail.map((step, index) =>
                        index < properties.trail.length - 1 ? (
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
            <HeaderActions>{properties.children}</HeaderActions>
        </Header>
    );
}

/** The app shell styles. */
const styles = style.create({
    rail: {
        display: { default: "flex", [NARROW]: "none" },
        minHeight: 0,
    },
    quiet: {
        color: color.mutedForeground,
        flexShrink: 0,
    },
});
