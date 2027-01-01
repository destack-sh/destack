import { field } from "@destack/object";
import { type Localization, t } from "@destack/locale";
import * as style from "@destack/style";
import { media } from "@destack/style/media.stylex";
import { state } from "@destack/theme/state";
import { text } from "@destack/theme/text";
import {
    color,
    motion,
    radius,
    size,
    space,
    stroke,
    swatch,
    weight,
} from "@destack/theme/tokens.stylex";
import { Icon } from "@destack/ui/icon";
import {
    createEffect,
    createSignal,
    For,
    handle,
    type JSX,
    merge,
    omit,
    Show,
    untrack,
    useActions,
    useLocale,
} from "@destack/view";
import { createDropzone } from "@destack/view/primitives/upload";
import { contentOr, type ElementProperties, renderElement } from "../render/index.ts";
import { attachFiles } from "../action/index.ts";
import { useFieldState } from "../field/state.ts";
import {
    describeLimits,
    describeRefusal,
    type FileLimits,
    type Refusal,
} from "../file-item/index.ts";
import { visuallyHiddenStyle } from "../visually-hidden/index.ts";
import {
    DropzoneContext,
    DropzoneState,
    type DropzoneOptions,
    fileOf,
    useDropzone,
} from "./state.ts";
import {
    type ComponentProperties,
    defineComponent,
    type RenderProperties,
} from "@destack/view/declare";
import { surfaces } from "@destack/theme/surface.stylex";
import { safeArea } from "../shell/bands.stylex.ts";

/** What a zone that sets nothing takes, and how it looks. */
const DEFAULTS: Required<
    Pick<
        RenderProperties<DropzoneAttributes, typeof DROPZONE_PROPERTIES>,
        "limits" | "multiple" | "target"
    >
> = {
    limits: {},
    multiple: false,
    target: "zone",
};

/** The styles of a zone and its elements. */
const styles = style.create({
    zone: {
        position: "relative",
        isolation: "isolate",
        minWidth: 0,
    },
    outline: {
        display: "flex",
        alignItems: "center",
        borderWidth: stroke.border,
        borderStyle: "dashed",
        borderColor: color.border,
        borderRadius: radius[3],
        color: color.foreground,
        transitionProperty: "background-color, border-color, box-shadow",
        transitionDuration: motion.durationShort,
        transitionTimingFunction: motion.easingStandard,
    },
    tall: {
        flexDirection: "column",
        justifyContent: "center",
        gap: space[3],
        padding: space[6],
        textAlign: "center",
    },
    row: {
        gap: space[3],
        padding: space[2],
    },
    opens: {
        backgroundColor: {
            default: "transparent",
            ":hover": { default: null, [media.hover]: color.hover },
        },
    },
    // show where files may go while they are dragged over the page
    near: {
        borderColor: "transparent",
        outlineWidth: stroke.ring,
        outlineStyle: "dashed",
        outlineColor: { default: swatch.accentMark, [media.forcedColors]: "Highlight" },
        outlineOffset: `calc(-1 * ${stroke.ring})`,
    },
    // fill the zone under the files with the accent
    dragging: {
        borderColor: { default: swatch.accentMark, [media.forcedColors]: "Highlight" },
        borderStyle: "solid",
        boxShadow: `inset 0 0 0 calc(${stroke.ring} - ${stroke.border}) ${swatch.accentMark}`,
        backgroundColor: swatch.accentTint,
    },
    rejecting: {
        borderColor: { default: swatch.destructiveMark, [media.forcedColors]: "CanvasText" },
        backgroundColor: "transparent",
        color: swatch.destructiveText,
    },
    disabled: {
        opacity: 0.5,
    },
    open: {
        position: "absolute",
        zIndex: 1,
        inset: 0,
        borderRadius: "inherit",
    },
    overlay: {
        position: "absolute",
        zIndex: 2,
        inset: 0,
        display: "flex",
        flexDirection: "column",
        alignItems: "center",
        justifyContent: "center",
        gap: space[2],
        borderWidth: stroke.ring,
        borderStyle: "dashed",
        borderColor: { default: swatch.accentMark, [media.forcedColors]: "Highlight" },
        borderRadius: "inherit",
        backgroundColor: swatch.accentTint,
        color: swatch.accentTintText,
        fontWeight: weight.medium,
        pointerEvents: "none",
    },
    // ring a zone while files are over the page
    overlayNear: {
        backgroundColor: "transparent",
    },
    overlayPage: {
        position: "fixed",
        zIndex: 50,
        // stand clear of a notch and a home indicator
        insetBlockStart: `max(${space[3]}, ${safeArea.top})`,
        insetBlockEnd: `max(${space[3]}, ${safeArea.bottom})`,
        insetInline: space[3],
        gap: space[3],
        borderWidth: stroke.ring,
        borderRadius: radius[5],
        boxShadow: `0 0 0 ${space[3]} ${surfaces.ground}`,
    },
    overlayReject: {
        borderColor: { default: swatch.destructiveMark, [media.forcedColors]: "Highlight" },
        backgroundColor: swatch.destructiveTint,
        color: swatch.destructiveTintText,
    },
    frame: {
        display: "flex",
        flexShrink: 0,
        alignItems: "center",
        justifyContent: "center",
        width: size[3],
        height: size[3],
        borderRadius: radius[2],
        backgroundColor: color.muted,
        color: color.mutedForeground,
    },
    // match the icon size of an idle zone
    glyph: {
        fontSize: `calc(5 * ${space[1]})`,
    },
    content: {
        display: "flex",
        flexDirection: "column",
        minWidth: 0,
        textWrap: "balance",
    },
    title: {
        fontWeight: weight.medium,
    },
    hint: {
        color: color.mutedForeground,
    },
    line: {
        display: "block",
    },
    refusal: {
        overflowWrap: "anywhere",
        color: swatch.destructiveText,
    },
});

