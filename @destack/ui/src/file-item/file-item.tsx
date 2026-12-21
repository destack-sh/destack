import type { IconName } from "@destack/icon";
import { field } from "@destack/object";
import type { ObjectReference } from "@destack/sync";
import { type Localization, t } from "@destack/locale";
import * as style from "@destack/style";
import { media } from "@destack/style/media.stylex";
import { state } from "@destack/theme/state";
import { text } from "@destack/theme/text";
import { color, radius, size, space, stroke, swatch, weight } from "@destack/theme/tokens.stylex";
import { Icon, type IconProperties } from "@destack/ui/icon";
import {
    createContext,
    createSignal,
    createUniqueId,
    handle,
    type JSX,
    omit,
    Show,
    useContext,
    useLocale,
} from "@destack/view";
import { openItem, placeItems, removeItems, retryItem } from "../action/index.ts";
import { Button, type ButtonProperties } from "../button/index.ts";
import { ListState } from "../focus/index.ts";
import { Progress, ProgressCircle } from "../progress/index.ts";
import {
    contentOr,
    type ElementProperties,
    mergeProperties,
    renderElement,
} from "../render/index.ts";
import {
    FileItemContext,
    FileItemState,
    type FileItemLayout,
    type FileItemOptions,
    useFileItem,
} from "./state.ts";
import type { FileKind } from "./kind.ts";
import { describeReason } from "./limits.ts";
import { FileSize } from "@destack/object";
import {
    type ComponentProperties,
    defineComponent,
    type RenderProperties,
} from "@destack/view/declare";
import { surface } from "@destack/theme/surface";

/** The icon of each kind of file. */
const ICONS = {
    archive: "file-archive",
    audio: "file-audio",
    code: "file-code",
    image: "file-image",
    other: "file",
    pdf: "file-text",
    sheet: "file-spreadsheet",
    text: "file-text",
    video: "file-video",
} satisfies Record<FileKind, IconName>;

/** The longest extension that names a file's format, as `.webmanifest` would not. */
const EXTENSION_LENGTH = 5;

/** The layouts of a file, as a person chooses one. */
const FILE_ITEM_LAYOUTS = {
    row: { title: t.context("option")`Row` },
    card: { title: t.context("option")`Card` },
};

/** The properties people change in a file's controls and inspector. */
const FILE_ITEM_PROPERTIES = {
    layout: field
        .enum(FILE_ITEM_LAYOUTS)
        .labeled(t.context("label")`layout`)
        .described(t`Whether the file lies in a row or stands as a card, its group's by default.`)
        .optional(),
    size: field
        .enum({
            default: { title: t.context("option")`Default` },
            sm: { title: t.context("option")`Small` },
        })
        .labeled(t.context("label")`size`)
        .described(t`The size of its row or card.`)
        .default("default"),
};

