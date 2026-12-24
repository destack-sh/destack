import * as style from "@destack/style";
import { text } from "@destack/theme/text";
import {
    back,
    forward,
    createSignal,
    createEffect,
    For,
    type JSX,
    Match,
    omit,
    onCleanup,
    Outlet,
    PanelOutlet,
    Show,
    Switch,
    untrack,
    useActions,
    useEnvironment,
    useFavoriteToggle,
    useLink,
    useRouteObjects,
    useLocale,
    useSetting,
    useTelemetry,
    useView,
    LocationState,
    useLocationState,
    ViewBoundary,
    usePrincipals,
} from "@destack/view";
import { HOST_PARAMETER } from "@destack/view/declare";
import { presence } from "@destack/object";
import {
    Frame,
    FrameNavigation,
    HEADER_INSET,
    INSPECTOR,
    useHeaderInset,
    useHost,
    type FrameEntry,
} from "@destack/view/frame";
import type { NavigationChange } from "@destack/environment/browser";
import { color, icon, size, space } from "@destack/theme/tokens.stylex";
import type { View } from "@destack/view/declare";
import { type PanelRegion, type ViewPanel, ViewPath } from "@destack/package/manifest";
import { present } from "@destack/schema";
import { usePalette } from "@destack/view/palette";
import { shell } from "@destack/view/setting";
import {
    ActionDialog,
    ActionMenu,
    openTab,
    ShortcutDialog,
    ShortcutHint,
} from "../action/index.ts";
import { Button } from "../button/index.ts";
import { FrameContext, useFrame } from "./context.ts";
import { tabbablesIn } from "../focus/index.ts";
import { Header, type HeaderElementProperties } from "../header/index.ts";
import { Icon } from "../icon/index.ts";
import { InspectorList, InspectorPanel } from "../inspector/index.ts";
import { FramePane } from "./pane.tsx";
import { PageTitleContext, PageTitleState } from "../page/index.ts";
import { touch } from "../position/index.ts";
import { ObjectNavigationContext, type ObjectNavigation } from "../object-chip/index.ts";
import {
    Shell,
    ShellContent,
    ShellEnd,
    ShellStart,
    ShellToggle,
    toggleEnd,
    toggleStart,
    useShell,
} from "../shell/index.ts";
import { PaletteDialog } from "../palette/dialog.tsx";
import { Toaster, useToast } from "../toast/index.ts";
import { TruncationTooltip } from "../tooltip/index.ts";
import { ViewStateInline, ViewStateRoot } from "../view-state/index.ts";
import { surface } from "@destack/theme/surface";
import { ObjectReference } from "@destack/sync";
import { ObjectPresence } from "../object-presence/index.ts";
import { bands, bar } from "../shell/bands.stylex.ts";

/** The regions a page outside a shell frames its panels in, in the order it lays them out. */
const REGIONS = ["start", "end"] as const satisfies readonly PanelRegion[];

/** The styles of a frame's parts. */
const styles = style.create({
    // keep the header's row clear of the shell's controls over its start and end
    room: (start: string, end: string) => ({
        paddingInlineStart: `calc(max(${start} + ${bands.room}, ${space.rowInset}) + ${space[2]})`,
        paddingInlineEnd: `max(${end}, ${bar.end})`,
    }),
    // set the toggle's glyph at the bar's inset
    toggle: {
        marginInlineStart: `calc((${icon.base} - ${size[2]}) / 2)`,
    },
    // fill the shell's region it mounts in, else its own frame's viewport
    fill: {
        blockSize: "100cqh",
    },
    // fill the panel
    panel: {
        display: "flex",
        flexDirection: "column",
        flexGrow: 1,
        overflow: "hidden",
        color: color.foreground,
    },
    // fill the frame or the shell's content with the route, as the container its parts measure
    routes: {
        boxSizing: "border-box",
        containerType: "inline-size",
        display: "flex",
        flexDirection: "column",
        flexGrow: 1,
        minInlineSize: 0,
        minBlockSize: 0,
        overflow: "hidden",
    },
    // start a route without a header below the shell's controls
    below: (start: string, end: string) => ({
        paddingBlockStart: {
            default: 0,
            ":not(:has([data-room]))": `min(${bar.height}, 99 * max(${start}, ${end}))`,
        },
    }),
    // fill a region with a panel's frame
    region: {
        flexGrow: 1,
        inlineSize: "100%",
        borderStyle: "none",
    },
    // fold a panel that shows nothing in the page's entry, its frame still running
    folded: {
        display: "none",
    },
});