/** The look of a zone: a dashed box, or none, as around a page or a message's text. */
export type DropzoneVariant = "outline" | "plain";

/** The size of a zone: the default, or small in one row. */
export type DropzoneSize = "default" | "sm";

/** Where files may be dropped and pasted: on the zone, or anywhere in its view. */
export type DropzoneTarget = "zone" | "page";

/** The properties of an element of a zone, with its own attributes. */
export type DropzoneElementProperties<Element extends HTMLElement = HTMLDivElement> = Omit<
    JSX.HTMLAttributes<Element>,
    "class"
> &
    ElementProperties;

/** The properties people change in a dropzone's controls and inspector. */
const DROPZONE_PROPERTIES = {
    variant: field
        .enum({
            outline: { title: t.context("option")`Outline` },
            plain: { title: t.context("option")`Plain` },
        })
        .labeled(t.context("label")`variant`)
        .described(t`Whether it is a dashed box, or none, as around a page or a message.`)
        .default("outline"),
    size: field
        .enum({
            default: { title: t.context("option")`Default` },
            sm: { title: t.context("option")`Small` },
        })
        .labeled(t.context("label")`size`)
        .described(t`A box at full height, or a small one in one row.`)
        .default("default"),
    disabled: field
        .boolean()
        .labeled(t.context("label")`disabled`)
        .described(t`Takes no file now.`)
        .default(false),
};

/** The properties of a zone besides its declared ones: its limits, files and handlers. */
export interface DropzoneAttributes
    extends
        Omit<DropzoneElementProperties, "onError" | "onReset">,
        Omit<DropzoneOptions, "limits" | "multiple" | "disabled"> {
    /** The media types, sizes and number of files it takes, every file by default. */
    readonly limits?: FileLimits;
    /** Whether it takes several files, one by default. */
    readonly multiple?: boolean;
    /** Whether its form submits only with a file. */
    readonly required?: boolean;
    /** The id of the form that submits its files, the one around it by default. */
    readonly form?: string;
    /** Whether a person chooses and drops folders, whose files it takes. */
    readonly directory?: boolean;
    /** The camera a phone takes a picture with, in place of choosing a file. */
    readonly capture?: "user" | "environment";
    /** Handle dropped folders that cannot be read, or have more than 10,000 files. */
    readonly onError?: (error: unknown) => void;
    /** Where files may be dropped and pasted, on the zone by default. */
    readonly target?: DropzoneTarget;
    /** Its parts, or what it stands around, the usual parts by default. */
    readonly children?: JSX.Element;
}

