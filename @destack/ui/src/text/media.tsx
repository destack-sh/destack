import {
    EMBED_WIDTH,
    type ObjectRow,
    type ObjectType,
    Presentation,
    TextAlign,
    TextValue,
} from "@destack/object";
import type { Clock, Network } from "@destack/environment";
import { t } from "@destack/locale";
import { present } from "@destack/schema";
import { ObjectReference } from "@destack/sync";
import * as style from "@destack/style";
import { media } from "@destack/style/media.stylex";
import { surface } from "@destack/theme/surface";
import { color, radius, space, stroke } from "@destack/theme/tokens.stylex";
import {
    ActionRegistry,
    createMemo,
    createSignal,
    For,
    handle,
    type JSX,
    Show,
    untrack,
    useActions,
    useContext,
    useEnvironment,
    useLocale,
    useLookup,
    useObjects,
    useObjectAppearance,
    type LookupObject,
} from "@destack/view";
import { type TextBlockProperties, TextContext } from "./context.ts";
import { TextVoid } from "./flow.tsx";
import { frameMarker } from "./media.stylex.ts";
import {
    ObjectCardCover,
    ObjectCardHeader,
    ObjectCardLink,
    ObjectCardTitle,
} from "../object-card/index.ts";
import {
    ObjectChip,
    ObjectChipIcon,
    ObjectChipPreview,
    ObjectChipTitle,
    ObjectChipTrigger,
    useObjectNavigation,
} from "../object-chip/index.ts";
import { TextLinkMark } from "./span.tsx";
import { openItem } from "../action/index.ts";
import { Toolbar, ToolbarButton, ToolbarSeparator } from "../toolbar/index.ts";
import { Icon } from "../icon/index.ts";
import { ToggleGroup, ToggleGroupItem } from "../toggle-group/index.ts";
import { FileDialog } from "@destack/view/primitives/dialog";

/** The step an arrow key resizes an embed by, a tenth of the text's width. */
const WIDTH_STEP = 0.1;

/** The step a dragged width snaps to, a twentieth of the text's width. */
const WIDTH_SNAP = 0.05;

/** The width of an embedded object's card in pixels, as wide as its hover card. */
const CARD_WIDTH = 288;

/** The styles placing a figure across the text's width. */
const aligned = style.create({
    start: { alignItems: "start" },
    center: { alignItems: "center", marginInline: "auto" },
    end: { alignItems: "end", marginInlineStart: "auto" },
});

/** The styles of media blocks. */
const styles = style.create({
    // a card for a single-block embed
    card: {
        display: "flex",
        alignItems: "center",
        gap: space[2],
        paddingBlock: space[2],
        paddingInline: space[3],
        borderWidth: stroke.border,
        borderStyle: "solid",
        borderColor: color.border,
        borderRadius: radius[3],
        userSelect: "none",
    },
    // an object's card, as wide as elsewhere
    object: {
        inlineSize: "100%",
        maxInlineSize: CARD_WIDTH,
        userSelect: "none",
    },
    // a picture and its caption
    figure: {
        display: "flex",
        flexDirection: "column",
        margin: 0,
        userSelect: "none",
    },
    // a figure at a share of the text's width
    sized: (share: number) => ({
        inlineSize: `${share * 100}%`,
    }),
    // a frame as wide as its picture, so its controls sit on it
    frame: {
        position: "relative",
        inlineSize: "fit-content",
        maxInlineSize: "100%",
    },
    // a frame as wide as its sized figure
    frameFilled: {
        inlineSize: "100%",
    },
    // a bar at the picture's end edge, shown on hover and focus
    handle: {
        position: "absolute",
        insetBlock: space[2],
        insetInlineEnd: space[1],
        inlineSize: space[1],
        borderRadius: radius.full,
        backgroundColor: color.foreground,
        opacity: {
            default: 0,
            ":hover": { default: null, [media.hover]: 0.5 },
            ":focus-visible": 0.5,
        },
        cursor: "ew-resize",
        touchAction: "none",
    },
    // the tools over the picture's top end corner, shown on hover and focus
    tools: {
        position: "absolute",
        insetBlockStart: space[2],
        insetInlineEnd: space[2],
        padding: space.surfaceInset,
        opacity: {
            default: 0,
            [style.when.ancestor(":has(:focus-visible)", frameMarker)]: 1,
            [style.when.ancestor(":hover", frameMarker)]: { default: null, [media.hover]: 1 },
        },
    },
    // a picture as wide as its sized figure
    filled: {
        inlineSize: "100%",
    },
    picture: {
        display: "block",
        maxWidth: "100%",
        height: "auto",
        borderRadius: radius[2],
    },
    // a caption input, read as the caption until focused
    captionInput: {
        width: "100%",
        padding: 0,
        borderWidth: 0,
        backgroundColor: "transparent",
        color: color.mutedForeground,
        font: "inherit",
        outline: "none",
        "::placeholder": {
            color: color.mutedForeground,
            opacity: 0.6,
        },
    },
});