/** The properties of a frame's root. */
export interface FrameRootProperties {
    /** The view whose routes and panels the frame shows. */
    readonly view: View;
    /** The app's own dialogs, beside the routes, which a panel leaves to the shell. */
    readonly children?: JSX.Element;
}

/**
 * Render an app's frame: the panel its shell opens, else its routes, with the dialogs of actions.
 *
 * Outside a shell, the page is the shell of its own tab, and frames its panels around its routes.
 */
export function FrameRoot(properties: FrameRootProperties): JSX.Element {
    // show what the shell opens, the same on the server and in the browser
    const host = useHost();
    const panel = host?.panel ?? null;

    // read the room of the shell's controls
    const room = useRoom();

    // draw the view's own inspector, else the frame's
    const Inspector = properties.view.inspector;

    // inspect the page's list while the entry has no object
    const { state } = useLocationState();
    const list = () => (LocationState.inspected(state()).length === 0 ? state().list : null);

    // link and open objects: on the view's own route, else Home's at the shell, none without either
    const link = useLink(properties.view);
    const navigation: ObjectNavigation = {
        link: (reference) =>
            host === null && properties.view.destination(reference) === undefined
                ? undefined
                : link(reference),
        open: (reference, placement) => link.open(reference, placement),
        enter: (reference) => link.enter(reference),
        show: (location, placement) => link.show(location, placement),
    };

    // open the object a person is on in a tab, and star it, on a page and in its panels alike
    const actions = useActions();
    onCleanup(
        actions.handle(openTab, {
            isEnabled: (element) => {
                const object = actions.object(element);

                return object !== undefined && navigation.link(object) !== undefined;
            },
            run: ({ values: { object } }) => navigation.open(object, "tab"),
        }),
    );
    useFavoriteToggle(untrack(() => properties.view));

    // close what is open, then move through the app's history, which its shell keeps in a frame
    const { navigation: entries } = useEnvironment();
    onCleanup(
        actions.handle(back, {
            isEnabled: () => entries.hasBackHandler || entries.canGoBack,
            run: async () => entries.goBack(),
        }),
    );
    onCleanup(
        actions.handle(forward, {
            isEnabled: () => entries.canGoForward,
            run: async () => entries.go(1),
        }),
    );

    return (
        <ViewStateRoot>
            <PageTitleContext value={new PageTitleState()}>
                <FrameContext value={properties.view}>
                    <ObjectNavigationContext value={navigation}>
                        <Toaster>
                            <Switch>
                                {/* The open panel, or the inspector */}
                                <Match when={panel !== null}>
                                    <div
                                        {...style.attrs(text.sm, styles.fill, [
                                            surface.sidebar,
                                            touch,
                                            styles.panel,
                                        ])}
                                    >
                                        <ViewStateInline>
                                            <Show
                                                when={panel === INSPECTOR.name}
                                                fallback={
                                                    <PanelOutlet
                                                        view={properties.view}
                                                        name={present(panel, "the shell's panel")}
                                                    />
                                                }
                                            >
                                                <ViewBoundary>
                                                    <Show
                                                        when={list()}
                                                        fallback={
                                                            Inspector === null ? (
                                                                <InspectorPanel />
                                                            ) : (
                                                                <Inspector />
                                                            )
                                                        }
                                                    >
                                                        <InspectorList />
                                                    </Show>
                                                </ViewBoundary>
                                            </Show>
                                        </ViewStateInline>
                                    </div>
                                </Match>

                                {/* The app's routes */}
                                <Match when={host !== null}>
                                    <div
                                        {...style.attrs(text.sm, styles.fill, [
                                            surface.page,
                                            styles.routes,
                                            styles.below(room("start"), room("end")),
                                        ])}
                                    >
                                        <Outlet view={properties.view} />
                                    </div>
                                </Match>

                                {/* The app outside a shell */}
                                <Match when={host === null}>
                                    <FrameWindow view={properties.view} />
                                </Match>
                            </Switch>

                            {/* The dialogs of the app and its actions */}
                            <Show
                                when={panel === null}
                                fallback={<ActionDialog questions="beside" />}
                            >
                                {properties.children}
                                <ActionDialog />
                            </Show>

                            {/* The palette and the shortcuts outside a shell */}
                            <Show when={host === null}>
                                <PaletteDialog />
                                <ShortcutDialog />
                            </Show>
                            <ActionMenu />
                            <ShortcutHint />
                            <TruncationTooltip />
                        </Toaster>
                    </ObjectNavigationContext>
                </FrameContext>
            </PageTitleContext>
        </ViewStateRoot>
    );
}