/** Render a zone that takes files dropped, pasted or chosen, and says why it refuses one. */
export const Dropzone = defineComponent({
    name: "dropzone",
    properties: DROPZONE_PROPERTIES,
    render(
        properties: RenderProperties<DropzoneAttributes, typeof DROPZONE_PROPERTIES>,
    ): JSX.Element {
        // take every file, one at a time, unless it sets otherwise
        const formField = useFieldState();
        const given = merge(DEFAULTS, properties);
        const zone = merge(given, {
            get disabled() {
                return given.disabled || formField?.isDisabled() === true;
            },
        });
        const rest = omit(
            zone,
            "onFiles",
            "onRefuse",
            "onError",
            "onReset",
            "validate",
            "files",
            "limits",
            "multiple",
            "name",
            "required",
            "form",
            "directory",
            "capture",
            "target",
            "variant",
            "size",
            "disabled",
            "children",
        );
        const actions = useActions();
        const dropzone = createDropzone({
            isReadingFolders: () => zone.directory === true,
            onDrop: (dropped) => drop.take(dropped),
            onError: (error) => zone.onError?.(error),
        });
        const [isNear, setNear] = createSignal(false, { ownedWrite: true });
        const drop = new DropzoneState(zone, dropzone.isDragging, dropzone.offered, isNear);
        const paste = (event: ClipboardEvent): void => {
            // leave what a zone or a field inside took
            const pasted = [...(event.clipboardData?.files ?? [])];
            if (pasted.length > 0 && !event.defaultPrevented) {
                event.preventDefault();
                drop.take(pasted.map((file) => fileOf(file)));
            }
        };
        const [part, setPart] = createSignal<HTMLElement | undefined>(undefined, {
            ownedWrite: true,
        });
        const pasteInView = (event: ClipboardEvent): void => {
            // take a paste in the zone's own view, or one without a focus
            const { target } = event;
            const own = part();
            const isOwn =
                target === document.body ||
                (target instanceof Element &&
                    own !== undefined &&
                    actions.nearest(target) === actions.nearest(own));
            if (isOwn) {
                paste(event);
            }
        };
        const reset = (): void => drop.reset();
        const isOutline = (): boolean => zone.variant === "outline";
        const isPage = (): boolean => zone.target === "page";

        // take files dropped and pasted anywhere in the zone's view
        createEffect(
            () => (isPage() ? part() : undefined),
            (own) => {
                if (own === undefined) {
                    return undefined;
                }
                dropzone.ref(actions.nearest(own).element ?? document.documentElement);
                document.addEventListener("paste", pasteInView);

                return () => document.removeEventListener("paste", pasteInView);
            },
        );

        // follow files dragged over the page until they drop or leave the window
        const enter = (event: DragEvent) =>
            setNear(event.dataTransfer?.types.includes("Files") === true);
        const leave = (event: DragEvent) => event.relatedTarget === null && setNear(false);
        const end = () => setNear(false);
        createEffect(
            () => true,
            () => {
                // listen on the document until the zone goes
                const controller = new AbortController();
                const { signal } = controller;
                document.addEventListener("dragenter", enter, { signal });
                document.addEventListener("dragleave", leave, { signal });
                document.addEventListener("drop", end, { signal });
                document.addEventListener("dragend", end, { signal });

                return () => controller.abort();
            },
        );

        // submit the files there are, and forget them as the form resets
        createEffect(
            () => ({ files: drop.files, name: zone.name }),
            ({ files, name }) => (name === undefined ? undefined : drop.submit(files)),
        );
        createEffect(
            () => ({ name: zone.name, form: zone.form }),
            ({ name }) => {
                // listen to the form of a zone with a name
                const form = name === undefined ? null : (input?.form ?? null);
                form?.addEventListener("reset", reset);

                return () => form?.removeEventListener("reset", reset);
            },
        );

        // tell the files added and removed
        const locale = useLocale();
        const [announcement, setAnnouncement] = createSignal("", { ownedWrite: true });
        let known = untrack(() => drop.files);
        createEffect(
            () => drop.files,
            (files) => {
                // compare with the files before, in the current language
                setAnnouncement(changeOf(files, known, untrack(locale)));
                known = files;
            },
        );
        let input: HTMLInputElement | undefined;

        return renderElement(
            "div",
            "dropzone",
            rest,
            () => [
                styles.zone,
                isOutline() && text.sm,
                isOutline() && styles.outline,
                isOutline() && (zone.size === "sm" ? styles.row : styles.tall),
                isOutline() && !zone.disabled && styles.opens,
                isOutline() && drop.isNear && !drop.isDragging && styles.near,
                isOutline() && drop.isDragging && styles.dragging,
                isOutline() && drop.drag === "reject" && styles.rejecting,
                zone.disabled && styles.disabled,
            ],
            {
                ref: [
                    setPart,
                    (element: HTMLElement) => (isPage() ? undefined : dropzone.ref(element)),
                    handle(attachFiles, {
                        isEnabled: () => !zone.disabled,
                        run: () => drop.choose(),
                    }),
                ],
                get "data-variant"() {
                    return zone.variant;
                },
                get "data-size"() {
                    return zone.size;
                },
                get "data-dragging"() {
                    return drop.isDragging ? "" : undefined;
                },
                get "data-near"() {
                    return drop.isNear ? "" : undefined;
                },
                get "data-drag"() {
                    return drop.drag;
                },
                onPaste: (event: ClipboardEvent) => (isPage() ? undefined : paste(event)),
                get children() {
                    return (
                        <>
                            <input
                                ref={(element) => {
                                    input = element;
                                    drop.attach(element);
                                }}
                                type="file"
                                tabindex={-1}
                                aria-hidden={zone.required === true ? undefined : "true"}
                                aria-label={
                                    zone.required === true ? titleOf(drop, locale()) : undefined
                                }
                                accept={zone.limits.accept?.join(",") ?? ""}
                                multiple={zone.multiple}
                                name={zone.name}
                                form={zone.form}
                                required={zone.required === true}
                                disabled={zone.disabled}
                                capture={zone.capture}
                                webkitdirectory={zone.directory === true}
                                onChange={() => drop.read()}
                                {...style.attrs(visuallyHiddenStyle())}
                            />
                            <span role="status" {...style.attrs(visuallyHiddenStyle())}>
                                {announcement()}
                            </span>
                            <DropzoneContext value={drop}>
                                {contentOr(properties, () => (
                                    <>
                                        <DropzoneOpen />
                                        <DropzoneMedia />
                                        <DropzoneContent>
                                            <DropzoneTitle />
                                            <DropzoneHint />
                                            <DropzoneRefusal />
                                        </DropzoneContent>

                                        {/* Label over the zone the files are over */}
                                        <Show when={drop.isDragging}>
                                            <DropzoneOverlay />
                                        </Show>
                                    </>
                                ))}
                            </DropzoneContext>
                        </>
                    );
                },
            },
        );
    },
});