/** Render an image if it may load, else a link with its alt text. */
export function TextImageBlock(properties: TextBlockProperties): JSX.Element {
    const { allowsImage } = useContext(TextContext);
    const image = () => TextValue.image.parse(properties.block.value);

    return (
        <TextVoid block={properties.block}>
            <Show
                when={allowsImage(image().source)}
                fallback={
                    <p>
                        <TextLinkMark href={image().source}>
                            {image().alternative === "" ? image().source : image().alternative}
                        </TextLinkMark>
                    </p>
                }
            >
                <img data-slot="text-media" src={image().source} alt={image().alternative} />
            </Show>
        </TextVoid>
    );
}

/** Render an embedded object as its cover picture, else as a card. */
export function TextEmbedBlock(properties: TextBlockProperties): JSX.Element {
    // read the object and its cover
    const embed = () => TextValue.embed.parse(properties.block.value);
    const reference = createMemo(() => embed().object, {
        equals: (one, other) => ObjectReference.isSame(one, other),
    });
    const lookup = useLookup();
    const { editing, onValueChange } = useContext(TextContext);
    const [dragged, setDragged] = createSignal<number | undefined>(undefined);
    const [isCaptioning, setCaptioning] = createSignal(false, { ownedWrite: true });
    const width = () => dragged() ?? embed().width;
    const found = useObjects(() => [reference()]);
    const appearance = useObjectAppearance(reference);
    const picture = () => {
        // show the cover once the object and its appearance load
        const [object] = found();
        const presented = appearance();
        const cover = object?.type.presentation.cover;
        if (object === undefined || presented === undefined || cover === undefined) {
            return undefined;
        }
        const shown = Presentation.cover(object.type.presentation, object.row);
        if (shown === undefined) {
            return undefined;
        }

        // describe it by its caption, else its title
        const caption = Presentation.subtitle(object.type.presentation, object.row);

        return {
            object,
            source: lookup.address(object, cover.field, shown.file),
            caption,
            alternative: caption ?? presented.title,
        };
    };

    return (
        <TextVoid block={properties.block}>
            <Show
                when={picture()}
                fallback={<TextEmbedCard object={found()[0]} reference={reference()} />}
            >
                {(shown) => (
                    <figure
                        {...style.attrs(
                            styles.figure,
                            width() !== null && styles.sized(width() ?? 1),
                            aligned[embed().align],
                        )}
                    >
                        {/* Picture, with a handle resizing it while editing */}
                        <div
                            data-slot="text-media"
                            {...style.attrs(
                                styles.frame,
                                width() !== null && styles.frameFilled,
                                frameMarker,
                            )}
                        >
                            <TextEmbedPicture
                                block={properties.block}
                                source={shown().source}
                                alternative={shown().alternative}
                                isSized={width() !== null}
                                tools={
                                    <Show when={editing.isEditing && onValueChange()}>
                                        {(change) => (
                                            <>
                                                <TextEmbedAlign
                                                    align={embed().align}
                                                    onAlignChange={(align) =>
                                                        change()(properties.block, {
                                                            ...embed(),
                                                            align,
                                                        })
                                                    }
                                                />
                                                <ToolbarSeparator />
                                                <Show
                                                    when={
                                                        shown().object.type.presentation
                                                            .subtitle !== undefined &&
                                                        (shown().caption ?? "") === ""
                                                    }
                                                >
                                                    <TextEmbedCaptionButton
                                                        onPress={() => setCaptioning(true)}
                                                    />
                                                </Show>
                                            </>
                                        )}
                                    </Show>
                                }
                            />
                            <Show when={editing.isEditing && onValueChange()}>
                                {(change) => (
                                    <TextEmbedHandle
                                        width={width() ?? EMBED_WIDTH.max}
                                        onDrag={setDragged}
                                        onWidthChange={(share) => {
                                            // store a full width as the natural one
                                            setDragged(undefined);
                                            change()(properties.block, {
                                                ...embed(),
                                                width: share >= EMBED_WIDTH.max ? null : share,
                                            });
                                        }}
                                    />
                                )}
                            </Show>
                        </div>
                        {/* Caption input while editing one, else the caption */}
                        <Show
                            when={
                                editing.isEditing &&
                                ((shown().caption ?? "") !== "" || isCaptioning()) &&
                                shown().object.type.presentation.subtitle
                            }
                            fallback={
                                <Show when={shown().caption}>
                                    {(caption) => <figcaption>{caption()}</figcaption>}
                                </Show>
                            }
                        >
                            {(field) => (
                                <figcaption onFocusIn={() => setCaptioning(true)}>
                                    <TextEmbedCaption
                                        type={shown().object.type}
                                        row={shown().object.row}
                                        field={field()}
                                        isFocused={isCaptioning()}
                                        onClose={() => setCaptioning(false)}
                                    />
                                </figcaption>
                            )}
                        </Show>
                    </figure>
                )}
            </Show>
        </TextVoid>
    );
}