/** The styles of a file and its elements. */
const styles = style.create({
    group: {
        display: "flex",
        flexDirection: "column",
        gap: space[2],
        minWidth: 0,
    },
    cards: {
        display: "grid",
        gridTemplateColumns: `repeat(auto-fill, minmax(min(calc(3 * ${size[4]}), calc(50% - ${space[2]})), 1fr))`,
        gap: space[3],
    },
    item: {
        position: "relative",
        isolation: "isolate",
        display: "flex",
        minWidth: 0,
        borderWidth: stroke.border,
        borderStyle: "solid",
        borderColor: color.border,
        borderRadius: radius[5],
        color: color.foreground,
    },
    // lay the hover layer over the card's fill
    opens: {
        backgroundImage: {
            default: null,
            ":hover": {
                default: null,
                [media.hover]: `linear-gradient(${color.hover}, ${color.hover})`,
            },
        },
    },
    failed: {
        borderColor: swatch.destructiveMark,
    },
    row: {
        alignItems: "center",
        gap: space[3],
        padding: space[2],
    },
    // lay a small row flat on its ground, as the link rows beside it
    rowSmall: {
        gap: space[2],
        padding: space[1],
        borderColor: "transparent",
        backgroundColor: "transparent",
        borderRadius: radius[3],
    },
    card: {
        flexDirection: "column",
        padding: space[2],
        gap: space[2],
    },
    open: {
        position: "absolute",
        zIndex: 1,
        inset: 0,
        borderRadius: "inherit",
        cursor: "pointer",
    },
    frame: {
        position: "relative",
        display: "flex",
        flexShrink: 0,
        alignItems: "center",
        justifyContent: "center",
        overflow: "hidden",
        borderRadius: radius[2],
        backgroundColor: color.muted,
        color: color.mutedForeground,
        fontSize: `calc(5 * ${space[1]})`,
    },
    frameFailed: {
        color: swatch.destructiveText,
    },
    frameRow: {
        width: size[3],
        height: size[3],
    },
    frameRowSmall: {
        width: size[2],
        height: size[2],
        borderRadius: radius[1],
        fontSize: space[4],
    },
    frameCard: {
        flexShrink: 1,
        width: "100%",
        minHeight: 0,
        aspectRatio: "1",
        fontSize: size[2],
    },
    picture: {
        width: "100%",
        height: "100%",
        objectFit: "cover",
    },
    waiting: {
        opacity: 0.5,
    },
    ring: {
        display: "block",
        position: "absolute",
        inset: 0,
        margin: "auto",
        width: `min(${space[6]}, 60%)`,
        height: `min(${space[6]}, 60%)`,
        borderRadius: radius.full,
        color: color.foreground,
    },
    ringCard: {
        width: space[8],
        height: space[8],
    },
    content: {
        display: "flex",
        flex: 1,
        flexDirection: "column",
        minWidth: 0,
    },
    contentCard: {
        flex: "none",
        paddingInline: space[1],
        paddingBlockEnd: space[1],
    },
    title: {
        overflow: "hidden",
        fontWeight: weight.medium,
        textOverflow: "ellipsis",
        unicodeBidi: "plaintext",
        whiteSpace: "nowrap",
    },
    description: {
        overflow: "hidden",
        color: color.mutedForeground,
        fontVariantNumeric: "tabular-nums",
        textOverflow: "ellipsis",
        unicodeBidi: "plaintext",
        whiteSpace: "nowrap",
    },
    error: {
        color: swatch.destructiveText,
        overflowWrap: "anywhere",
        whiteSpace: "normal",
    },
    actions: {
        display: "flex",
        flexShrink: 0,
        alignItems: "center",
        gap: space[1],
    },
    actionsCard: {
        position: "absolute",
        zIndex: 2,
        insetBlockStart: space[3],
        insetInlineEnd: space[3],
    },
    action: {
        position: "relative",
        zIndex: 2,
    },
    actionCard: {
        borderColor: color.border,
    },
});

/** The files of a group and the one of them with its Tab stop, null outside a group. */
const FileItemGroupContext = createContext<ListState | null>(null);

/** The layout of the nearest group of files, rows outside one. */
const FileItemLayoutContext = createContext<() => FileItemLayout>(() => "row");

/** The properties of an element of a file, with its own attributes. */
export type FileItemElementProperties<Element extends HTMLElement = HTMLDivElement> = Omit<
    JSX.HTMLAttributes<Element>,
    "class"
> &
    ElementProperties;

/** The properties of a file besides its declared ones: its file, handlers and attributes. */
export interface FileItemAttributes
    extends FileItemElementProperties, Omit<FileItemOptions, "layout" | "size"> {
    /** The object it stands for, which actions on its type take, absent for none. */
    readonly reference?: ObjectReference | undefined;
    /** Its parts, the usual ones by default. */
    readonly children?: JSX.Element;
}