/** The properties of a zone, its element's attributes included. */
export type DropzoneProperties = ComponentProperties<typeof Dropzone>;

/** Render what opens the picker, over all of a zone. */
export function DropzoneOpen(
    properties: DropzoneElementProperties<HTMLButtonElement>,
): JSX.Element {
    // label it by what the zone asks for and takes
    const zone = useDropzone();
    const locale = useLocale();
    const formField = useFieldState();

    return renderElement("button", "dropzone-open", properties, [state.focus, styles.open], {
        type: "button",
        get id() {
            return formField?.id;
        },
        get "aria-labelledby"() {
            return formField === null ? undefined : `${formField.labelId} ${formField.id}`;
        },
        get "aria-describedby"() {
            return formField?.attributes()["aria-describedby"];
        },
        get "aria-invalid"() {
            return formField?.attributes()["aria-invalid"];
        },
        get "aria-label"() {
            return [titleOf(zone, locale()), describeLimits(zone.limits, locale())]
                .filter((each) => each !== "")
                .join(". ");
        },
        get disabled() {
            return zone.isDisabled;
        },
        onClick: () => zone.choose(),
    });
}

/** Render a button that opens the picker, such as a paper clip beside a message's text. */
export function DropzoneTrigger(
    properties: DropzoneElementProperties<HTMLButtonElement>,
): JSX.Element {
    const zone = useDropzone();

    return renderElement("button", "dropzone-trigger", properties, null, {
        type: "button",
        get disabled() {
            return zone.isDisabled;
        },
        onClick: () => zone.choose(),
    });
}

/** Render the frame of a zone's icon. */
export function DropzoneMedia(properties: DropzoneElementProperties): JSX.Element {
    const zone = useDropzone();

    return renderElement("div", "dropzone-media", properties, [styles.frame, styles.glyph], {
        get children() {
            return contentOr(properties, () => (
                <Icon icon={zone.drag === "reject" ? "ban" : "upload"} />
            ));
        },
    });
}

