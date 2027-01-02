import { t } from "@destack/locale";
import {
    type ObjectRow,
    type ObjectType,
    Place,
    PresentableField,
    Presentation,
    TITLE_LINE,
} from "@destack/object";
import type { Upload } from "@destack/object/client";
import { type JsonValue, present, schema } from "@destack/schema";
import * as style from "@destack/style";
import { transition } from "@destack/theme/motion";
import { state } from "@destack/theme/state";
import { media } from "@destack/style/media.stylex";
import { color, icon, radius, size, space } from "@destack/theme/tokens.stylex";
import {
    ActionRegistry,
    createEffect,
    createMemo,
    createSignal,
    type JSX,
    ObjectLookupContext,
    omit,
    place,
    Show,
    untrack,
    useActions,
    useAppearance,
    useClient,
    useContext,
    useEnvironment,
    useLocale,
    useReadable,
    useLocationState,
    usePageWindow,
    useAction,
} from "@destack/view";
import { AsyncBoundary } from "../boundary/index.ts";
import { ObjectDetailLines, ObjectDetails } from "../object-properties/index.ts";
import { contentOr } from "../render/index.ts";
import { bleed } from "../page/bleed.stylex.ts";
import { createNarrow } from "../position/index.ts";
import { createVisibilityObserver } from "@destack/view/primitives/intersection-observer";
import { ObjectReference } from "@destack/sync";
import { Editable } from "../editable/index.ts";
import { Glyph } from "../glyph/index.ts";
import { ObjectText } from "./text.tsx";
import { ObjectIconInput } from "./icon.tsx";
import { isSettable } from "./writable.ts";
import { ObjectTitleInput } from "./title.tsx";
import {
    PageCover,
    PageDescription,
    PageHeader,
    PageIcon,
    PageTitle,
    PageTitleContext,
    type PageElementProperties,
} from "../page/index.ts";
import { Button } from "../button/index.ts";
import { useFramePeek } from "../frame/peek.tsx";
import { GlyphPickerTrigger } from "../glyph-picker/index.ts";
import { Icon } from "../icon/index.ts";
import {
    ObjectReactionButton,
    ObjectReactions,
    useObjectReactions,
    useReactPermission,
} from "../reaction/index.ts";
import { Popover, PopoverContent, PopoverTrigger, usePopover } from "../popover/index.ts";
import {
    FilesContext,
    type ObjectFiles,
    CoverInputUpload,
    useCoverInput,
} from "../value-field/index.ts";
import { headerMarker } from "./marker.stylex.ts";

/** The state of a header with a cover, whose button adding an icon then sits below it. */
const COVERED = ":has(> [data-slot=page-cover], > [data-slot=object-cover])";

/** The header of an object beside its list. */
const BESIDE = ":is([data-slot=peek-panel] *)";

/** The step an arrow key moves a cover by, as a slider's arrow keys step. */
const COVER_STEP = 0.05;

/** The step a page key moves a cover by, as a slider's page keys step. */
const COVER_PAGE_STEP = 0.25;

