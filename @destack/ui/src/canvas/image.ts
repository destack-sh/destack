import { type ImageSize, ObjectAppearance, type ObjectType, Presentation } from "@destack/object";
import { present } from "@destack/schema";
import { ObjectReference } from "@destack/sync";
import {
    type Accessor,
    createContext,
    createMemo,
    handle,
    ObjectLookupContext,
    untrack,
    useContext,
    useEnvironment,
    useLocale,
    useObjects,
} from "@destack/view";
import { FileDialog } from "@destack/view/primitives/dialog";
import { downloadItem } from "../action/action.ts";
import { type ViewerPicture, ViewerState } from "../viewer/index.ts";
import { openPicture } from "./action.ts";
import { type CanvasState, isPictureForm } from "./state.ts";

/** An image a canvas embeds, which opens large. */
export interface CanvasImage extends ViewerPicture, ImageSize {
    /** The type of the object it is an image of. */
    readonly object: ObjectType;
    /** The object. */
    readonly reference: ObjectReference;
}

/** The images a canvas embeds, and the viewer over them. */
export class CanvasImages {
    /** The images by shape, each once it loaded. */
    readonly all: Accessor<ReadonlyMap<string, CanvasImage>>;
    /** The viewer. */
    readonly viewer: ViewerState<ViewerPicture>;
    /** The canvas. */
    readonly #canvas: CanvasState;

    /** Follow the images of a canvas. */
    constructor(canvas: CanvasState) {
        this.#canvas = canvas;
        this.all = useImages(canvas);
        this.viewer = new ViewerState<ViewerPicture>({
            items: () => [...this.all().values()],
            key: ({ key }) => key,
        });
    }

    /** Open and download the selected images, as the ref of the canvas. */
    handleActions(): ((element: Element) => void)[] {
        const { network, clock } = useEnvironment();
        const isEnabled = () => this.#selected().length > 0;

        return [
            handle(openPicture, {
                isEnabled,
                run: () => {
                    const [first] = untrack(() => this.#selected());
                    this.viewer.open(present(first, "a selected image"));
                },
            }),
            handle(downloadItem, {
                isEnabled,
                run: async () => {
                    const dialog = new FileDialog(document, clock);
                    for (const { source, name } of untrack(() => this.#selected())) {
                        await dialog.download(source, name, network);
                    }
                },
            }),
        ];
    }

    /** Read the one selected image, none among several shapes. */
    single(): CanvasImage | undefined {
        return this.#canvas.selection().length === 1 ? this.#selected()[0] : undefined;
    }

    /** List the selected images. */
    #selected(): CanvasImage[] {
        return this.#canvas.selection().flatMap((id) => this.all().get(id) ?? []);
    }
}

/** The images of the canvas around. */
export const CanvasImagesContext = createContext<CanvasImages>();

/** Read each image a canvas embeds, by shape. */
function useImages(canvas: CanvasState): Accessor<ReadonlyMap<string, CanvasImage>> {
    // follow the objects of the embeds, as long as they stay the same through a drag
    const lookup = useContext(ObjectLookupContext);
    const locale = useLocale();
    const embeds = createMemo(
        () =>
            canvas
                .shapes()
                .flatMap(({ id, form }) =>
                    isPictureForm(form) ? [{ id, object: form.object }] : [],
                ),
        {
            equals: (one, other) =>
                one.length === other.length &&
                one.every(
                    ({ id, object }, index) =>
                        id === other[index]?.id &&
                        ObjectReference.isSame(object, other[index]?.object),
                ),
        },
    );

    // read none outside a mounted view, where whoever draws the canvas draws its embeds
    const { loaded } = useObjects(() =>
        lookup === null ? [] : embeds().map(({ object }) => object),
    );

    return createMemo(() => {
        // read each object that is an image
        const images = new Map<string, Omit<CanvasImage, "key">>();
        for (const { type, row } of loaded()) {
            const content = Presentation.picture(type.presentation, row);
            const { image = null } = content ?? {};
            if (content !== undefined && image !== null) {
                const reference = type.reference(row.scope, row.id);
                const key = ObjectReference.key(reference);
                const name = ObjectAppearance.title(type, row, locale());
                images.set(key, {
                    ...image,
                    object: type,
                    reference,
                    source: present(lookup, "the object lookup of a mounted view").address(
                        { type, row },
                        Presentation.imageField(type.presentation),
                        content,
                    ),
                    name,
                    alternative: ObjectAppearance.description(type, row, locale()) ?? name,
                    ratio: image.width / image.height,
                });
            }
        }

        // give it to each shape that embeds it
        return new Map(
            embeds().flatMap(({ id, object }) => {
                const image = images.get(ObjectReference.key(object));

                return image === undefined ? [] : [[id, { ...image, key: id }] as const];
            }),
        );
    });
}
