import xIcon from "@destack/icon/phosphor/x";
import { t } from "@destack/locale";
import * as style from "@destack/style";
import { transition } from "@destack/theme/motion";
import { color, space, weight } from "@destack/theme/tokens.stylex";
import {
    type Accessor,
    createContext,
    createUniqueId,
    type JSX,
    omit,
    createEffect,
    Show,
    useContext,
    useLocale,
} from "@destack/view";
import { Button } from "../button/index.ts";
import { Icon } from "../icon/index.ts";
import { OpenChange, type OpenProperties, OpenState } from "../layer/index.ts";
import { type ElementProperties, renderElement } from "../render/index.ts";
import {
    ResizableHandle,
    ResizablePanel,
    ResizablePanelGroup,
    type ResizablePanelGroupAttributes,
    useResizable,
} from "../resizable/index.ts";

/** The panel's share of the peek when it first opens, in percent. */
const PANEL_SIZE = 35;

/** The panel's narrowest width, room for a label and a value side by side. */
const PANEL_MINIMUM = "320px";

/** The panel's widest share, in percent, leaving the content most of the room. */
const PANEL_MAXIMUM = 60;

/** The nearest peek, null outside one. */
const PeekContext = createContext<PeekControl | null>(null);

/** Read the nearest peek, refusing a part outside one. */
function usePeek(): PeekControl {
    const control = useContext(PeekContext);
    if (control === null) {
        throw new TypeError("a peek's part needs a peek around it");
    }

    return control;
}

/** The open state of a peek, which its panel and close button read. */
interface PeekControl {
    /** Whether the panel shows. */
    readonly isOpen: Accessor<boolean>;
    /** Close the panel for a reason. */
    readonly close: (change: OpenChange) => void;
    /** The id of the panel's title, which names the panel. */
    readonly titleId: string;
}

/** The styles of a peek and its parts. */
const styles = style.create({
    peek: {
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
        backgroundColor: color.sidebar,
    },
    header: {
        display: "flex",
        alignItems: "start",
        gap: space[2],
        paddingBlock: space[4],
        paddingInline: space[5],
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
        paddingInline: space[5],
        paddingBlockEnd: space[5],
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
    const control: PeekControl = {
        isOpen: state.isOpen,
        close: (change) => void state.follow(false, change),
        titleId: createUniqueId(),
    };

    return (
        <PeekContext value={control}>
            <ResizablePanelGroup
                {...rest}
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
    return (
        <ResizablePanel data-slot="peek-content" xstyle={[styles.content, properties.xstyle]}>
            {properties.children}
        </ResizablePanel>
    );
}

/** Render a peek's panel while it is open, beside the content, as wide as the person makes it. */
export function PeekPanel(
    properties: PeekElementProperties<JSX.HTMLAttributes<HTMLElement>>,
): JSX.Element {
    // read the peek, and its group to give the content the room back on close
    const control = usePeek();
    const group = useResizable();
    const locale = useLocale();
    const rest = omit(properties, "children");

    // give the content its room back on close, an even part replacing its share
    createEffect(control.isOpen, (isOpen) => {
        if (!isOpen) {
            group.panels()[0]?.resize(undefined);
        }
    });

    return (
        <Show when={control.isOpen()}>
            {/* Splitter */}
            <ResizableHandle aria-label={locale.render(t.context("label")`Resize the peek`)} />

            {/* Panel */}
            <ResizablePanel
                defaultSize={PANEL_SIZE}
                minSize={PANEL_MINIMUM}
                maxSize={PANEL_MAXIMUM}
            >
                {renderElement("aside", "peek-panel", rest, [styles.panel, transition.panel], {
                    "aria-labelledby": control.titleId,
                    onKeyDown: (event: KeyboardEvent) => {
                        // close it with Escape from inside it
                        if (event.key === "Escape" && !event.defaultPrevented) {
                            event.preventDefault();
                            control.close(new OpenChange("escape-key", event));
                        }
                    },
                    children: properties.children,
                })}
            </ResizablePanel>
        </Show>
    );
}

/** Render a peek panel's title and close button. */
export function PeekHeader(
    properties: PeekElementProperties<JSX.HTMLAttributes<HTMLDivElement>>,
): JSX.Element {
    // close it with the button beside the title
    const control = usePeek();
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
                    aria-label={locale.render(t.context("action")`Close`)}
                    onClick={(event) => control.close(new OpenChange("close-press", event))}
                >
                    <Icon icon={xIcon} />
                </Button>
            </>
        ),
    });
}

/** Render the title of a peek's panel, which names the panel. */
export function PeekTitle(
    properties: PeekElementProperties<JSX.HTMLAttributes<HTMLHeadingElement>>,
): JSX.Element {
    const control = usePeek();

    return renderElement("h2", "peek-title", properties, styles.title, { id: control.titleId });
}

/** Render the body of a peek's panel below its header. */
export function PeekBody(
    properties: PeekElementProperties<JSX.HTMLAttributes<HTMLDivElement>>,
): JSX.Element {
    return renderElement("div", "peek-body", properties, styles.body);
}
