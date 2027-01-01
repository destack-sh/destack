import { argument, t } from "@destack/locale";
import type { ScreenSize, ScreenWidget } from "@destack/object";
import { DeclarationReference } from "@destack/package/declare";
import * as style from "@destack/style";
import { color, space, weight } from "@destack/theme/tokens.stylex";
import { AsyncBoundary, BoundaryFailure } from "../boundary/index.ts";
import { Button } from "../button/index.ts";
import { FrameHeader } from "../frame/index.ts";
import { HeaderActions, HeaderTitle } from "../header/index.ts";
import { Icon } from "../icon/index.ts";
import { Inspector } from "../inspector/index.ts";
import { isRenderedAtOnce, onNear } from "../near/near.ts";
import { WidgetContent, WidgetGallery, WidgetGalleryItem, WidgetPreview } from "../widget/index.ts";
import {
    createContext,
    createSignal,
    For,
    type JSX,
    Show,
    untrack,
    useContext,
    useLocale,
} from "@destack/view";
import type { Widget } from "@destack/view/declare";
import type { ScreenArrangement } from "./arrangement.ts";

/** The cells of every preview: few columns, so the text stays readable at half a panel's width. */
const PREVIEW: ScreenSize = { columns: 3, rows: 4 };

/** The styles of a gallery. */
const styles = style.create({
    // stretch a section across the gallery
    section: {
        display: "flex",
        flexDirection: "column",
        gap: space[3],
        gridColumn: "1 / -1",
        marginBlockStart: space[4],
    },
    heading: { color: color.foreground, fontWeight: weight.medium },
});

/** The widget whose gallery renders, and the screen that gets the widget. */
const ScreenGalleryContext = createContext<{
    /** The screen. */
    readonly arrangement: ScreenArrangement;
    /** The widget. */
    readonly widget: Widget;
}>();

/** Render the widgets a person adds, each as on the screen. */
export function ScreenGallery(properties: {
    /** The screen. */
    readonly arrangement: ScreenArrangement;
    /** The widgets. */
    readonly widgets: readonly Widget[];
}): JSX.Element {
    const locale = useLocale();
    const arrangement = untrack(() => properties.arrangement);

    return (
        <>
            <FrameHeader>
                <HeaderTitle>{locale().render(t.context("title")`Widgets`)}</HeaderTitle>
                <HeaderActions>
                    {/* The screen that code defines */}
                    <Show when={arrangement.isChanged()}>
                        <Button
                            variant="ghost"
                            size="sm"
                            isIconOnly
                            aria-label={locale().render(t.context("action")`Reset screen`)}
                            onClick={arrangement.reset}
                        >
                            <Icon icon="rotate-ccw" />
                        </Button>
                    </Show>
                </HeaderActions>
            </FrameHeader>
            <Inspector>
                <WidgetGallery>
                    <For each={properties.widgets}>
                        {(widget) => (
                            <ScreenGalleryContext value={{ arrangement, widget }}>
                                <Show when={widget.gallery} fallback={<ScreenGalleryItem />} keyed>
                                    {(Gallery) => (
                                        <AsyncBoundary fallback={null} failure={BoundaryFailure}>
                                            <Gallery />
                                        </AsyncBoundary>
                                    )}
                                </Show>
                            </ScreenGalleryContext>
                        )}
                    </For>
                </WidgetGallery>
            </Inspector>
        </>
    );
}

/** Render a title over several entries of a widget's gallery. */
export function ScreenGallerySection(properties: {
    /** The title. */
    readonly title: string;
    /** The entries. */
    readonly children: JSX.Element;
}): JSX.Element {
    return (
        <section aria-label={properties.title} {...style.attrs(styles.section)}>
            <div {...style.attrs(styles.heading)}>{properties.title}</div>
            <WidgetGallery>{properties.children}</WidgetGallery>
        </section>
    );
}

/** Render a widget that a person adds, with some of the properties set. */
export function ScreenGalleryItem(properties: {
    /** The title, the widget's by default. */
    readonly title?: string;
    /** The size on the screen, the widget's by default. */
    readonly size?: ScreenSize;
    /** The properties to set, none by default. */
    readonly values?: ScreenWidget["properties"];
}): JSX.Element {
    // describe the widget as the screen stores one
    const locale = useLocale();
    const { arrangement, widget } = useContext(ScreenGalleryContext);
    const { component: Content, ground, sizes } = widget;
    const name = () => properties.title ?? locale().render(widget.title);
    const entry = () => ({
        widget: DeclarationReference.of(widget),
        size: properties.size ?? sizes.default,
        ground,
        properties: properties.values ?? {},
    });
    const add = () => arrangement.add(entry());

    // leave the title to the name below the preview
    const values = () =>
        widget.values({
            ...entry().properties,
            ...("title" in widget.properties ? { title: false } : {}),
        });

    // draw the content once a person scrolls near
    const [element, setElement] = createSignal<HTMLElement>();
    const [isNear, setNear] = createSignal(isRenderedAtOnce(), { ownedWrite: true });
    onNear(element, () => void setNear(true));

    return (
        <WidgetGalleryItem
            title={name()}
            label={locale().render(t.context("action")`Add ${argument("widget")}`, {
                widget: name(),
            })}
            onAdd={add}
        >
            <WidgetPreview
                size={PREVIEW}
                landing={entry().size}
                widget={JSON.stringify(entry())}
                variant="card"
                onClick={add}
            >
                <Show when={isNear()} fallback={<div ref={setElement} />}>
                    <AsyncBoundary fallback={null} failure={BoundaryFailure}>
                        <WidgetContent>
                            <Content {...values()} />
                        </WidgetContent>
                    </AsyncBoundary>
                </Show>
            </WidgetPreview>
        </WidgetGalleryItem>
    );
}