/** Render a file of its parts: its picture or kind, name and size, and how far it is sent. */
export const FileItem = defineComponent({
    name: "fileItem",
    properties: FILE_ITEM_PROPERTIES,
    render(
        properties: RenderProperties<FileItemAttributes, typeof FILE_ITEM_PROPERTIES>,
    ): JSX.Element {
        // follow the file, listed in its group
        const group = useContext(FileItemGroupContext);
        const isGrouped = group !== null;
        const key = createUniqueId();
        let element: HTMLElement | undefined;
        group?.add({
            key,
            text: () => properties.file.name,
            isDisabled: () => false,
            element: () => element,
        });
        const groupLayout = useContext(FileItemLayoutContext);
        const item = mergeProperties(properties, {
            get layout() {
                return properties.layout ?? groupLayout();
            },
        });
        const file = new FileItemState(item, () => group === null || group.focus.isActive(key));
        const rest = omit(
            properties,
            "file",
            "source",
            "upload",
            "error",
            "layout",
            "size",
            "onOpen",
            "onRetry",
            "onRemove",
            "reference",
            "children",
        );
        const handlers = [
            placeItems({ targets: () => [key], reference: () => properties.reference }),
            handle(openItem, {
                isEnabled: () => file.isOpenable,
                run: () => opens(element)?.click(),
            }),
            handle(removeItems, {
                isEnabled: (place) => isGrouped && place === element && file.isRemovable,
                run: () => file.remove(),
            }),
            handle(retryItem, { isEnabled: () => file.isRetryable, run: () => file.retry() }),
        ];
        const isCard = (): boolean => file.layout === "card";
        const isSmall = (): boolean => file.size === "sm";
        const isSmallRow = (): boolean => isSmall() && !isCard();

        return renderElement(
            "div",
            "file-item",
            rest,
            () => [
                isSmall() ? text.xs : text.sm,
                [surface.card, styles.item],
                isCard() ? styles.card : styles.row,
                isSmallRow() && styles.rowSmall,
                file.isOpenable && styles.opens,
                file.isFailed && styles.failed,
                isGrouped && state.focus,
            ],
            {
                ref: [(target: HTMLElement) => (element = target), ...handlers],
                get tabindex() {
                    return group === null ? undefined : group.focus.isActive(key) ? 0 : -1;
                },
                onFocus: () => group?.focus.enter(key),
                onKeyDown: (event: KeyboardEvent & { readonly currentTarget: Element }) => {
                    // open it by Space, as a button does
                    const isOwn = isGrouped && event.target === event.currentTarget;
                    if (isOwn && event.key === " " && file.isOpenable) {
                        event.preventDefault();
                        opens(element)?.click();
                    }
                },
                get "data-layout"() {
                    return file.layout;
                },
                get "data-size"() {
                    return file.size;
                },
                get "data-state"() {
                    return file.status;
                },
                role: isGrouped ? "listitem" : undefined,
                get children() {
                    return (
                        <FileItemContext value={file}>
                            {contentOr(properties, () => (
                                <>
                                    <FileItemOpen />
                                    <FileItemMedia />
                                    <FileItemContent>
                                        <FileItemTitle />
                                        <Show when={!isSmallRow() || file.status !== "done"}>
                                            <FileItemDescription />
                                        </Show>
                                    </FileItemContent>
                                    <Show when={file.isRetryable || file.isRemovable}>
                                        <FileItemActions />
                                    </Show>
                                </>
                            ))}
                        </FileItemContext>
                    );
                },
            },
        );
    },
});

/** The properties of a file, its element's attributes included. */
export type FileItemProperties = ComponentProperties<typeof FileItem>;

