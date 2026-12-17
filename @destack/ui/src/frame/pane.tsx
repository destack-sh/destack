import * as style from "@destack/style";
import { type JSX, Show } from "@destack/view";
import { FrameElement, type FrameElementProperties } from "@destack/view/frame";
import { Loader } from "../loader/index.ts";
import { FrameActionMenu } from "./menu.tsx";

/** The styles of a frame's pane: the frame and its loading indicator in one cell. */
const styles = style.create({
    pane: {
        display: "grid",
        gridTemplate: "minmax(0, 1fr) / minmax(0, 1fr)",
    },
    layer: {
        gridArea: "1 / 1",
    },
});

/** Render an app's frame, its loading indicator until its first render shows, and its menu. */
export function FramePane(properties: FrameElementProperties): JSX.Element {
    // show the indicator until the frame shows or fails
    const isLoading = () => !properties.frame.isShown() && properties.frame.failure() === null;

    return (
        <div {...style.attrs(styles.pane, properties.xstyle)}>
            {/* Frame */}
            <FrameElement {...properties} xstyle={styles.layer} />

            {/* Loading indicator */}
            <Show when={isLoading()}>
                <Loader xstyle={styles.layer} />
            </Show>

            {/* Menu the app opened over the window */}
            <Show when={properties.frame.menu()}>
                {(menu) => <FrameActionMenu menu={menu()} />}
            </Show>
        </div>
    );
}
