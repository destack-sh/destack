import { Cover, type ObjectRow, type ObjectType, Presentation, preview } from "@destack/object";
import * as style from "@destack/style";
import {
    Boundary,
    createSignal,
    type JSX,
    Loading,
    ObjectLookupContext,
    Show,
    useClient,
    useContext,
    useQuery,
} from "@destack/view";
import { usePreviewScheme } from "@destack/view/media";
import { present } from "@destack/schema";
import { BoundaryFailure } from "../boundary/index.ts";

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

/** Render an object's picture: its cover, else its app's preview, else the children. */
export function ObjectPicture(properties: ObjectPictureProperties): JSX.Element {
    // follow the scheme the page draws the picture in
    const lookup = present(useContext(ObjectLookupContext), "the object lookup of a mounted view");
    const [holder, setHolder] = createSignal<HTMLElement>();
    const scheme = usePreviewScheme(holder);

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
        <span data-slot="object-picture-holder" ref={setHolder} {...style.attrs(styles.holder)}>
            <Boundary ungranted="ask" fallback={BoundaryFailure}>
                <Loading fallback={<span data-slot="loading" aria-busy="true" />}>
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
                                    present(properties.object.presentation.cover, "a cover field")
                                        .field,
                                    image().file,
                                )}
                                alt=""
                                {...style.attrs(styles.image, styles.focus(image().focus))}
                            />
                        )}
                    </Show>
                </Loading>
            </Boundary>
        </span>
    );
}