/** Read the room of the shell's controls over each end of a route's first row. */
function useRoom(): (end: "start" | "end") => string {
    const inset = useHeaderInset();

    // take the room the shell sets on a mounted app, else what it told a framed one
    return (end) => `var(${HEADER_INSET[end]}, ${String(inset()[end])}px)`;
}

/** Render a route's header in a frame: the start region's toggle, then where the person is. */
export function FrameHeader(properties: HeaderElementProperties): JSX.Element {
    // toggle the regions outside a shell, where the page frames its panels itself
    const view = useFrame();
    const isOwn = useHost() === null;
    const isToggled = isOwn && view.panels.some(({ region }) => region === "start");
    const room = useRoom();

    return (
        <Header
            {...omit(properties, "children", "xstyle")}
            data-room=""
            xstyle={[styles.room(room("start"), room("end")), properties.xstyle]}
        >
            <Show when={isToggled}>
                <FrameToggle />
            </Show>
            {properties.children}
            <Show when={isOwn}>
                <FrameInspectorToggle />
            </Show>
        </Header>
    );
}

/** Render the other people on the objects a route shows, where its view opens presences. */
export function FramePresence(): JSX.Element {
    // take the route's objects whose types take presences
    const view = useFrame();
    const objects = useRouteObjects();
    const isPresent = view.objects.some((type) => type.same(presence));
    const hosts = isPresent ? view.objects.filter((type) => type.attaches(presence)) : [];
    const hosted = () => objects().filter((object) => hosts.some((type) => type.is(object)));

    return (
        <For each={hosted()} keyed={(object) => ObjectReference.key(object)}>
            {(object) => <ObjectPresence reference={object()} />}
        </For>
    );
}

/** Render the button folding the start region of the page's own shell. */
function FrameToggle(): JSX.Element {
    const shellState = useShell();
    const locale = useLocale();

    return (
        <Button
            isIconOnly
            variant="ghost"
            aria-label={locale().render(toggleStart.title)}
            aria-pressed={shellState.isFolded("start") ? "false" : "true"}
            onClick={() => shellState.toggle("start")}
            xstyle={styles.toggle}
        >
            <Icon icon="panel-left" />
        </Button>
    );
}

/** Render the button opening the inspector over the content of the page's own shell. */
function FrameInspectorToggle(): JSX.Element {
    const shellState = useShell();
    const locale = useLocale();

    return (
        <Show when={shellState.arrangement("end") === "over"}>
            <ShellToggle region="end" aria-label={locale().render(toggleEnd.title)} />
        </Show>
    );
}

/**
 * Render the page as the shell of its own tab, with its panels framed around its routes.
 *
 * Each panel loads the page's own address in a frame, and follows the page's entry as a tab's.
 */
function FrameWindow(properties: { readonly view: View }): JSX.Element {
    // store the regions as the person arranges them on this device
    const [layout, store] = useSetting(shell);

    // follow the page's entry, as a shell sends it to the panels of its tab
    const { navigation } = useEnvironment();
    const context = useView();
    const root = () => untrack(context).root;
    const entryOf = (change: NavigationChange): FrameEntry => {
        const url = new URL(change.entry.url);

        return {
            path: FrameNavigation.path(url, root()),
            key: change.entry.key,
            index: change.entry.index,
            state: LocationState.read(change.entry),
            type: change.type,
        };
    };
    const [entry, setEntry] = createSignal(
        entryOf({ entry: navigation.currentEntry, type: "replace" }),
        { ownedWrite: true },
    );
    const listening = navigation.on((change) => setEntry(entryOf(change)));
    onCleanup(() => listening[Symbol.dispose]());

    return (
        <Shell layout={layout()} place={entry().path} onLayoutChange={(next) => void store(next)}>
            {/* Routes */}
            <ShellContent>
                <div {...style.attrs(text.sm, [surface.page, styles.routes])}>
                    <Outlet view={properties.view} />
                </div>
            </ShellContent>

            {/* Regions with panels */}
            <FramePanels view={properties.view} entry={entry()} />
        </Shell>
    );
}