/** Render what opens a file, over all of it but its buttons, nothing for one that does not open. */
export function FileItemOpen(properties: {
    /** Its label, to open the file by default. */
    readonly "aria-label"?: string;
    /** The StyleX styles applied after its own. */
    readonly xstyle?: style.Styles;
}): JSX.Element {
    // label it by the file, and leave the Tab stop of a group's file to the file
    const group = useContext(FileItemGroupContext);
    const item = useFileItem();
    const locale = useLocale();
    const part = {
        "data-slot": "file-item-open",
        get title() {
            return item.file.name;
        },
        get "aria-label"() {
            return properties["aria-label"] ?? locale().render(t`Open ${item.file.name}`);
        },
        get tabindex() {
            return group === null ? undefined : -1;
        },
        onClick: (event: MouseEvent) => item.open(event),
    };
    const styled = () => style.attributes([state.focus, styles.open, properties.xstyle]);

    return (
        <Show when={item.isOpenable}>
            <Show when={item.source()} fallback={<button type="button" {...part} {...styled()} />}>
                {(source) => (
                    <a href={source()} target="_blank" rel="noreferrer" {...part} {...styled()} />
                )}
            </Show>
        </Show>
    );
}

/** Render the frame of a file's picture or kind, with how far it is sent. */
export function FileItemMedia(properties: FileItemElementProperties): JSX.Element {
    // frame the caller's own media, such as a video's first picture, else the file's
    const item = useFileItem();
    const isCard = (): boolean => item.layout === "card";
    const isSmallRow = (): boolean => item.size === "sm" && !isCard();

    return renderElement(
        "div",
        "file-item-media",
        properties,
        () => [
            styles.frame,
            isCard() ? styles.frameCard : styles.frameRow,
            isSmallRow() && styles.frameRowSmall,
            item.isFailed && styles.frameFailed,
        ],
        {
            get children() {
                return contentOr(properties, () => (
                    <>
                        <FileItemPicture />
                        <FileItemProgress />
                    </>
                ));
            },
        },
    );
}

/** Render a file's picture, or its icon for another file or one the browser cannot show. */
export function FileItemPicture(properties: {
    /** What stands for a file without a picture, its icon by default. */
    readonly children?: JSX.Element;
    /** The StyleX styles applied after its own. */
    readonly xstyle?: style.Styles;
}): JSX.Element {
    // show the icon once the picture fails
    const item = useFileItem();
    const [broken, setBroken] = createSignal<string>();
    const picture = (): string | undefined =>
        item.kind === "image" && item.source() !== broken() ? item.source() : undefined;

    return (
        <Show
            when={picture()}
            fallback={contentOr(properties, () => (
                <FileItemIcon />
            ))}
        >
            {(source) => (
                <img
                    src={source()}
                    alt=""
                    loading="lazy"
                    decoding="async"
                    onError={() => setBroken(source())}
                    {...style.attributes([
                        styles.picture,
                        item.status !== "done" && styles.waiting,
                        properties.xstyle,
                    ])}
                />
            )}
        </Show>
    );
}

/** Render the icon of a file's kind, or a warning for a failed one, nothing while it is sent. */
export function FileItemIcon(
    properties: Omit<IconProperties, "icon"> & { readonly icon?: IconProperties["icon"] },
): JSX.Element {
    const item = useFileItem();

    return (
        <Show when={!item.isWaiting}>
            <Icon
                {...properties}
                icon={
                    properties.icon ??
                    (item.isFailed ? "triangle-exclamation-point" : ICONS[item.kind])
                }
            />
        </Show>
    );
}

/** Render how far a file is sent as a ring, nothing for one that is not on its way. */
export function FileItemProgress(properties: {
    /** Its label, to send the file by default. */
    readonly "aria-label"?: string;
    /** The StyleX styles applied after its own. */
    readonly xstyle?: style.Styles;
}): JSX.Element {
    // turn until the first part arrived
    const item = useFileItem();
    const locale = useLocale();
    const isStarting = (): boolean => item.share === 0 && item.status === "sending";

    return (
        <Show when={item.isWaiting}>
            <Progress
                data-slot="file-item-progress"
                aria-label={
                    properties["aria-label"] ?? locale().render(t`Sending ${item.file.name}`)
                }
                value={isStarting() ? undefined : Math.round(item.share * 100)}
                xstyle={[styles.ring, item.layout === "card" && styles.ringCard, properties.xstyle]}
            >
                <ProgressCircle />
            </Progress>
        </Show>
    );
}

