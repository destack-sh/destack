import { t } from "@destack/locale";
import * as style from "@destack/style";
import { transition } from "@destack/theme/motion";
import { space, weight } from "@destack/theme/tokens.stylex";
import {
    type Accessor,
    createContext,
    createSignal,
    createUniqueId,
    type JSX,
    omit,
    Show,
    useContext,
    useLocale,
} from "@destack/view";
import { Button } from "../button/index.ts";
import { Icon } from "../icon/index.ts";
import { OpenChange, type OpenProperties, OpenState } from "../layer/index.ts";
import { createNarrow } from "../position/index.ts";
import { type ElementProperties, mergeProperties, renderElement } from "../render/index.ts";
import {
    ResizableHandle,
    ResizablePanel,
    ResizablePanelGroup,
    type ResizablePanelGroupAttributes,
} from "../resizable/index.ts";
import { surface } from "@destack/theme/surface";

/** The panel's share of the peek when it first opens, in percent. */
const PANEL_SIZE = 62;

// TODO #Incomplete: Resizable takes pixels only, so these widths ignore the theme's scaling
/** The content's narrowest width, room for a row's marks and a few words of its title. */
const CONTENT_MINIMUM = "320px";

/** The panel's narrowest width, room for a label and a value side by side. */
const PANEL_MINIMUM = "320px";

/** The panel's widest share, in percent, leaving the content room for its titles. */
const PANEL_MAXIMUM = 75;

/** The nearest peek, null outside one. */
const PeekContext = createContext<PeekState | null>(null);

/** Read the nearest peek, refusing a part outside one. */
export function usePeekState(): PeekState {
    const peek = useContext(PeekContext);
    if (peek === null) {
        throw new TypeError("a peek's part needs a peek around it");
    }

    return peek;
}

/** The open state of a peek, which its panel and close button read. */
export interface PeekState {
    /** Whether the panel shows. */
    readonly isOpen: Accessor<boolean>;
    /** Whether the panel covers the content. */
    readonly isNarrow: Accessor<boolean>;
    /** Close the panel for a reason. */
    readonly close: (change: OpenChange) => void;
    /** The id of the panel's title, which names the panel. */
    readonly titleId: string;
}

/** The styles of a peek and its parts. */
const styles = style.create({
    peek: {
        position: "relative",
        flexGrow: 1,
        minHeight: 0,
    },
    content: {
        display: "flex",
        flexDirection: "column",
        minWidth: 0,
        minHeight: 0,
    },
    panel: {
        display: "flex",
        flexDirection: "column",
        boxSizing: "border-box",
        height: "100%",
        overflow: "auto",
    },
    beside: {
        minWidth: CONTENT_MINIMUM,
    },
    covered: {
        visibility: "hidden",
    },
    over: {
        position: "absolute",
        inset: 0,
        zIndex: 1,
    },
    header: {
        display: "flex",
        alignItems: "start",
        gap: space[2],
        paddingBlock: space[4],
        paddingInline: space.surfaceInset,
    },
    title: {
        flexGrow: 1,
        minWidth: 0,
        margin: 0,
        fontWeight: weight.semibold,
    },
    body: {
        display: "flex",
        flexDirection: "column",
        gap: space[5],
        paddingInline: space.surfaceInset,
        paddingBlockEnd: space.surfaceInset,
    },
});

/** The properties of an element of a peek, the native element's attributes included. */
export type PeekElementProperties<Attributes> = Omit<Attributes, "class"> & ElementProperties;

/** The properties of a peek: its open state, its layout, and attributes. */
export type PeekProperties = PeekElementProperties<JSX.HTMLAttributes<HTMLDivElement>> &
    OpenProperties &
    Pick<ResizablePanelGroupAttributes, "layout" | "onLayout" | "onLayoutCommit">;

