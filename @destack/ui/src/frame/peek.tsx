import { t } from "@destack/locale";
import { TITLE_LINE } from "@destack/object";
import * as style from "@destack/style";
import type { ObjectReference } from "@destack/sync";
import {
    createContext,
    createMemo,
    EnvironmentContext,
    For,
    type JSX,
    Outlet,
    PageEntry,
    PageEntryContext,
    PeekNavigation,
    Show,
    onCleanup,
    untrack,
    useActions,
    useContext,
    useEnvironment,
    useLocale,
    useObjectAppearance,
    usePeek,
    usePageEntry,
    useSetting,
    useView,
} from "@destack/view";
import type { View } from "@destack/view/declare";
import { HEADER_INSET } from "@destack/view/frame";
import { layouts } from "@destack/view/setting";
import { closeItem } from "../action/index.ts";
import { AsyncBoundary } from "../boundary/index.ts";
import { Button } from "../button/index.ts";
import type { ElementProperties } from "../render/index.ts";
import { HeaderEnd } from "../header/index.ts";
import { OpenChange } from "../layer/index.ts";
import { Hint } from "../tooltip/index.ts";
import { Icon } from "../icon/index.ts";
import { ObjectNavigationContext } from "../object-chip/index.ts";
import { PageTitleContext, PageTitleState } from "../page/index.ts";
import { Peek, PeekContent, PeekPanel, PeekTitle, usePeekState } from "../peek/index.ts";
import { useFrameNavigation } from "./navigation.ts";
import { useNextObject } from "./next.ts";

/** The object beside the page around a part, null on the page itself. */
const FramePeekContext = createContext<PeekNavigation | null>(null);

/** The key of the widths of a page and the object beside it. */
const LAYOUT_KEY = "peek";

/** The styles of the object beside a page. */
const styles = style.create({
    route: {
        containerName: "frame",
        containerType: "inline-size",
        display: "flex",
        flexDirection: "column",
        flexGrow: 1,
        minBlockSize: 0,
        overflow: "hidden",
    },
});

/** Render a view's route, with the object of its address beside it. */
export function FrameRoute(properties: {
    /** The view whose routes it shows. */
    readonly view: View;
    /** The styles of the route. */
    readonly xstyle?: ElementProperties["xstyle"];
}): JSX.Element {
    // read the object of the page's address
    const environment = useEnvironment();
    const { current } = usePageEntry();
    const context = useView();
    const path = createMemo(() => PeekNavigation.path(current().url));
    const isOpen = () => path() !== undefined;
    const navigation = new PeekNavigation(
        environment.navigation,
        untrack(() => properties.view),
        untrack(context).root,
    );

    // open the next object after a removal
    useNextObject(untrack(() => properties.view));

    // name the panel by its object
    const peeked = usePeek();

    // close the object with Escape from the page
    const actions = useActions();
    onCleanup(actions.handle(closeItem, { isEnabled: isOpen, run: () => navigation.close() }));

    // store the widths the person sets in this app
    const [stored, store] = useSetting(layouts);
    const resize = (layout: readonly number[]) => {
        if (layout.length === 2) {
            void store({ ...untrack(stored), [LAYOUT_KEY]: [...layout] });
        }
    };

    return (
        <Peek
            open={isOpen()}
            onOpenChange={() => navigation.close()}
            layout={stored()[LAYOUT_KEY]}
            onLayoutCommit={resize}
        >
            <PeekContent style={{ [HEADER_INSET.end]: isOpen() ? "0px" : undefined }}>
                <Outlet view={properties.view} xstyle={properties.xstyle} />
            </PeekContent>
            <PeekPanel style={{ [HEADER_INSET.start]: "0px" }}>
                <AsyncBoundary fallback={null}>
                    <Show when={peeked()}>{(object) => <FramePeekTitle object={object()} />}</Show>
                </AsyncBoundary>
                <FramePeekContext value={navigation}>
                    <EnvironmentContext value={{ ...environment, navigation }}>
                        <PeekEntry navigation={navigation}>
                            <PeekRoute view={properties.view} />
                        </PeekEntry>
                    </EnvironmentContext>
                </FramePeekContext>
            </PeekPanel>
        </Peek>
    );
}

/** Render the page of the object, linking and opening objects beside the page. */
function PeekRoute(properties: {
    /** The view whose route it shows. */
    readonly view: View;
}): JSX.Element {
    return (
        <ObjectNavigationContext value={useFrameNavigation(untrack(() => properties.view))}>
            <div {...style.attrs(styles.route)}>
                <Outlet view={properties.view} />
            </div>
        </ObjectNavigationContext>
    );
}

/** Name the panel by its object for screen readers, as its page shows the title. */
function FramePeekTitle(properties: {
    /** The object beside the page. */
    readonly object: ObjectReference;
}): JSX.Element {
    const appearance = useObjectAppearance(() => properties.object);

    return <PeekTitle hidden>{TITLE_LINE.plain(appearance()?.title ?? "")}</PeekTitle>;
}

/** Provide the entry and the title of the object beside the page. */
function PeekEntry(properties: {
    /** The history of the object. */
    readonly navigation: PeekNavigation;
    readonly children: JSX.Element;
}): JSX.Element {
    const entry = new PageEntry(untrack(() => properties.navigation));

    return (
        <PageEntryContext value={entry}>
            <PageTitleContext value={new PageTitleState()}>{properties.children}</PageTitleContext>
        </PageEntryContext>
    );
}

/** Read the history of the object beside the page around a part, null on the page itself. */
export function useFramePeek(): PeekNavigation | null {
    return useContext(FramePeekContext);
}

/** Render the buttons of the object beside the page, none on the page itself. */
export function FramePeekControls(): JSX.Element {
    const navigation = useFramePeek();

    return (
        <Show when={navigation}>
            {(shown) => (
                <HeaderEnd>
                    <FramePeekButtons navigation={shown()} />
                </HeaderEnd>
            )}
        </Show>
    );
}

/** Render the buttons that open the object beside the page as a page, and close it. */
function FramePeekButtons(properties: {
    /** The history of the object. */
    readonly navigation: PeekNavigation;
}): JSX.Element {
    // offer the page only where the object does not cover the list
    const locale = useLocale();
    const { isNarrow, close } = usePeekState();
    const controls = () => [
        ...(isNarrow()
            ? []
            : [
                  {
                      icon: "maximize-2",
                      title: t.context("action")`Open as page`,
                      run: () => properties.navigation.expand(),
                  } as const,
              ]),
        {
            icon: "x",
            title: t.context("action")`Close`,
            run: (event: MouseEvent) => close(new OpenChange("close-press", event)),
        } as const,
    ];

    return (
        <For each={controls()} keyed={({ icon }) => icon}>
            {(control) => (
                <Hint text={locale().render(control().title)}>
                    {(hint) => (
                        <Button
                            {...hint}
                            isIconOnly
                            variant="ghost"
                            size="sm"
                            aria-label={locale().render(control().title)}
                            onClick={(event) => control().run(event)}
                        >
                            <Icon icon={control().icon} />
                        </Button>
                    )}
                </Hint>
            )}
        </For>
    );
}