/** Render a file's title and description, taking the row's free width. */
export function FileItemContent(properties: FileItemElementProperties): JSX.Element {
    const item = useFileItem();

    return renderElement("div", "file-item-content", properties, () => [
        styles.content,
        item.layout === "card" && styles.contentCard,
    ]);
}

/** Render a file's name, or another title. */
export function FileItemTitle(properties: FileItemElementProperties<HTMLSpanElement>): JSX.Element {
    const item = useFileItem();

    return renderElement("span", "file-item-title", properties, styles.title, {
        get title() {
            return item.file.name;
        },
        get children() {
            return contentOr(properties, () => item.file.name);
        },
    });
}

/** Render what a file is, how far it is sent or why it failed, or another description. */
export function FileItemDescription(
    properties: FileItemElementProperties<HTMLSpanElement>,
): JSX.Element {
    // tell a failure as it happens
    const item = useFileItem();
    const locale = useLocale();

    return renderElement(
        "span",
        "file-item-description",
        properties,
        () => [text.xs, styles.description, item.isFailed && styles.error],
        {
            get role() {
                return item.isFailed ? "alert" : undefined;
            },
            get children() {
                return contentOr(properties, () => describe(item, locale()));
            },
        },
    );
}

/** Render a file's buttons, to send it again and to remove it by default. */
export function FileItemActions(properties: FileItemElementProperties): JSX.Element {
    const item = useFileItem();

    return renderElement(
        "div",
        "file-item-actions",
        properties,
        () => [styles.actions, item.layout === "card" && styles.actionsCard],
        {
            get children() {
                return contentOr(properties, () => (
                    <>
                        <FileItemRetry />
                        <FileItemRemove />
                    </>
                ));
            },
        },
    );
}

/** Render a button of a file, framed over a card's picture. */
export function FileItemAction(properties: ButtonProperties): JSX.Element {
    const item = useFileItem();
    const rest = omit(properties, "xstyle", "variant", "size");

    return (
        <Button
            data-slot="file-item-action"
            tabindex={item.isActive ? undefined : -1}
            {...rest}
            variant={properties.variant ?? "ghost"}
            size={properties.size ?? "sm"}
            isIconOnly={properties.isIconOnly ?? true}
            xstyle={[
                styles.action,
                item.layout === "card" && [surface.card, styles.actionCard],
                properties.xstyle,
            ]}
        />
    );
}

/** Render the button that sends a failed file again, nothing for another. */
export function FileItemRetry(properties: ButtonProperties): JSX.Element {
    const item = useFileItem();
    const locale = useLocale();

    return (
        <Show when={item.isRetryable}>
            <FileItemAction
                data-slot="file-item-retry"
                aria-label={locale().render(t`Send ${item.file.name} again`)}
                {...mergeProperties({ onClick: () => item.retry() }, omit(properties, "children"))}
            >
                {contentOr(properties, () => (
                    <Icon icon="rotate-cw" />
                ))}
            </FileItemAction>
        </Show>
    );
}

/** Render the button that removes a file, nothing for one that stays. */
export function FileItemRemove(properties: ButtonProperties): JSX.Element {
    // move the focus to the file that takes its place, unless it moved elsewhere
    const item = useFileItem();
    const locale = useLocale();
    const remove = (event: MouseEvent): void => {
        // find the group before the file leaves it
        const removed =
            event.currentTarget instanceof Element
                ? event.currentTarget.closest("[data-slot=file-item]")
                : null;
        const group = removed?.parentElement;
        const at = [...(group?.children ?? [])].findIndex((each) => each === removed);
        item.remove();

        // take the button now at its place, else the one before
        queueMicrotask(() => {
            const left = group?.querySelectorAll<HTMLElement>("[data-slot=file-item-remove]");
            if (removed?.isConnected === false && document.activeElement === document.body) {
                (left?.[at] ?? left?.[at - 1])?.focus();
            }
        });
    };

    return (
        <Show when={item.isRemovable}>
            <FileItemAction
                data-slot="file-item-remove"
                aria-label={locale().render(t`Remove ${item.file.name}`)}
                {...mergeProperties({ onClick: remove }, omit(properties, "children"))}
            >
                {contentOr(properties, () => (
                    <Icon icon="x" />
                ))}
            </FileItemAction>
        </Show>
    );
}

