import {
    Cover,
    cover,
    file,
    ImageAdjustment,
    ImageCrop,
    type ImageSize,
    ObjectFile,
    type ObjectRow,
    type ObjectType,
    Presentation,
    TextSpan,
} from "@destack/object";
import { Embed } from "@destack/object/markdown";
import { AsyncBoundary } from "../boundary/index.ts";
import { onNear } from "../near/index.ts";
import * as style from "@destack/style";
import {
    children,
    createMemo,
    createSignal,
    dynamic,
    type JSX,
    ObjectLookupContext,
    Show,
    untrack,
    useClient,
    CoverCaptureContext,
    useContext,
    useMount,
    useQuery,
} from "@destack/view";
import type { ViewCover } from "@destack/view/declare";
import { useCover, useDrawingScheme, useStoredCover } from "@destack/view/media";
import { present } from "@destack/schema";
import type { ObjectReference } from "@destack/sync";

/** The files of an object looked through for a picture, a few as most have one or none. */
const FILES = 8;

/** The styles of an object's picture. */
const styles = style.create({
    // leave the layout to the image, while the holder reads the scheme it draws in
    holder: {
        display: "contents",
    },
    // fill the card's media, cropped to it, without growing the card by the image's own height
    image: {
        display: "block",
        inlineSize: "100%",
        blockSize: 0,
        minBlockSize: "100%",
        objectFit: "cover",
    },
    // fill the media with what the view draws
    drawn: {
        display: "block",
        inlineSize: "100%",
        blockSize: "100%",
        overflow: "hidden",
    },
    // fill the media with a part of the image, which covers it without stretching
    window: {
        position: "relative",
        display: "block",
        inlineSize: "100%",
        blockSize: "100%",
        overflow: "hidden",
        containerType: "size",
    },
    mirrored: {
        transform: "scaleX(-1)",
    },
    adjusted: (filter: string) => ({ filter }),
    region: (ratio: number) => ({
        position: "absolute",
        insetInlineStart: "50%",
        insetBlockStart: "50%",
        translate: "-50% -50%",
        inlineSize: `max(100cqi, 100cqb * ${String(ratio)})`,
        aspectRatio: String(ratio),
    }),
    placed: (crop: ImageCrop) => ({
        position: "absolute",
        left: `${String((-100 * crop.x) / crop.width)}%`,
        top: `${String((-100 * crop.y) / crop.height)}%`,
        width: `${String(100 / crop.width)}%`,
        height: `${String(100 / crop.height)}%`,
        maxWidth: "none",
    }),
    focus: (focus: number) => ({
        objectPosition: `center ${String(focus * 100)}%`,
    }),
});

/** The properties of an object's picture. */
export interface ObjectPictureProperties {
    /** The object's type. */
    readonly object: ObjectType;
    /** The object's row. */
    readonly row: ObjectRow;
    /** How the view draws the object while no stored cover is up to date, not drawn by default. */
    readonly drawing?: ViewCover | undefined;
    /** The part of a picked image that shows, the whole by default. */
    readonly crop?: ImageCrop | undefined;
    /** Whether a picked image shows left to right. */
    readonly isMirrored?: boolean | undefined;
    /** How a picked image is lit and colored, as it is by default. */
    readonly adjustment?: ImageAdjustment | undefined;
    /** What a picked image shows, for people who do not see it, an ornament by default. */
    readonly alt?: string | undefined;
    /** What shows without a picture, such as the object's text or icon. */
    readonly children?: JSX.Element;
}

/** Render an object's picture once near the screen: picked, stored, drawn or its first file. */
export function ObjectPicture(properties: ObjectPictureProperties): JSX.Element {
    // read it once its parent comes near, as the holder has no box
    const [holder, setHolder] = createSignal<HTMLElement>();
    const [isNear, setNear] = createSignal(false, { ownedWrite: true });
    onNear(
        () => holder()?.parentElement ?? undefined,
        () => setNear(true),
    );

    return (
        <span data-slot="object-picture-holder" ref={setHolder} {...style.attrs(styles.holder)}>
            <Show when={isNear()}>
                <ObjectPictureImage {...properties} holder={holder()} />
            </Show>
        </span>
    );
}

