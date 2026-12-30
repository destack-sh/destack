import type { IconName } from "@destack/icon";
import type { Hue } from "@destack/style";
import { type Message, t } from "@destack/locale";
import * as style from "@destack/style";
import { text } from "@destack/theme/text";
import { color, space } from "@destack/theme/tokens.stylex";
import { Button } from "@destack/ui/button";
import { Header, HeaderIcon, HeaderTitle } from "@destack/ui/header";
import { Icon } from "@destack/ui/icon";
import { Kbd } from "@destack/ui/kbd";
import {
    PanelContent,
    PanelGroup,
    PanelGroupLabel,
    PanelMenu,
    PanelMenuBadge,
    PanelMenuButton,
    PanelMenuIcon,
    PanelMenuItem,
} from "@destack/ui/panel";
import { Peek, PeekContent, PeekPanel } from "@destack/ui/peek";
import { ShellContent, ShellEnd, ShellStart, useShell } from "@destack/ui/shell";
import { createEffect, createSignal, For, type JSX, Show, useLocale } from "@destack/view";
import { AppHeader } from "../home/figure/app";
import { appOf, home, settings } from "./app";
import { useDemo } from "./demo";
import type { ObjectType } from "./object";
import { AppAction } from "./part";
import { ObjectFollowing, ObjectPeek } from "./peek";

/** The narrowest content that stands between a sidebar and an inspector, in pixels. */
const ROOMY = 760;

/** A view of an app's objects, such as a list or a board, or a page of it. */
export type AppView = {
    /** Its key. */
    readonly name: string;
    /** Its icon. */
    readonly icon: IconName;
    /** Its title. */
    readonly title: Message;
    /** The hue of its icon's plate, none for a bare icon. */
    readonly plate?: Hue;
    /** How many objects wait in it. */
    readonly count?: number;
};

/** What creates an object of an app. */
export type AppCreate = {
    /** The label. */
    readonly label: Message;
    /** Create it. */
    readonly run: () => void;
};

/** Draw an app as Home frames it: its sidebar, its page, and the object open in the inspector. */
export function AppFrame(properties: {
    readonly trail?: readonly JSX.Element[];
    readonly views?: readonly AppView[];
    readonly subject?: JSX.Element;
    readonly entries?: JSX.Element;
    readonly create?: AppCreate;
    readonly actions?: JSX.Element;
    readonly types?: readonly ObjectType[];
    readonly children: JSX.Element;
}) {
    // read the object open, one of the app's types
    const demo = useDemo();
    const locale = useLocale();
    const shell = useShell();
    const opened = () => {
        // find the object
        const id = demo().opened();
        const object = id === undefined ? undefined : demo().space.find(id);

        return object !== undefined && properties.types?.includes(object.type) === true
            ? object
            : undefined;
    };

    // stand the sidebar and the inspector beside the page where they fit
    const [page, setPage] = createSignal<HTMLElement>();
    const [isRoomy, setRoomy] = createSignal(true, { ownedWrite: true });
    createEffect(page, (element) => {
        // wait for the frame around
        const frame = element?.parentElement;
        if (frame === null || frame === undefined) {
            return undefined;
        }

        // follow the width of the frame
        const observer = new ResizeObserver(() => setRoomy(frame.clientWidth >= ROOMY));
        observer.observe(frame);

        return () => observer.disconnect();
    });
    const isBeside = () => isRoomy() && shell.size() !== "compact";

    // title the page by where you are, else by the view shown
    const trail = () => {
        const view =
            properties.views?.find(({ name }) => name === demo().view()) ?? properties.views?.[0];

        return properties.trail ?? (view === undefined ? [] : [locale().render(view.title)]);
    };

    return (
        <>
            {/* Sidebar */}
            <Show when={isBeside() || shell.size() === "compact"}>
                <ShellStart>
                    <Sidebar
                        views={properties.views}
                        subject={properties.subject}
                        entries={properties.entries}
                        create={properties.create}
                    />
                </ShellStart>
            </Show>

            {/* Page */}
            <ShellContent ref={setPage}>
                <article {...style.attrs(text.sm, styles.page)}>
                    <AppHeader trail={trail()}>
                        {properties.actions}
                        <Show when={opened()}>
                            <ObjectFollowing />
                        </Show>
                        <Show when={properties.trail === undefined && properties.create}>
                            {(create) => (
                                <AppAction
                                    icon="plus"
                                    label={create().label}
                                    onClick={() => create().run()}
                                />
                            )}
                        </Show>
                    </AppHeader>
                    <Peek
                        open={opened() !== undefined && !isBeside()}
                        onOpenChange={(isOpen) => {
                            if (!isOpen) {
                                demo().close();
                            }
                        }}
                    >
                        <PeekContent>
                            <div {...style.attrs(styles.body)}>{properties.children}</div>
                        </PeekContent>
                        <PeekPanel data-note="peek">
                            <Show when={isBeside() ? undefined : opened()}>
                                {(object) => <ObjectPeek object={object()} />}
                            </Show>
                        </PeekPanel>
                    </Peek>
                </article>
            </ShellContent>

            {/* Inspector */}
            <Show when={isBeside() ? opened() : undefined}>
                {(object) => (
                    <ShellEnd data-note="peek">
                        <ObjectPeek object={object()} />
                    </ShellEnd>
                )}
            </Show>
        </>
    );
}