/** Render the regions of the page's shell, each of the view's panels in its own frame. */
function FramePanels(properties: {
    /** The view whose panels it frames. */
    readonly view: View;
    /** The page's entry, which each panel follows. */
    readonly entry: FrameEntry;
}): JSX.Element {
    // make each panel's frame, answering it in the page
    const shellState = useShell();
    const { navigation } = useEnvironment();
    const context = useView();
    const root = () => untrack(context).root;
    const actions = useActions();
    const palette = usePalette();
    const principals = usePrincipals();
    const toaster = useToast();
    const link = useLink(properties.view);
    const panels = [...properties.view.panels, INSPECTOR];
    const { log } = useTelemetry();
    const frames = new Map(
        panels.map((panel) => [
            panel.name,
            new Frame({
                navigate: (path, history, state) => {
                    // log the panel's move, then move the page
                    log.info("destack.frame.navigate", {
                        "destack.frame.panel": panel.name,
                        "url.path": path,
                        "destack.navigation.history": history,
                    });
                    const url = new URL(ViewPath.join(root(), path), navigation.currentEntry.url);
                    navigation.navigate(url.href, { history, state });
                },
                update: (key, change) => LocationState.update(navigation, key, change),
                traverse: (delta) => navigation.go(delta),
                leave: (url, history) =>
                    history === "push" ? navigation.assign(url) : navigation.replace(url),
                prompt: async (question) => await actions.ask(question),
                open: (object) => {
                    // log the panel's open, then show the object
                    log.info("destack.frame.open", {
                        "destack.frame.panel": panel.name,
                        "destack.object.id": object.id,
                    });
                    navigation.navigate(link(object).href);

                    // release the panel's focus to the page
                    if (document.activeElement instanceof HTMLIFrameElement) {
                        document.activeElement.blur();
                    }
                },
                show: (location, placement) => link.show(location, placement),
                run: (action, input) => {
                    // start the action where the person last was, as the focus is in the panel
                    const found = actions.require(action);
                    const focus = document.activeElement ?? document.body;
                    actions.start(found, actions.placeOf(found, focus), input);
                },
                blur: (direction) => {
                    // step the focus from the panel, round the page's ends
                    const tabbable = tabbablesIn(document.body);
                    const at = tabbable.findIndex((each) => each === document.activeElement);
                    const step = direction === "forward" ? 1 : -1;
                    tabbable.at((at + step) % tabbable.length)?.focus();
                },
                actions: async () => await palette.actions(document.activeElement),
                principals,
                start: (reference) => palette.start(reference, document.activeElement),
                toast: (toast, run) => void toaster.receive(toast, run),
                dismiss: (id) => toaster.dismiss(id),
                type: (typed) => palette.type(typed),
                close: () => shellState.fold(panel.region),
            }),
        ]),
    );

    // show the panels the page's entry
    createEffect(
        () => properties.entry,
        (shown) => {
            for (const frame of frames.values()) {
                frame.show(shown);
            }
        },
    );

    // frame the panels at the document's own address, read as each launches
    const locale = useLocale();
    const placed = (region: PanelRegion) => panels.filter((panel) => panel.region === region);
    const isShown = (panel: ViewPanel) =>
        panel !== INSPECTOR ||
        LocationState.inspected(properties.entry.state).length > 0 ||
        (properties.entry.state?.list ?? null) !== null;
    const framed = (region: PanelRegion) => (
        <For each={placed(region)}>
            {(panel) => (
                <FramePane
                    address={framedAddress()}
                    category="main"
                    panel={panel.name}
                    frame={present(frames.get(panel.name), `the frame of panel '${panel.name}'`)}
                    title={locale().render(panel.title)}
                    xstyle={[styles.region, !isShown(panel) && styles.folded]}
                />
            )}
        </For>
    );
    const regions = {
        start: ShellStart,
        end: ShellEnd,
    } satisfies Record<PanelRegion, typeof ShellStart>;

    return (
        <For each={REGIONS.filter((region) => placed(region).length > 0)}>
            {(region) => {
                const Region = regions[region];

                return (
                    <Region xstyle={!placed(region).some(isShown) && styles.folded}>
                        {framed(region)}
                    </Region>
                );
            }}
        </For>
    );
}

/** Read the document's own address, shown by the page as the shell of its frames. */
function framedAddress(): URL {
    const url = new URL(document.URL);
    url.searchParams.set(HOST_PARAMETER, url.origin);

    return url;
}
