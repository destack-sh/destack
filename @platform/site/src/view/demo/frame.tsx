import type { IconName } from "@destack/icon";
import type { Hue } from "@destack/style";
import { type Message, t } from "@destack/locale";
import * as style from "@destack/style";
import { media } from "@destack/style/media.stylex";
import { swatches } from "@destack/theme/swatch";
import { text } from "@destack/theme/text";
import { color, radius, size, space, stroke } from "@destack/theme/tokens.stylex";
import { Button } from "@destack/ui/button";
import { Empty, EmptyDescription, EmptyHeader, EmptyMedia, EmptyTitle } from "@destack/ui/empty";
import { Emblem } from "@destack/ui/emblem";
import { Header, HeaderIcon, HeaderTitle } from "@destack/ui/header";
import { Icon } from "@destack/ui/icon";
import {
    PanelContent,
    PanelFooter,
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
    readonly title: Message | string;
    /** The hue of its icon's plate, none for a bare icon. */
    readonly plate?: Hue;
    /** The hue of its bare icon, that of the text by default. */
    readonly hue?: Hue;
    /** The identifier of the object it opens, none for a list of them. */
    readonly object?: string;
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

/** A titled group of views in an app's sidebar. */
export type AppSection = {
    /** Its title. */
    readonly title: Message;
    /** Its views. */
    readonly views: readonly AppView[];
};

/** The views at the foot of every app with objects. */
const PHASES: readonly AppView[] = [
    { name: "archive", icon: "archive", title: t.context("title")`Archive` },
    { name: "trash", icon: "trash-2", title: t.context("title")`Trash` },
];

/** Draw an app as Home frames it: its sidebar, its page, and the object open in the inspector. */
export function AppFrame(properties: {
    readonly trail?: readonly JSX.Element[];
    readonly views?: readonly AppView[];
    readonly sections?: readonly AppSection[];
    readonly subject?: JSX.Element;
    readonly entries?: JSX.Element;
    readonly footer?: JSX.Element;
    readonly heading?: Message;
    readonly create?: AppCreate;
    readonly actions?: JSX.Element;
    readonly types?: readonly ObjectType[];
    readonly isPage?: boolean;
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

    // list the archive and the trash of an app with objects, unless the app has its own
    const views = () => [
        ...(properties.views ?? []),
        ...(properties.sections ?? []).flatMap((section) => section.views),
    ];
    const phases = (): readonly AppView[] =>
        demo().app() === home.name || demo().app() === settings.name
            ? []
            : PHASES.filter(({ name }) => !views().some((view) => view.name === name));
    const phase = () => phases().find(({ name }) => name === demo().view());

    // title the page by where you are, else by the view shown
    const titleOf = ({ title }: AppView) =>
        typeof title === "string" ? title : locale().render(title);
    const trail = () => {
        const view =
            phase() ?? views().find(({ name }) => name === demo().view()) ?? properties.views?.[0];

        return phase() === undefined && properties.trail !== undefined
            ? properties.trail
            : view === undefined
              ? []
              : [titleOf(view)];
    };

    return (
        <>
            {/* Sidebar */}
            <Show when={isBeside() || shell.size() === "compact"}>
                <ShellStart>
                    <Sidebar
                        views={properties.views}
                        sections={properties.sections ?? []}
                        phases={phases()}
                        subject={properties.subject}
                        entries={properties.entries}
                        footer={properties.footer}
                        heading={properties.heading}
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
                            {(object) => <ObjectFollowing id={object().id} />}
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
                        open={opened() !== undefined && !isBeside() && properties.isPage !== true}
                        onOpenChange={(isOpen) => {
                            if (!isOpen) {
                                demo().close();
                            }
                        }}
                    >
                        <PeekContent>
                            <div {...style.attrs(styles.body)}>
                                <Show when={phase()} fallback={properties.children}>
                                    {(shown) => (
                                        <Empty status="complete">
                                            <EmptyHeader>
                                                <EmptyMedia>
                                                    <Emblem icon={shown().icon} look="bare" />
                                                </EmptyMedia>
                                                <EmptyTitle>
                                                    {locale().render(t`Nothing here yet`)}
                                                </EmptyTitle>
                                                <EmptyDescription>
                                                    {locale().render(
                                                        t`What you archive or delete waits here until you restore it.`,
                                                    )}
                                                </EmptyDescription>
                                            </EmptyHeader>
                                        </Empty>
                                    )}
                                </Show>
                            </div>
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

/** Draw the sidebar of an app: its title, the search and a new object, its views, its phases. */
function Sidebar(properties: {
    readonly views: readonly AppView[] | undefined;
    readonly sections: readonly AppSection[];
    readonly phases: readonly AppView[];
    readonly subject: JSX.Element;
    readonly entries: JSX.Element;
    readonly footer: JSX.Element;
    readonly heading: Message | undefined;
    readonly create: AppCreate | undefined;
}) {
    // read the app and its view shown
    const demo = useDemo();
    const locale = useLocale();
    const app = () => (demo().app() === settings.name ? home : appOf(demo().app()));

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
                        data-note="settings"
                        aria-label={locale().render(t.context("title")`Settings`)}
                        onClick={() => demo().show("Settings")}
                    >
                        <Icon icon="settings" />
                    </Button>
                </span>
            </Header>

            {/* Search and a new object */}
            <div {...style.attrs(styles.tools)}>
                <PanelMenu xstyle={styles.menu}>
                    <PanelMenuItem xstyle={styles.search}>
                        <PanelMenuButton data-note="find" onClick={() => demo().find("")}>
                            <Icon icon="search" />
                            <span {...style.attrs(styles.label)}>
                                {locale().render(t.context("action")`Search`)}
                            </span>
                            <span {...style.attrs(text.xs, styles.keys)}>⌘K</span>
                        </PanelMenuButton>
                    </PanelMenuItem>
                </PanelMenu>
                <Show when={properties.create}>
                    {(create) => (
                        <Button
                            isIconOnly
                            size="sm"
                            variant="ghost"
                            aria-label={locale().render(create().label)}
                            xstyle={styles.create}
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
                        <PanelGroupLabel>
                            {locale().render(properties.heading ?? app().title)}
                        </PanelGroupLabel>
                    </Show>
                    <PanelMenu>
                        <For each={properties.views}>
                            {(view) => (
                                <ViewItem
                                    view={view}
                                    isFirst={view.name === properties.views?.[0]?.name}
                                />
                            )}
                        </For>
                        {properties.entries}
                    </PanelMenu>
                </PanelGroup>
                <For each={properties.sections}>
                    {(section) => (
                        <PanelGroup>
                            <PanelGroupLabel>{locale().render(section.title)}</PanelGroupLabel>
                            <PanelMenu>
                                <For each={section.views}>
                                    {(view) => <ViewItem view={view} isFirst={false} />}
                                </For>
                            </PanelMenu>
                        </PanelGroup>
                    )}
                </For>
                {properties.footer}
            </PanelContent>

            {/* Archive and trash */}
            <Show when={properties.phases.length > 0}>
                <PanelFooter>
                    <PanelMenu>
                        <For each={properties.phases}>
                            {(view) => <ViewItem view={view} isFirst={false} />}
                        </For>
                    </PanelMenu>
                </PanelFooter>
            </Show>
        </>
    );
}

/** Draw a view in the sidebar: its icon, title and count, marked while it shows. */
function ViewItem(properties: { readonly view: AppView; readonly isFirst: boolean }) {
    // mark the object it opens, else the view, the first one by default
    const demo = useDemo();
    const locale = useLocale();
    const isActive = () => {
        const { name, object } = properties.view;
        if (object !== undefined) {
            return demo().opened() === object || (demo().opened() === undefined && isDefault());
        }

        return demo().view() === name || (demo().view() === undefined && properties.isFirst);
    };
    const isDefault = () => demo().view() === undefined && properties.isFirst;

    // open the object, else show the view
    const open = () => {
        const { name, object } = properties.view;
        const found = object === undefined ? undefined : demo().space.find(object);
        if (found === undefined) {
            demo().setView(name);
        } else {
            demo().open(found);
        }
    };
    const title = () => {
        const { title: named } = properties.view;

        return typeof named === "string" ? named : locale().render(named);
    };

    return (
        <PanelMenuItem>
            <PanelMenuButton
                data-note={`view-${properties.view.name}`}
                active={isActive()}
                onClick={open}
            >
                <Show
                    when={properties.view.plate}
                    fallback={
                        <span
                            {...style.attrs(
                                styles.icon,
                                properties.view.hue !== undefined &&
                                    styles.hue(swatches[properties.view.hue].mark),
                            )}
                        >
                            <Icon icon={properties.view.icon} />
                        </span>
                    }
                >
                    {(plate) => (
                        <PanelMenuIcon color={plate()}>
                            <Icon icon={properties.view.icon} />
                        </PanelMenuIcon>
                    )}
                </Show>
                <span
                    {...style.attrs(
                        styles.label,
                        properties.view.count !== undefined && styles.counted,
                    )}
                >
                    {title()}
                </span>
            </PanelMenuButton>
            <Show when={properties.view.count}>
                {(count) => <PanelMenuBadge>{count()}</PanelMenuBadge>}
            </Show>
        </PanelMenuItem>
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
    // stand on the line of the rows below, as the kit's own panels do
    tools: { display: "flex", gap: space[1], paddingInline: space[2] },
    menu: { flexGrow: 1, minWidth: 0 },
    search: {
        borderRadius: radius[4],
        boxShadow: `inset 0 0 0 ${stroke.border} ${color.border}`,
        color: color.mutedForeground,
    },
    // stand as tall as a row
    create: { blockSize: size.row, inlineSize: size.row },
    icon: { display: "inline-flex", flexShrink: 0 },
    hue: (mark: string) => ({ color: mark }),
    end: { marginInlineStart: "auto" },
    label: { minWidth: 0, overflow: "hidden", textOverflow: "ellipsis" },
    // leave room for the count
    counted: { marginInlineEnd: space[4] },
    // leave out the keys on a phone
    keys: { display: { default: "inline", [media.maxMd]: "none" }, marginInlineStart: "auto" },
});
