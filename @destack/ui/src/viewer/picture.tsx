import * as style from "@destack/style";
import { type JSX, Show } from "@destack/view";
import type { ViewerState } from "./state.ts";
import {
    Viewer,
    ViewerActions,
    ViewerClose,
    ViewerCount,
    ViewerDownload,
    ViewerHeader,
    ViewerNext,
    ViewerPrevious,
    ViewerStage,
    ViewerTitle,
    ViewerZoom,
} from "./viewer.tsx";

/** A picture a viewer shows. */
export interface ViewerPicture {
    /** What tells it from the others. */
    readonly key: string;
    /** The address of the image. */
    readonly source: string;
    /** The name it is saved under. */
    readonly name: string;
    /** The text standing for the image. */
    readonly alternative: string;
    /** Its width by its height. */
    readonly ratio: number;
}

/** Render the viewer over pictures. */
export function PictureViewer(properties: {
    /** The pictures, and the one it shows. */
    readonly state: ViewerState<ViewerPicture>;
}): JSX.Element {
    // mount the viewer only while it shows, as most pictures never open
    return (
        <Show when={properties.state.dialog.state.isPresent()}>
            <Viewer state={properties.state}>
                {(picture) => (
                    <>
                        {/* Title, count and actions */}
                        <ViewerHeader>
                            <ViewerTitle>{picture().alternative}</ViewerTitle>
                            <ViewerCount />
                            <ViewerActions>
                                <ViewerDownload href={picture().source} name={picture().name} />
                                <ViewerClose />
                            </ViewerActions>
                        </ViewerHeader>

                        {/* Image */}
                        <ViewerStage state={properties.state}>
                            {(shown) => (
                                <ViewerZoom ratio={shown().ratio}>
                                    <img
                                        src={shown().source}
                                        alt={shown().alternative}
                                        {...style.attrs(styles.image)}
                                    />
                                </ViewerZoom>
                            )}
                        </ViewerStage>

                        {/* Steps */}
                        <ViewerPrevious />
                        <ViewerNext />
                    </>
                )}
            </Viewer>
        </Show>
    );
}

/** The styles of a picture viewer. */
const styles = style.create({
    // an image filling its zoom
    image: {
        display: "block",
        inlineSize: "100%",
        blockSize: "100%",
        objectFit: "contain",
    },
});