/** Render content with a panel beside it that shows one of its items without leaving it. */
export function Peek(properties: PeekProperties): JSX.Element {
    // follow the controlled state or the peek's own
    const state = new OpenState(properties, createUniqueId());
    const rest = omit(properties, "open", "defaultOpen", "onOpenChange");
    const [element, setElement] = createSignal<HTMLElement | undefined>(undefined, {
        ownedWrite: true,
    });
    const peek: PeekState = {
        isOpen: state.isOpen,
        isNarrow: createNarrow(element),
        close: (change) => void state.follow(false, change),
        titleId: createUniqueId(),
    };

    return (
        <PeekContext value={peek}>
            <ResizablePanelGroup
                {...mergeProperties(rest, {
                    ref: (created: HTMLDivElement) => void setElement(created),
                })}
                direction="horizontal"
                xstyle={[styles.peek, properties.xstyle]}
                data-slot="peek"
                data-open={state.isOpen() ? "" : undefined}
            />
        </PeekContext>
    );
}

/** Render what a peek's panel shows beside, which keeps the focus and the keys. */
export function PeekContent(
    properties: PeekElementProperties<JSX.HTMLAttributes<HTMLDivElement>>,
): JSX.Element {
    // hide the covered content, and leave content beside the panel its least width
    const peek = usePeekState();
    const isCovered = () => peek.isOpen() && peek.isNarrow();
    const isBeside = () => peek.isOpen() && !peek.isNarrow();

    return (
        <ResizablePanel
            data-slot="peek-content"
            minSize={isBeside() ? CONTENT_MINIMUM : 0}
            xstyle={[
                styles.content,
                isBeside() && styles.beside,
                isCovered() && styles.covered,
                properties.xstyle,
            ]}
        >
            {properties.children}
        </ResizablePanel>
    );
}

/** Render the open peek's panel. */
export function PeekPanel(
    properties: PeekElementProperties<JSX.HTMLAttributes<HTMLElement>>,
): JSX.Element {
    // read the peek
    const peek = usePeekState();
    const locale = useLocale();
    const rest = omit(properties, "children");

    // render the panel
    const panel = (): JSX.Element =>
        renderElement(
            "aside",
            "peek-panel",
            rest,
            () => [
                [surface.page, styles.panel],
                peek.isNarrow() && styles.over,
                transition.panelEnd,
            ],
            {
                "aria-labelledby": peek.titleId,
                onKeyDown: (event: KeyboardEvent) => {
                    // close on Escape
                    if (event.key === "Escape" && !event.defaultPrevented) {
                        event.preventDefault();
                        peek.close(new OpenChange("escape-key", event));
                    }
                },
                get children() {
                    return properties.children;
                },
            },
        );

    return (
        <Show when={peek.isOpen()}>
            <Show when={!peek.isNarrow()} fallback={panel()}>
                {/* Splitter */}
                <ResizableHandle
                    aria-label={locale().render(t.context("label")`Resize the side panel`)}
                />

                {/* Panel */}
                <ResizablePanel
                    defaultSize={PANEL_SIZE}
                    minSize={PANEL_MINIMUM}
                    maxSize={PANEL_MAXIMUM}
                >
                    {panel()}
                </ResizablePanel>
            </Show>
        </Show>
    );
}

/** Render a peek panel's title and close button. */
export function PeekHeader(
    properties: PeekElementProperties<JSX.HTMLAttributes<HTMLDivElement>>,
): JSX.Element {
    // close it with the button beside the title
    const peek = usePeekState();
    const locale = useLocale();
    const rest = omit(properties, "children");

    return renderElement("div", "peek-header", rest, styles.header, {
        children: (
            <>
                {properties.children}
                <Button
                    isIconOnly
                    variant="ghost"
                    size="sm"
                    data-slot="peek-close"
                    aria-label={locale().render(t.context("action")`Close`)}
                    onClick={(event) => peek.close(new OpenChange("close-press", event))}
                >
                    <Icon icon="x" />
                </Button>
            </>
        ),
    });
}

/** Render the title of a peek's panel, which names the panel. */
export function PeekTitle(
    properties: PeekElementProperties<JSX.HTMLAttributes<HTMLHeadingElement>>,
): JSX.Element {
    const peek = usePeekState();

    return renderElement("h2", "peek-title", properties, styles.title, { id: peek.titleId });
}

/** Render the body of a peek's panel below its header. */
export function PeekBody(
    properties: PeekElementProperties<JSX.HTMLAttributes<HTMLDivElement>>,
): JSX.Element {
    return renderElement("div", "peek-body", properties, styles.body);
}