/** Render an embed's picture, opening the text's viewer on click. */
function TextEmbedPicture(properties: {
    readonly block: TextBlockProperties["block"];
    readonly source: string;
    readonly alternative: string;
    readonly isSized: boolean;
    readonly tools: JSX.Element;
}): JSX.Element {
    // list the picture in the text's viewer
    const { pictures } = useContext(TextContext);
    const { network, clock } = useEnvironment();
    const locale = useLocale();
    let image: HTMLImageElement | undefined;
    const picture = {
        key: untrack(() => properties.block.key),
        get source() {
            return properties.source;
        },
        get alternative() {
            return properties.alternative;
        },
        element: () => image,
    };
    const thumbnail = pictures.add(picture);

    return (
        <>
            {/* Image */}
            <img
                ref={[
                    (element: HTMLImageElement) => {
                        image = element;
                        thumbnail(element);
                    },
                    handle(openItem, { run: () => pictures.open(picture) }),
                ]}
                src={properties.source}
                alt={properties.alternative}
                loading="lazy"
                decoding="async"
                onDblClick={(event) => pictures.open(picture, event)}
                {...style.attrs(styles.picture, properties.isSized && styles.filled)}
            />

            {/* Tools and open button, shown on hover and focus */}
            <Toolbar
                aria-label={locale().render(t.context("label")`Image`)}
                xstyle={[surface.overlay, styles.tools]}
            >
                {properties.tools}
                <ToolbarButton
                    size="sm"
                    aria-label={locale().render(t.context("action")`Download`)}
                    onClick={(event) =>
                        void download(
                            event.currentTarget,
                            properties.source,
                            properties.alternative,
                            network,
                            clock,
                        ).catch(reportError)
                    }
                >
                    <Icon icon="download" />
                </ToolbarButton>
                <ToolbarButton
                    size="sm"
                    aria-label={locale().render(t`Open ${properties.alternative}`)}
                    onClick={(event) => pictures.open(picture, event)}
                >
                    <Icon icon="maximize-2" />
                </ToolbarButton>
            </Toolbar>
        </>
    );
}

/** Download a picture under its description. */
async function download(
    element: Element,
    source: string,
    name: string,
    network: Pick<Network, "fetch">,
    clock: Pick<Clock, "setTimeout">,
): Promise<void> {
    // read the picture with the page's session
    const response = await network.fetch(new Request(source, { credentials: "include" }));
    if (!response.ok) {
        throw new TypeError(
            `picture '${source}' is invalid: it answers '${String(response.status)}'`,
        );
    }

    // save it to the person's files
    new FileDialog(element.ownerDocument, clock).save(await response.blob(), name);
}