/** Render an object's picked, stored or drawn cover or first file, else the children. */
function ObjectPictureImage(
    properties: ObjectPictureProperties & {
        /** The element the picture is in, whose scheme it draws in. */
        readonly holder: HTMLElement | undefined;
    },
): JSX.Element {
    // follow the scheme the page draws the picture in
    const lookup = present(useContext(ObjectLookupContext), "the object lookup of a mounted view");
    const scheme = useDrawingScheme(() => properties.holder);

    // read the cover a person picked
    const picked = (): Cover | undefined =>
        Presentation.cover(properties.object.presentation, properties.row);

    // read what is stored under it
    const parent = () => ({
        packageId: properties.object.package.id,
        type: properties.object.name,
        id: properties.row.id,
    });

    // read its stored cover, which an object of the universe never has
    const stored = untrack(() => {
        // show nothing stored for an object of the universe
        const { object, row, drawing } = properties;
        if (object.isGlobal) {
            return () => undefined;
        }

        // leave out an outdated one where the view draws it
        const covered = { type: object, reference: object.reference(row.scope, row.id) };

        return drawing === undefined ? useStoredCover(covered) : useCover(covered);
    });

    // read the first picture in its text where no view draws it, else among its files
    const mount = useMount();
    const attachments = useClient({ file }, { scope: () => properties.row.scope });
    const isCaptured = useContext(CoverCaptureContext) !== null;
    const hasFiles = untrack(
        () =>
            !isCaptured &&
            !mount().covers.some(({ type }) => type.same(properties.object)) &&
            properties.object.attachments.some(({ object }) => object.same(file)),
    );
    const embedded = createMemo(() => filesOf(properties.object, properties.row));
    const files = hasFiles
        ? useQuery(() => {
              // take a text's own, as one removed from it stays stored
              const isText = properties.object.text.length > 0;

              return attachments.file.findMany({
                  where: isText ? { id: { in: embedded() } } : { parent: parent() },
                  orderBy: { createdAt: "asc" },
                  limit: FILES,
              });
          })
        : () => [];
    const attached = () => {
        const images = files().filter((row) => ObjectFile.isImage(row.content));

        return images.toSorted(
            (one, other) => embedded().indexOf(one.id) - embedded().indexOf(other.id),
        )[0];
    };

    return (
        <AsyncBoundary
            fallback={<span data-slot="loading" aria-busy="true" />}
            failure={() => properties.children}
        >
            <Show
                when={picked()}
                fallback={
                    <Show
                        when={stored()}
                        fallback={
                            <Show
                                when={properties.drawing}
                                fallback={
                                    <Show when={attached()} fallback={properties.children}>
                                        {(shown) => (
                                            <ObjectPictureFile
                                                source={lookup.address(
                                                    { type: file, row: shown() },
                                                    "content",
                                                    shown().content,
                                                )}
                                            >
                                                {properties.children}
                                            </ObjectPictureFile>
                                        )}
                                    </Show>
                                }
                            >
                                {(drawing) => (
                                    <ObjectPictureDrawing
                                        cover={drawing()}
                                        reference={properties.object.reference(
                                            properties.row.scope,
                                            properties.row.id,
                                        )}
                                    >
                                        {properties.children}
                                    </ObjectPictureDrawing>
                                )}
                            </Show>
                        }
                    >
                        {(shown) => (
                            <ObjectPictureFile
                                source={lookup.address(
                                    { type: cover, row: shown() },
                                    scheme(),
                                    shown()[scheme()],
                                )}
                            >
                                {properties.children}
                            </ObjectPictureFile>
                        )}
                    </Show>
                }
            >
                {(image) => (
                    <ObjectPictureFile
                        source={lookup.address(
                            { type: properties.object, row: properties.row },
                            present(properties.object.presentation.cover, "a cover field").field,
                            image().file,
                        )}
                        focus={image().focus}
                        size={image().file.image}
                        crop={properties.crop}
                        isMirrored={properties.isMirrored}
                        adjustment={properties.adjustment}
                        alt={properties.alt}
                    >
                        {properties.children}
                    </ObjectPictureFile>
                )}
            </Show>
        </AsyncBoundary>
    );
}