/** The properties people change in a file group's controls and inspector. */
const FILE_ITEM_GROUP_PROPERTIES = {
    layout: field
        .enum(FILE_ITEM_LAYOUTS)
        .labeled(t.context("label")`layout`)
        .described(t`Whether its files lie in rows or as a grid of cards.`)
        .default("row"),
};

/** Render files as a list, in rows or as a grid of cards. */
export const FileItemGroup = defineComponent({
    name: "fileItemGroup",
    properties: FILE_ITEM_GROUP_PROPERTIES,
    render(
        properties: RenderProperties<FileItemElementProperties, typeof FILE_ITEM_GROUP_PROPERTIES>,
    ): JSX.Element {
        // move one Tab stop through the files with the arrow keys
        const locale = useLocale();
        const list = new ListState({ orientation: "both", isLooping: false, isTypeahead: true });

        return (
            <FileItemGroupContext value={list}>
                <FileItemLayoutContext value={() => properties.layout}>
                    {renderElement(
                        "div",
                        "file-item-group",
                        omit(properties, "layout"),
                        () => [styles.group, properties.layout === "card" && styles.cards],
                        {
                            role: "list",
                            onKeyDown: (event: KeyboardEvent) => {
                                // leave keys a file's own buttons take
                                const isItem =
                                    event.target instanceof Element &&
                                    event.target.matches("[data-slot=file-item]");
                                if (isItem && !event.defaultPrevented) {
                                    // move by rows among cards, and in order along a list
                                    if (properties.layout === "card") {
                                        list.moveAcross(event, locale().direction);
                                    } else {
                                        list.focus.move(event, locale().direction);
                                    }
                                }
                            },
                            onFocusOut: (event: FocusEvent & { readonly currentTarget: Element }) =>
                                list.focus.focusOut(event),
                        },
                    )}
                </FileItemLayoutContext>
            </FileItemGroupContext>
        );
    },
});

/** The properties of a group of files, their native attributes included. */
export type FileItemGroupProperties = ComponentProperties<typeof FileItemGroup>;

/** Find what opens a file, which the browser follows as it does a link. */
function opens(item: HTMLElement | undefined): HTMLElement | null {
    return item?.querySelector<HTMLElement>("[data-slot=file-item-open]") ?? null;
}

/** Write why a file could not be sent: in the app's words, as a refusal, or as its upload ended. */
function describeFailure({ error, reason }: FileItemState, locale: Localization): string {
    if (typeof error === "string") {
        return error;
    } else if (error !== undefined) {
        return describeReason(error, locale);
    }

    return locale.render(
        reason === "connection"
            ? t.context("option")`Connection lost`
            : t.context("option")`Not sent`,
    );
}

/** Write what a file is, how far it is sent, or why it failed. */
function describe(item: FileItemState, locale: Localization): string {
    // write why it failed, or how far it is
    const { file, status } = item;
    if (item.isFailed) {
        return describeFailure(item, locale);
    } else if (item.isWaiting) {
        const word = locale.render(
            status === "paused" ? t.context("option")`Paused` : t.context("option")`Sending`,
        );

        return item.share === 0
            ? word
            : `${word} · ${locale.number(item.share, { style: "percent" })}`;
    }

    // write its extension as people call its format, and its size
    const dot = file.name.lastIndexOf(".");
    const extension = dot > 0 ? file.name.slice(dot + 1) : "";
    const written = FileSize.write(file.size, locale.number);

    return extension === "" || extension.length > EXTENSION_LENGTH
        ? written
        : `${extension.toUpperCase()} · ${written}`;
}