/** Render the tool that adds a caption. */
function TextEmbedCaptionButton(properties: {
    /** Open the caption. */
    readonly onPress: () => void;
}): JSX.Element {
    const locale = useLocale();

    return (
        <ToolbarButton
            size="sm"
            aria-label={locale().render(t.context("action")`Add a caption`)}
            onClick={() => properties.onPress()}
        >
            <Icon icon="captions" />
        </ToolbarButton>
    );
}

/** Set where an embed sits across the text's width. */
function TextEmbedAlign(properties: {
    /** Where it sits now. */
    readonly align: TextAlign;
    /** Store a new place. */
    readonly onAlignChange: (align: TextAlign) => void;
}): JSX.Element {
    // offer the three places, one always on
    const locale = useLocale();
    // NOTE #Incomplete: the labels say left and right, which a right-to-left locale reverses
    const labels = {
        start: t.context("action")`Align left`,
        center: t.context("action")`Align center`,
        end: t.context("action")`Align right`,
    };

    return (
        <ToggleGroup
            size="sm"
            aria-label={locale().render(t.context("label")`Alignment`)}
            value={properties.align}
            disallowEmptySelection
            onValueChange={(value) => properties.onAlignChange(TextAlign.parse(value))}
        >
            <For each={TextAlign.options}>
                {(align) => (
                    <ToggleGroupItem
                        value={align}
                        isIconOnly
                        aria-label={locale().render(labels[align])}
                    >
                        <Icon icon={`text-align-${align}`} />
                    </ToggleGroupItem>
                )}
            </For>
        </ToggleGroup>
    );
}

/** Resize an embed by its share of the text's width, by pointer or by arrow keys. */
function TextEmbedHandle(properties: {
    /** The share it takes now. */
    readonly width: number;
    /** Show a share while the pointer drags. */
    readonly onDrag: (share: number | undefined) => void;
    /** Store a new share. */
    readonly onWidthChange: (share: number) => void;
}): JSX.Element {
    // step the share by arrow keys, within bounds
    const locale = useLocale();
    const step = (by: number): void => {
        const share = Math.round((properties.width + by) / WIDTH_STEP) * WIDTH_STEP;
        properties.onWidthChange(Math.min(EMBED_WIDTH.max, Math.max(EMBED_WIDTH.min, share)));
    };

    return (
        <div
            {...style.attrs(styles.handle)}
            role="slider"
            tabindex="0"
            aria-label={locale().render(t.context("label")`Width`)}
            aria-valuemin={EMBED_WIDTH.min * 100}
            aria-valuemax={EMBED_WIDTH.max * 100}
            aria-valuenow={Math.round(properties.width * 100)}
            aria-valuetext={`${Math.round(properties.width * 100)}%`}
            onPointerDown={(event) => {
                // capture the pointer
                event.preventDefault();
                const bar = event.currentTarget;
                bar.setPointerCapture(event.pointerId);

                // show the share while it moves, and store it once it lifts
                const move = (moved: PointerEvent) =>
                    properties.onDrag(shareAt(bar, moved.clientX));
                const lift = (lifted: PointerEvent) => {
                    bar.removeEventListener("pointermove", move);
                    properties.onWidthChange(shareAt(bar, lifted.clientX));
                };
                bar.addEventListener("pointermove", move);
                bar.addEventListener("pointerup", lift, { once: true });
            }}
            onKeyDown={(event) => {
                // narrow it on the left arrow
                if (event.key === "ArrowLeft") {
                    event.preventDefault();
                    step(-WIDTH_STEP);
                }
                // widen it on the right arrow
                else if (event.key === "ArrowRight") {
                    event.preventDefault();
                    step(WIDTH_STEP);
                }
            }}
        />
    );
}

/** Read the snapped share of the text's width at a resize handle's pointer. */
function shareAt(bar: HTMLElement, clientX: number): number {
    // measure from the figure's start against the text's width
    const figure = present(bar.closest("figure"), "the embed's figure");
    const text = present(figure.parentElement, "the text around the embed");
    const share = (clientX - figure.getBoundingClientRect().left) / text.clientWidth;
    const snapped = Math.round(share / WIDTH_SNAP) * WIDTH_SNAP;

    return Math.min(EMBED_WIDTH.max, Math.max(EMBED_WIDTH.min, snapped));
}