/** The styles of an object's page header: its icon, and the button adding one, shown on hover. */
const styles = style.create({
    // place the button adding an icon over the page's padding above the header
    header: {
        position: "relative",
    },
    // place the buttons around the title
    adds: {
        display: "flex",
        gap: space[1],
        position: { default: "absolute", [style.when.ancestor(COVERED, headerMarker)]: "static" },
        insetBlockEnd: { default: "100%", [BESIDE]: "auto" },
        insetBlockStart: { default: "auto", [BESIDE]: 0 },
        insetInlineStart: { default: 0, [BESIDE]: "auto" },
        insetInlineEnd: { default: "auto", [BESIDE]: 0 },
        // cover the end of a long title while they show
        backgroundColor: {
            default: null,
            [style.when.ancestor(":hover", headerMarker)]: color.background,
        },
        marginInlineStart: `calc(-1 * ${space[2]})`,
        // fit the button into the page's padding
        marginBlockEnd: {
            default: `min(${space[2]}, ${bleed.block} - ${size[1]})`,
            [style.when.ancestor(COVERED, headerMarker)]: 0,
        },
    },
    // stand in the header on a touch screen, which always shows the reaction button
    reactable: {
        position: {
            default: "static",
            [media.hover]: {
                default: "absolute",
                [style.when.ancestor(COVERED, headerMarker)]: "static",
            },
        },
        marginBlockEnd: {
            default: 0,
            [media.hover]: {
                default: `min(${space[2]}, ${bleed.block} - ${size[1]})`,
                [style.when.ancestor(COVERED, headerMarker)]: 0,
            },
        },
    },
    // set the icon or image bare on the page, as a document's, in the title's column
    icon: {
        marginInlineStart: {
            default: `calc((${icon.xl} - ${size[3]}) / 2)`,
            ":has(img)": `calc((${size[2]} - ${size[3]}) / 2)`,
        },
    },
    // show the button on hover
    add: {
        // leave a touch screen to the menu
        display: { default: "none", [media.hover]: "inline-flex" },
        color: color.mutedForeground,
        opacity: {
            default: 0,
            ":focus-visible": 1,
            ":is([aria-expanded=true])": 1,
            [style.when.ancestor(":hover", headerMarker)]: { default: 0, [media.hover]: 1 },
        },
    },
    // show the reaction button on hover too, and always on a touch screen
    react: {
        display: "flex",
        opacity: {
            default: 1,
            [media.hover]: {
                default: 0,
                ":focus-within": 1,
                ":has([aria-expanded=true])": 1,
                [style.when.ancestor(":hover", headerMarker)]: 1,
            },
        },
    },
    // stretch a cover across the header
    cover: {
        position: "relative",
        justifySelf: "stretch",
    },
    // round the ring while moving
    moving: {
        borderRadius: radius[3],
    },
    // show the controls on hover and focus
    controls: {
        position: "absolute",
        insetBlockEnd: space[2],
        insetInlineEnd: space[2],
        display: "flex",
        gap: space[1],
        opacity: {
            default: 0,
            ":focus-within": 1,
            ":is([data-moving])": 1,
            [style.when.ancestor(":hover", headerMarker)]: { default: 0, [media.hover]: 1 },
        },
    },
    // space the zone in the popover
    upload: {
        margin: space[2],
    },
});

/** The properties of an object's page header. */
export type ObjectHeaderProperties = PageElementProperties & {
    /** The object's type, whose presentation says which fields the header shows. */
    readonly object: ObjectType;
    /** The object. */
    readonly row: ObjectRow;
    /** The details of a narrow page, the type's properties by default. */
    readonly children?: JSX.Element;
};

/**
 * Render an object's icon, title, description and cover.
 *
 * A narrow page also shows its details.
 */