/** Draw the sidebar of an app: its title, the search and a new object, then its views. */
function Sidebar(properties: {
    readonly views: readonly AppView[] | undefined;
    readonly subject: JSX.Element;
    readonly entries: JSX.Element;
    readonly create: AppCreate | undefined;
}) {
    // read the app and its view shown
    const demo = useDemo();
    const locale = useLocale();
    const app = () => (demo().app() === settings.name ? home : appOf(demo().app()));
    const shown = () => demo().view() ?? properties.views?.[0]?.name;

    return (
        <>
            {/* Title */}
            <Header>
                <HeaderIcon>
                    <Icon icon={app().icon} />
                </HeaderIcon>
                <HeaderTitle>{locale().render(app().title)}</HeaderTitle>
                <span {...style.attrs(styles.end)}>
                    <Button
                        isIconOnly
                        size="sm"
                        variant="ghost"
                        aria-label={locale().render(t.context("title")`Settings`)}
                        onClick={() => demo().show("Settings")}
                    >
                        <Icon icon="settings" />
                    </Button>
                </span>
            </Header>

            {/* Search and a new object */}
            <div {...style.attrs(styles.tools)}>
                <Button
                    size="sm"
                    variant="outline"
                    data-note="find"
                    xstyle={styles.search}
                    onClick={() => demo().find("")}
                >
                    <Icon icon="search" />
                    <span {...style.attrs(styles.label)}>
                        {locale().render(t.context("action")`Search`)}
                    </span>
                    <Kbd xstyle={styles.keys}>⌘K</Kbd>
                </Button>
                <Show when={properties.create}>
                    {(create) => (
                        <Button
                            isIconOnly
                            size="sm"
                            aria-label={locale().render(create().label)}
                            onClick={() => create().run()}
                        >
                            <Icon icon="plus" />
                        </Button>
                    )}
                </Show>
            </div>

            {/* Views, then what else the app lists */}
            <PanelContent data-note="views">
                <Show when={properties.subject}>
                    <PanelGroup>{properties.subject}</PanelGroup>
                </Show>
                <PanelGroup>
                    <Show when={properties.create}>
                        <PanelGroupLabel>{locale().render(app().title)}</PanelGroupLabel>
                    </Show>
                    <PanelMenu>
                        <For each={properties.views}>
                            {(view) => (
                                <PanelMenuItem>
                                    <PanelMenuButton
                                        data-note={`view-${view.name}`}
                                        active={view.name === shown()}
                                        onClick={() => demo().setView(view.name)}
                                    >
                                        <Show
                                            when={view.plate}
                                            fallback={<Icon icon={view.icon} />}
                                        >
                                            {(plate) => (
                                                <PanelMenuIcon color={plate()}>
                                                    <Icon icon={view.icon} />
                                                </PanelMenuIcon>
                                            )}
                                        </Show>
                                        <span
                                            {...style.attrs(
                                                styles.label,
                                                view.count !== undefined && styles.counted,
                                            )}
                                        >
                                            {locale().render(view.title)}
                                        </span>
                                    </PanelMenuButton>
                                    <Show when={view.count}>
                                        {(count) => <PanelMenuBadge>{count()}</PanelMenuBadge>}
                                    </Show>
                                </PanelMenuItem>
                            )}
                        </For>
                        {properties.entries}
                    </PanelMenu>
                </PanelGroup>
            </PanelContent>
        </>
    );
}

/** The styles of an app's frame. */
const styles = style.create({
    page: {
        backgroundColor: color.background,
        color: color.foreground,
        containerType: "inline-size",
        display: "flex",
        flexDirection: "column",
        height: "100%",
        minHeight: 0,
        minWidth: 0,
    },
    body: { display: "flex", flexDirection: "column", flexGrow: 1, minHeight: 0, minWidth: 0 },
    tools: { display: "flex", gap: space[1], paddingInline: space[2] },
    search: {
        color: color.mutedForeground,
        flexGrow: 1,
        flexShrink: 1,
        justifyContent: "start",
        minWidth: 0,
    },
    end: { marginInlineStart: "auto" },
    label: { minWidth: 0, overflow: "hidden", textOverflow: "ellipsis" },
    // leave room for the count
    counted: { marginInlineEnd: space[4] },
    keys: { marginInlineStart: "auto" },
});
