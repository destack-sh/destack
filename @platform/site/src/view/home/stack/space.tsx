import type { IconDrawing } from "@destack/icon";
import calendarBlank from "@destack/icon/phosphor/calendar-blank";
import chatCircle from "@destack/icon/phosphor/chat-circle";
import listChecks from "@destack/icon/phosphor/list-checks";
import envelopeSimple from "@destack/icon/phosphor/envelope-simple";
import fileText from "@destack/icon/phosphor/file-text";
import pianoKeys from "@destack/icon/phosphor/piano-keys";
import { present } from "@destack/schema";
import * as style from "@destack/style";
import { Show, type JSX } from "@destack/view";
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
    icon: IconDrawing;
    /** The address of its page in your space. */
    path: string;
    /** The app's view, told whether your agent changed it. */
    view: (properties: { isChanged: boolean }) => JSX.Element;
};

/** The apps of your space, in the order the rail and the tabs show them. */
export const apps: readonly App[] = [
    {
        name: "Pages",
        icon: fileText,
        path: "/pages/welcome",
        view: Pages,
    },
    {
        name: "Tasks",
        icon: listChecks,
        path: "/tasks",
        view: Tasks,
    },
    {
        name: "Mail",
        icon: envelopeSimple,
        path: "/mail",
        view: Mail,
    },
    {
        name: "Chat",
        icon: chatCircle,
        path: "/chat/books",
        view: Chat,
    },
    {
        name: "Calendar",
        icon: calendarBlank,
        path: "/calendar",
        view: Calendar,
    },
    {
        name: "Piano",
        icon: pianoKeys,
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

/** Draw your space: its rail of apps, then the app shown. */
export function Space(properties: { shown: App; isChanged: boolean; onShow: (app: App) => void }) {
    return (
        <div {...style.attrs(styles.space)}>
            <AppRail open={properties.shown.name} apps={apps} onOpen={properties.onShow} />
            {/* mount the shown app once, updating whether it changed in place */}
            <main {...style.attrs(styles.main)}>
                <Show when={properties.shown} keyed>
                    {(app) => <app.view isChanged={properties.isChanged} />}
                </Show>
            </main>
        </div>
    );
}

/** The space styles. */
const styles = style.create({
    space: {
        display: "grid",
        gridTemplateColumns: "auto minmax(0, 1fr)",
        gridTemplateRows: "minmax(0, 1fr)",
        inset: 0,
        position: "absolute",
    },
    main: {
        display: "grid",
        gridColumn: "2",
        // fade the app off the window's bottom edge, beside the rail running to it
        maskImage: "linear-gradient(to bottom, black calc(100% - 1rem), transparent)",
        minHeight: 0,
        minWidth: 0,
        // fade on the app's own layer, so the mask is never redrawn as the app scrolls
        willChange: "transform",
    },
});