/** Edit an embedded object's caption, writing it as the person types. */
function TextEmbedCaption(properties: {
    /** The object's type. */
    readonly type: ObjectType;
    /** The object's row. */
    readonly row: ObjectRow;
    /** The text field that captions it. */
    readonly field: string;
    /** Whether it takes the focus as it opens. */
    readonly isFocused: boolean;
    /** Close it as it loses the focus. */
    readonly onClose: () => void;
}): JSX.Element {
    // read the stored caption, empty while it has none
    const actions = useActions();
    const locale = useLocale();
    const stored = () => {
        const value = properties.row[properties.field];

        return typeof value === "string" ? value : "";
    };

    // show the text as typed until the focus leaves
    const [draft, setDraft] = createSignal<string>();
    const text = () => draft() ?? stored();

    // write a changed caption through the field's setter, and report a failed write
    const write = (element: HTMLInputElement): void => {
        // skip a caption left as it was
        const value = element.value.trim();
        const isSame = value === untrack(text).trim();
        setDraft(element.value);
        if (isSame) {
            return;
        }

        // run the setter on the embedded object
        const setter = properties.type.setter(properties.field);
        const target = present(setter.call?.target, `the target of '${setter.name}'`);
        const reference = properties.type.reference(properties.row.scope, properties.row.id);
        const input = { [target]: reference, [properties.field]: value };
        actions
            .run(setter, element, input)
            .catch((error: unknown) =>
                actions.fail(ActionRegistry.change(setter, input, null), error),
            );
    };

    return (
        <input
            ref={(element: HTMLInputElement) => {
                // take the focus as a person opens it
                if (untrack(() => properties.isFocused)) {
                    queueMicrotask(() => element.focus());
                }
            }}
            {...style.attrs(styles.captionInput)}
            value={text()}
            placeholder={locale().render(t.context("label")`Add a caption`)}
            aria-label={locale().render(t.context("label")`Caption`)}
            onInput={(event) => write(event.currentTarget)}
            onBlur={() => {
                setDraft(undefined);
                properties.onClose();
            }}
            onKeyDown={(event) => {
                // leave it on Enter or Escape, keeping the text
                if (event.key === "Enter" || event.key === "Escape") {
                    event.stopPropagation();
                    event.currentTarget.blur();
                }
            }}
        />
    );
}

/** Render an embedded object as its card, or its icon and title where no page opens. */
function TextEmbedCard(properties: {
    /** The object, absent while it loads and for one the person may not read. */
    readonly object: LookupObject | undefined;
    /** Its reference. */
    readonly reference: ObjectReference;
}): JSX.Element {
    const navigation = useObjectNavigation();
    const isLinked = () =>
        properties.object !== undefined && navigation.link(properties.reference) !== undefined;

    return (
        <Show
            when={isLinked()}
            fallback={
                <div data-slot="text-media" {...style.attrs(styles.card)}>
                    <ObjectChip reference={properties.reference}>
                        <ObjectChipTrigger>
                            <ObjectChipIcon />
                            <ObjectChipTitle />
                        </ObjectChipTrigger>
                        <ObjectChipPreview />
                    </ObjectChip>
                </div>
            }
        >
            <div data-slot="text-media" {...style.attrs(styles.object)}>
                <ObjectCardLink reference={properties.reference}>
                    <ObjectCardCover />
                    <ObjectCardHeader>
                        <ObjectCardTitle />
                    </ObjectCardHeader>
                </ObjectCardLink>
            </div>
        </Show>
    );
}

/** Render a bookmark card with its address. */
export function TextBookmarkBlock(properties: TextBlockProperties): JSX.Element {
    const bookmark = () => TextValue.bookmark.parse(properties.block.value);

    return (
        <TextVoid block={properties.block}>
            <div {...style.attrs(styles.card)}>
                <TextLinkMark href={bookmark().href}>{new URL(bookmark().href).host}</TextLinkMark>
            </div>
        </TextVoid>
    );
}