export function ObjectHeader(properties: ObjectHeaderProperties): JSX.Element {
    // read how the type presents its objects, which stays for the header's lifetime
    const object = untrack(() => properties.object);
    const appearance = useAppearance(object);
    const { icon: glyph, cover } = object.presentation;

    // leave a related object's text, such as a thread's newest email, to lists
    const name = object.presentation.subtitle;
    const isRelated = name !== undefined && object.fields[name]?.valueRollup !== undefined;
    const subtitle = isRelated ? undefined : name;
    const locale = useLocale();

    // ask for the description by its field's label, such as Goal
    const placeholder = () => {
        const label = subtitle === undefined ? undefined : object.fields[subtitle]?.label;

        return label === undefined
            ? locale().render(t.context("label")`Add a description`)
            : locale().capitalize(locale().render(label));
    };

    // set each field through its setter
    const actions = useActions();
    const reference = () => object.reference(properties.row.scope, properties.row.id);
    const [header, setHeader] = createSignal<HTMLElement | undefined>(undefined, {
        ownedWrite: true,
    });
    const set = (field: string, value: JsonValue | undefined) =>
        actions.start(object.setter(field), header() ?? null, { [field]: value ?? null });

    // write a text field, and report a failed write as a failed change
    const write = async (field: string, value: JsonValue | undefined): Promise<void> => {
        const setter = object.setter(field);
        await actions
            .run(setter, header() ?? null, { [field]: value })
            .catch((error: unknown) =>
                actions.fail(
                    ActionRegistry.change(setter, { [field]: value ?? null }, null),
                    error,
                ),
            );
    };
    const current = place(() => Place.current(reference()));

    // follow the reactions, and whether the person may add the first
    const reactions = useObjectReactions(object, () => properties.row.id);
    const isReacting = useReactPermission(reference);
    const isReactable = () => isReacting() && reactions()?.length === 0;

    // lock every field from a person who may not write
    const iconField = glyph !== undefined && "field" in glyph ? glyph.field : undefined;
    const written = untrack(() =>
        [iconField, cover?.field, subtitle].find(
            (field) => field !== undefined && isSettable(object, field, properties.row),
        ),
    );
    const writer = written === undefined ? undefined : object.updater([written]);
    const writing = useAction(() =>
        writer === undefined
            ? undefined
            : { action: writer, given: { id: reference() }, isFollowed: false },
    );

    // lock them while the object's phase refuses changes too, as in the trash
    const { clock } = useEnvironment();
    const isLocked = () =>
        writing.isPermitted() === false || object.lifecycle.isLocked(properties.row, clock.now());

    // edit a field where people set it
    const isEditable = (field: string) => isSettable(object, field, properties.row) && !isLocked();

    // leave out a description hidden from the person
    const isDescribed =
        subtitle === undefined
            ? () => false
            : useReadable(
                  object,
                  () => ({ scope: properties.row.scope, id: properties.row.id }),
                  subtitle,
              );

    // send images to the object's files, at the store of its scope
    const lookup = useContext(ObjectLookupContext);
    const objects = useClient({ type: object }, { scope: () => properties.row.scope });
    const files: ObjectFiles = {
        collection: objects.type,
        get object() {
            return { type: object, row: properties.row };
        },
    };

    // read the cover and what the header adds
    const isCoverStored = cover?.field === PresentableField.cover;
    const shown = () => {
        const image = Presentation.cover(object.presentation, properties.row);

        return image === undefined || cover === undefined
            ? undefined
            : { ...image, field: cover.field };
    };
    const isIconAddable = () =>
        iconField !== undefined &&
        properties.row[iconField] == null &&
        isSettable(object, iconField, properties.row);
    const isCoverAddable = () =>
        isCoverStored && isEditable(PresentableField.cover) && shown() === undefined;

    // detect a type with a long text
    const isDocument =
        subtitle === undefined &&
        !("children" in properties) &&
        Object.values(object.fields).some((field) => field.type === "text");

    // decide whether to show the details
    const isNarrow = createNarrow(header);
    const location = useLocationState();
    const pageWindow = usePageWindow();
    const isOwn = createMemo(
        () =>
            isNarrow() &&
            Object.values(location.state().objects).some((each) =>
                ObjectReference.isSame(each, reference()),
            ),
    );
    const isBeside = useFramePeek() !== null;
    const isDetailed = () => !isDocument && (isBeside || (isOwn() && !pageWindow.isInspecting()));
    const details = createMemo(() => (isOwn() && isDetailed() ? reference() : null), {
        equals: (one, other) => ObjectReference.isSame(one ?? undefined, other ?? undefined),
    });
    createEffect(
        () => ({ key: location.key(), details: details() }),
        (read) => location.change({ details: read.details }),
    );

    // report where the title shows
    const pageTitle = useContext(PageTitleContext);
    const [title, setTitle] = createSignal<HTMLElement | undefined>(undefined, {
        ownedWrite: true,
    });
    const isTitled = createVisibilityObserver(title, { initialValue: true });
    const isBelow = () => isOwn() && pageWindow.size() === "compact";
    pageTitle?.follow(() => (!isBelow() ? "beside" : isTitled() ? "below" : "scrolled"));

    return (
        <PageHeader
            {...omit(properties, "object", "row", "children", "xstyle")}
            xstyle={[headerMarker, styles.header, properties.xstyle]}
            ref={(element: HTMLElement) => {
                current(element);
                setHeader(element);
            }}
        >
            <FilesContext value={files}>
                {/* Cover */}
                <Show when={shown()}>
                    {(image) =>
                        isCoverStored ? (
                            <ObjectHeaderCover
                                value={properties.row[PresentableField.cover]}
                                isLocked={!isEditable(PresentableField.cover)}
                                onValueChange={(value) => set(PresentableField.cover, value)}
                            />
                        ) : (
                            <PageCover
                                source={present(
                                    lookup,
                                    "the object lookup of a mounted view",
                                ).address(
                                    { type: object, row: properties.row },
                                    image().field,
                                    image().file,
                                )}
                                focus={image().focus}
                            />
                        )
                    }
                </Show>

                {/* Add buttons */}
                <Show when={writing.isPermitted() === true || isReactable()}>
                    <div
                        data-slot="object-header-add"
                        {...style.attrs(styles.adds, isReactable() && styles.reactable)}
                    >
                        <Show when={writing.isPermitted() === true}>
                            <Show when={isIconAddable()}>
                                <ObjectIconInput object={object} row={properties.row}>
                                    <ObjectIconAdd />
                                </ObjectIconInput>
                            </Show>
                            <Show when={isCoverAddable()}>
                                <ObjectCoverAdd
                                    onValueChange={(value) => set(PresentableField.cover, value)}
                                />
                            </Show>
                        </Show>
                        <span {...style.attrs(styles.react, transition.reveal)}>
                            <Show when={reactions()}>
                                {(rows) => (
                                    <ObjectReactionButton
                                        reference={reference()}
                                        reactions={rows()}
                                        isFirst
                                    >
                                        {locale().render(t.context("action")`Add reaction`)}
                                    </ObjectReactionButton>
                                )}
                            </Show>
                        </span>
                    </div>
                </Show>
            </FilesContext>

            {/* Icon */}
            {glyph !== undefined && "fixed" in glyph && (
                <PageIcon>
                    <Glyph glyph={{ icon: glyph.fixed }} size="lg" />
                </PageIcon>
            )}
            {iconField !== undefined && (
                <Show when={!isIconAddable()}>
                    <PageIcon>
                        <ObjectIconInput object={object} row={properties.row}>
                            <GlyphPickerTrigger size="lg" xstyle={styles.icon} />
                        </ObjectIconInput>
                    </PageIcon>
                </Show>
            )}

            {/* Title, read-only while locked */}
            <PageTitle
                ref={setTitle}
                aria-label={TITLE_LINE.plain(appearance(properties.row).title)}
            >
                <ObjectTitleInput
                    object={object}
                    row={properties.row}
                    autofocus={untrack(() => appearance(properties.row).isUntitled)}
                />
            </PageTitle>

            {/* Details of a narrow page */}
            <Show when={isDetailed()}>
                <AsyncBoundary>
                    <ObjectDetails object={object} row={properties.row}>
                        {contentOr(properties, () => (
                            <ObjectDetailLines object={object} rows={[properties.row]} />
                        ))}
                    </ObjectDetails>
                </AsyncBoundary>
            </Show>

            {/* Description */}
            {subtitle !== undefined && (
                <Show when={isDescribed()}>
                    <PageDescription>
                        {object.fields[subtitle]?.type === "text" ? (
                            <Show when={properties.row.id} keyed>
                                {(id) => (
                                    <ObjectText
                                        object={object}
                                        scope={properties.row.scope}
                                        id={id}
                                        field={subtitle}
                                        placeholder={placeholder()}
                                        readonly={!isEditable(subtitle)}
                                    />
                                )}
                            </Show>
                        ) : (
                            <Editable
                                multiline
                                disabled={!isEditable(subtitle)}
                                placeholder={isEditable(subtitle) ? placeholder() : ""}
                                value={
                                    schema.string().nullish().parse(properties.row[subtitle]) ?? ""
                                }
                                onValueCommitted={(value) => write(subtitle, value)}
                            />
                        )}
                    </PageDescription>
                </Show>
            )}

            {/* Reactions */}
            <Show when={reactions()}>
                {(rows) => <ObjectReactions reference={reference()} reactions={rows()} />}
            </Show>
        </PageHeader>
    );
}