/** Render an image that fills the picture's place, the children where it does not load. */
function ObjectPictureFile(properties: {
    /** The image's address. */
    readonly source: string;
    /** The share of its height to keep in view, its middle by default. */
    readonly focus?: number;
    /** The image's size in pixels, absent where it is not known. */
    readonly size?: ImageSize | null;
    /** The part of it that shows, the whole by default. */
    readonly crop?: ImageCrop | undefined;
    /** Whether it shows left to right. */
    readonly isMirrored?: boolean | undefined;
    /** How it is lit and colored, as it is by default. */
    readonly adjustment?: ImageAdjustment | undefined;
    /** What it shows, for people who do not see it, an ornament by default. */
    readonly alt?: string | undefined;
    /** What shows where it does not load. */
    readonly children?: JSX.Element;
}): JSX.Element {
    // draw it until it fails to load
    const [broken, setBroken] = createSignal<string>();
    const adjusted = () => {
        const { adjustment } = properties;

        return (
            adjustment !== undefined &&
            !ImageAdjustment.isNone(adjustment) &&
            styles.adjusted(filterOf(adjustment))
        );
    };
    const image = (look: style.Styles) => (
        <img
            data-slot="object-picture"
            src={properties.source}
            alt={properties.alt ?? ""}
            onError={() => setBroken(properties.source)}
            {...style.attrs(look, adjusted())}
        />
    );

    // cut a part out of an image of known size
    const part = () => {
        // draw the whole without one
        const { size, crop } = properties;
        if (size === undefined || size === null || crop === undefined || ImageCrop.isWhole(crop)) {
            return undefined;
        }

        // keep the ratio of the part
        const ratio = (crop.width * size.width) / (crop.height * size.height);

        return { crop, ratio };
    };
    const mirror = () => properties.isMirrored === true && styles.mirrored;

    return (
        <Show when={properties.source !== broken()} fallback={properties.children}>
            <Show
                when={part()}
                fallback={image([
                    styles.image,
                    properties.focus !== undefined && styles.focus(properties.focus),
                    mirror(),
                ])}
            >
                {(shown) => (
                    <span {...style.attrs(styles.window, mirror())}>
                        <span {...style.attrs(styles.region(shown().ratio))}>
                            {image(styles.placed(shown().crop))}
                        </span>
                    </span>
                )}
            </Show>
        </Show>
    );
}

/** Write an adjustment as a CSS filter. */
function filterOf(adjustment: ImageAdjustment): string {
    const { brightness, contrast, saturation } = ImageAdjustment.factors(adjustment);

    return `brightness(${String(brightness)}) contrast(${String(contrast)}) saturate(${String(saturation)})`;
}

/** Render the cover a view draws for an object, the children where it draws nothing. */
function ObjectPictureDrawing(properties: {
    /** The view's cover. */
    readonly cover: ViewCover;
    /** The object. */
    readonly reference: ObjectReference;
    /** What shows where the view draws nothing, such as for a blank canvas. */
    readonly children?: JSX.Element;
}): JSX.Element {
    const Drawing = dynamic(() => properties.cover.component);
    const reference = untrack(() => properties.reference);

    return (
        <CoverCaptureContext value={reference}>
            <ObjectPictureFrame backup={properties.children}>
                <Drawing reference={reference} />
            </ObjectPictureFrame>
        </CoverCaptureContext>
    );
}

/** Render a drawing that fills the picture's place, the backup for an empty one. */
function ObjectPictureFrame(properties: {
    /** The drawing. */
    readonly children: JSX.Element;
    /** What shows without one. */
    readonly backup: JSX.Element;
}): JSX.Element {
    const drawn = children(() => properties.children);

    return (
        <Show when={drawn.toArray().some(Boolean)} fallback={properties.backup}>
            <span data-slot="object-picture" inert {...style.attrs(styles.drawn)}>
                {drawn()}
            </span>
        </Show>
    );
}

/** List the files an object's text embeds, in the order they stand. */
function filesOf(type: ObjectType, row: ObjectRow) {
    const references = type.text.flatMap((name) =>
        TextSpan.array()
            .parse(type.value(row, name) ?? [])
            .flatMap((span) => ("node" in span ? (Embed.of(span.node) ?? []) : [])),
    );

    return references
        .filter((each) => file.is(each))
        .slice(0, FILES)
        .map(({ id }) => file.identifier(id));
}
