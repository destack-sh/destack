import { Cover, type ObjectRow, type ObjectType, Presentation, preview } from "@destack/object";
import { AsyncBoundary } from "../boundary/index.ts";
import { onNear } from "../near/index.ts";
import * as style from "@destack/style";
import {
    createSignal,
    type JSX,
    ObjectLookupContext,
    Show,
    useClient,
    useContext,
    useQuery,
} from "@destack/view";
import { usePreviewScheme } from "@destack/view/media";
import { present } from "@destack/schema";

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
    /** What shows without a cover or a preview, such as the object's text or icon. */
    readonly children?: JSX.Element;
}

/** Render an object's picture once near the screen: its cover, else its preview or children. */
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
            <Show when={isNear()} fallback={<PictureLoading />}>
                <PictureImage {...properties} holder={holder()} />
            </Show>
        </span>
    );
}

/** Render the room of a picture until it shows. */
function PictureLoading(): JSX.Element {
    return <span data-slot="loading" aria-busy="true" />;
}

/** Render an object's cover, else its app's preview, else the children. */
function PictureImage(
    properties: ObjectPictureProperties & {
        /** The element the picture is in, whose scheme it draws in. */
        readonly holder: HTMLElement | undefined;
    },
): JSX.Element {
    // follow the scheme the page draws the picture in
    const lookup = present(useContext(ObjectLookupContext), "the object lookup of a mounted view");
    const scheme = usePreviewScheme(() => properties.holder);

    // read the object's cover
    const cover = (): Cover | undefined =>
        Presentation.cover(properties.object.presentation, properties.row);

    // read its stored preview
    const client = useClient({ preview }, { scope: () => properties.row.scope });
    const previews = useQuery(() =>
        client.preview.findMany({
            where: {
                parent: {
                    packageId: properties.object.package.id,
                    type: properties.object.name,
                    id: properties.row.id,
                },
            },
        }),
    );
    const stored = () => previews()[0];

    return (
        <AsyncBoundary fallback={<PictureLoading />}>
            <Show
                when={cover()}
                fallback={
                    <Show when={stored()} fallback={properties.children}>
                        {(shown) => (
                            <img
                                data-slot="object-picture"
                                src={lookup.address(
                                    { type: preview, row: shown() },
                                    scheme(),
                                    shown()[scheme()],
                                )}
                                alt=""
                                {...style.attrs(styles.image)}
                            />
                        )}
                    </Show>
                }
            >
                {(image) => (
                    <img
                        data-slot="object-picture"
                        src={lookup.address(
                            { type: properties.object, row: properties.row },
                            present(properties.object.presentation.cover, "a cover field").field,
                            image().file,
                        )}
                        alt=""
                        {...style.attrs(styles.image, styles.focus(image().focus))}
                    />
                )}
            </Show>
        </AsyncBoundary>
    );
}
