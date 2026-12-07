import type { IconDrawing } from "@destack/icon";
import house from "@destack/icon/phosphor/house";
import sidebarSimple from "@destack/icon/phosphor/sidebar-simple";
import { Icon } from "@destack/ui/icon";
import { Rail, RailContent, RailHeader, RailItem } from "@destack/ui/rail";
import * as style from "@destack/style";
import { text } from "@destack/theme/text";
import { Avatar, AvatarFallback } from "@destack/ui/avatar";
import { color, stroke } from "@destack/theme/tokens.stylex";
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
        </Rail>
    );
}

/** Draw a page's header. */
export function AppHeader(properties: { title: JSX.Element; children?: JSX.Element }) {
    return (
        <div data-component="PageHeader" {...style.attrs(styles.toolbar)}>
            <Icon icon={sidebarSimple} xstyle={styles.quiet} />
            <span data-component="PageTitle" {...style.attrs(text.sm, styles.title)}>
                {properties.title}
            </span>
            <div {...style.attrs(styles.tools)}>{properties.children}</div>
        </div>
    );
}

/** The app shell styles. */
const styles = style.create({
    rail: {
        display: { default: "flex", [NARROW]: "none" },
        minHeight: 0,
    },
    toolbar: {
        alignItems: "center",
        borderBlockEndColor: color.border,
        borderBlockEndStyle: "solid",
        borderBlockEndWidth: stroke.border,
        columnGap: "0.75rem",
        display: "flex",
        flexShrink: 0,
        height: "2.5rem",
        paddingInline: "1rem",
    },
    title: {
        fontWeight: 600,
        minWidth: 0,
        overflow: "hidden",
        textOverflow: "ellipsis",
        whiteSpace: "nowrap",
    },
    tools: {
        alignItems: "center",
        display: "flex",
        gap: "0.75rem",
        marginLeft: "auto",
    },
    quiet: {
        color: color.mutedForeground,
        flexShrink: 0,
    },
});