/** Render an object's stored cover with its controls. */
function ObjectHeaderCover(properties: {
    /** The stored cover. */
    readonly value: JsonValue | undefined;
    /** Whether the object is locked. */
    readonly isLocked: boolean;
    /** Take the cover a person sets, none to remove it. */
    readonly onValueChange: (value: JsonValue | undefined) => void;
}): JSX.Element {
    // read the cover's image and point
    const locale = useLocale();
    const input = useCoverInput(properties);

    // move a draft point until saved
    const [draft, setDraft] = createSignal<number | undefined>(undefined, { ownedWrite: true });
    const [frame, setFrame] = createSignal<HTMLDivElement | undefined>(undefined, {
        ownedWrite: true,
    });
    const nudge = (step: number) => {
        const current = draft() ?? input.focus();
        setDraft(Math.min(Math.max(current + step, 0), 1));
    };
    const start = () => {
        setDraft(input.focus());
        frame()?.focus();
    };
    const save = () => {
        const moved = draft();
        setDraft(undefined);
        if (moved !== undefined) {
            input.move(moved);
        }
    };
    const cancel = () => setDraft(undefined);

    // move the point by keys
    const keys: Readonly<Record<string, () => void>> = {
        ArrowUp: () => nudge(COVER_STEP),
        ArrowDown: () => nudge(-COVER_STEP),
        PageUp: () => nudge(COVER_PAGE_STEP),
        PageDown: () => nudge(-COVER_PAGE_STEP),
        Enter: save,
        Escape: cancel,
    };
    const press = (event: KeyboardEvent) => {
        const run = draft() === undefined ? undefined : keys[event.key];
        if (run !== undefined) {
            event.preventDefault();
            run();
        }
    };

    // move the point by dragging
    const drag = (event: PointerEvent & { readonly currentTarget: HTMLDivElement }) => {
        // follow the pointer only while moving
        const from = draft();
        if (from === undefined) {
            return;
        }
        const element = event.currentTarget;
        const height = element.getBoundingClientRect().height;
        const y = event.clientY;
        element.setPointerCapture(event.pointerId);

        // scale the travel by the height
        const move = (moved: PointerEvent) => {
            const travel = (moved.clientY - y) / height;
            setDraft(Math.min(Math.max(from - travel, 0), 1));
        };
        const stop = () => {
            element.removeEventListener("pointermove", move);
            element.removeEventListener("pointerup", stop);
            element.removeEventListener("pointercancel", stop);
        };
        element.addEventListener("pointermove", move);
        element.addEventListener("pointerup", stop);
        element.addEventListener("pointercancel", stop);
    };

    return (
        <Show when={input.source()}>
            {(source) => (
                <div data-slot="object-cover" {...style.attrs(styles.cover)}>
                    {/* Image */}
                    <div
                        ref={setFrame}
                        tabindex={draft() === undefined ? -1 : 0}
                        aria-label={
                            draft() === undefined
                                ? undefined
                                : locale().render(t.context("label")`Cover position`)
                        }
                        onKeyDown={press}
                        onPointerDown={drag}
                        {...style.attrs(draft() !== undefined && [styles.moving, state.focus])}
                    >
                        <PageCover source={source()} focus={draft() ?? input.focus()} />
                    </div>

                    {/* Controls */}
                    <Show when={!properties.isLocked}>
                        <div
                            data-moving={draft() === undefined ? undefined : ""}
                            {...style.attrs(styles.controls, transition.reveal)}
                        >
                            <Show
                                when={draft() === undefined}
                                fallback={
                                    <>
                                        <Button variant="secondary" size="sm" onClick={save}>
                                            {locale().render(t.context("action")`Save position`)}
                                        </Button>
                                        <Button variant="secondary" size="sm" onClick={cancel}>
                                            {locale().render(t.context("action")`Cancel`)}
                                        </Button>
                                    </>
                                }
                            >
                                <Popover>
                                    <PopoverTrigger
                                        render={(attributes) => (
                                            <Button {...attributes} variant="secondary" size="sm" />
                                        )}
                                    >
                                        {locale().render(t.context("action")`Change cover`)}
                                    </PopoverTrigger>
                                    <ObjectCoverUpload send={input.send} />
                                </Popover>
                                <Button variant="secondary" size="sm" onClick={start}>
                                    {locale().render(t.context("action")`Reposition`)}
                                </Button>
                                <Button variant="secondary" size="sm" onClick={input.remove}>
                                    {locale().render(t.context("action")`Remove`)}
                                </Button>
                            </Show>
                        </div>
                    </Show>
                </div>
            )}
        </Show>
    );
}