/** Render a zone's title, hint and refusal. */
export function DropzoneContent(properties: DropzoneElementProperties): JSX.Element {
    return renderElement("div", "dropzone-content", properties, styles.content);
}

/** Render what a zone asks for, to drop or choose a file by default. */
export function DropzoneTitle(properties: DropzoneElementProperties<HTMLSpanElement>): JSX.Element {
    const zone = useDropzone();
    const locale = useLocale();

    return renderElement("span", "dropzone-title", properties, styles.title, {
        get children() {
            return contentOr(properties, () =>
                zone.drag === "reject"
                    ? locale().render(t`These files do not fit`)
                    : titleOf(zone, locale()),
            );
        },
    });
}

/** Render what a zone's limits take, nothing for one without. */
export function DropzoneHint(properties: DropzoneElementProperties<HTMLSpanElement>): JSX.Element {
    const zone = useDropzone();
    const locale = useLocale();

    return renderElement("span", "dropzone-hint", properties, [text.sm, styles.hint], {
        get children() {
            return contentOr(properties, () => describeLimits(zone.limits, locale()));
        },
    });
}

/** The properties of a zone's refusals, with their element's attributes. */
export interface DropzoneRefusalProperties extends Omit<
    DropzoneElementProperties<HTMLSpanElement>,
    "children"
> {
    /** Write the files it refused, each on its line by default. */
    readonly children?: (refusals: readonly Refusal[]) => JSX.Element;
}

/** Render why a zone refused files, told as it does. */
export function DropzoneRefusal(properties: DropzoneRefusalProperties): JSX.Element {
    // write each in the person's language
    const zone = useDropzone();
    const locale = useLocale();

    return renderElement(
        "span",
        "dropzone-refusal",
        omit(properties, "children"),
        [text.sm, styles.refusal],
        {
            role: "alert",
            get children() {
                return (
                    properties.children?.(zone.refusals) ?? (
                        <For each={zone.refusals}>
                            {(refusal) => (
                                <span {...style.attrs(styles.line)}>
                                    {describeRefusal(refusal, locale())}
                                </span>
                            )}
                        </For>
                    )
                );
            },
        },
    );
}

/** The properties of what stands over a zone, with its element's attributes. */
export interface DropzoneOverlayProperties extends DropzoneElementProperties {
    /** What it stands over, the zone by default. */
    readonly target?: DropzoneTarget;
}

/** Render what stands over a zone or the page while files are dragged over it. */
export function DropzoneOverlay(properties: DropzoneOverlayProperties): JSX.Element {
    // tell by the drag whether the files fit
    const zone = useDropzone();
    const locale = useLocale();
    const isRejecting = (): boolean => zone.drag === "reject";

    return (
        <Show when={zone.isDragging || (zone.isNear && properties.target !== "page")}>
            {renderElement(
                "div",
                "dropzone-overlay",
                omit(properties, "target"),
                () => [
                    properties.target === "page" ? text.lg : text.sm,
                    styles.overlay,
                    !zone.isDragging && styles.overlayNear,
                    properties.target === "page" && styles.overlayPage,
                    isRejecting() && styles.overlayReject,
                ],
                {
                    // label the zone only while the files are over it
                    get children() {
                        if (!zone.isDragging) {
                            return undefined;
                        }

                        return contentOr(properties, () => (
                            <>
                                <Icon
                                    icon={isRejecting() ? "ban" : "upload"}
                                    xstyle={styles.glyph}
                                />
                                {locale().render(
                                    isRejecting() ? t`These files do not fit` : t`Drop to add`,
                                )}
                            </>
                        ));
                    },
                },
            )}
        </Show>
    );
}

/** Write which files were added, else removed, empty for no change. */
function changeOf(files: readonly File[], before: readonly File[], locale: Localization): string {
    // compare the files
    const added = files.filter((file) => !before.includes(file));
    const removed = before.filter((file) => !files.includes(file));
    const names = (changed: readonly File[]) => locale.list(changed.map(({ name }) => name));
    if (added.length > 0) {
        return locale.render(t`Added ${names(added)}`);
    }

    return removed.length > 0 ? locale.render(t`Removed ${names(removed)}`) : "";
}

/** Write what a zone asks for. */
function titleOf(zone: DropzoneState, locale: Localization): string {
    return locale.render(
        zone.isMultiple ? t`Drop files here, or choose` : t`Drop a file here, or choose`,
    );
}