/** Render the button adding a cover. */
function ObjectCoverAdd(properties: {
    /** Take the cover a person sets. */
    readonly onValueChange: (value: JsonValue | undefined) => void;
}): JSX.Element {
    const locale = useLocale();
    const input = useCoverInput({ value: undefined, onValueChange: properties.onValueChange });

    return (
        <Popover>
            <PopoverTrigger
                render={(attributes) => (
                    <Button
                        {...attributes}
                        data-slot="object-cover-add"
                        variant="ghost"
                        size="sm"
                        xstyle={[styles.add, transition.reveal]}
                    />
                )}
            >
                <Icon icon="image" />
                {locale().render(t.context("action")`Add cover`)}
            </PopoverTrigger>
            <ObjectCoverUpload send={input.send} />
        </Popover>
    );
}

/** Render a popover sending a cover's image, closed once stored. */
function ObjectCoverUpload(properties: {
    /** Send an image, none outside an object being edited. */
    readonly send: ((file: File) => Upload) | undefined;
}): JSX.Element {
    const locale = useLocale();
    const popover = usePopover();

    return (
        <PopoverContent aria-label={locale().render(t.context("label")`Cover`)}>
            <CoverInputUpload
                send={properties.send}
                onDone={() => popover.close()}
                xstyle={styles.upload}
            />
        </PopoverContent>
    );
}

/** Render the button that adds an object's icon. */
function ObjectIconAdd(): JSX.Element {
    const locale = useLocale();

    return (
        <PopoverTrigger
            render={(attributes) => (
                <Button
                    {...attributes}
                    data-slot="object-icon-add"
                    variant="ghost"
                    size="sm"
                    xstyle={[styles.add, transition.reveal]}
                />
            )}
        >
            <Icon icon="face-slightly-smiling" />
            {locale().render(t.context("action")`Add icon`)}
        </PopoverTrigger>
    );
}
