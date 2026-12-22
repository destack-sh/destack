import { Failure } from "@destack/error";
import * as style from "@destack/style";
import { type JSX, Show, useOutdated } from "@destack/view";
import { ViewState } from "@destack/view/declare";
import { FrameElement, type FrameElementProperties } from "@destack/view/frame";
import { Loader } from "../loader/index.ts";
import { ViewErrored } from "../view-state/index.ts";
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

/** Render an app's frame, its loading indicator, its failure and its menu. */
export function FramePane(properties: FrameElementProperties): JSX.Element {
    // show the indicator until the frame shows or fails
    const isLoading = () => !properties.frame.isShown() && properties.frame.failure() === null;

    // follow whether the shell's page is outdated
    const isOutdated = useOutdated();

    // show a failure, except one the panel settles
    const failure = () => {
        // read the frame's failure, one of code a new version replaced as such, and its state
        const thrown = properties.frame.failure();
        const failed =
            thrown === null
                ? null
                : Failure.of(ViewState.error(Failure.error(thrown), isOutdated()));
        const state = failed === null ? null : ViewState.of(failed);

        // pass a page-wide failure up to the page
        if (failed !== null && state !== null && ViewState.isPageWide(state)) {
            throw Failure.error(failed);
        }

        // hide a panel's missing grant
        const isPanelGrant = properties.panel !== undefined && state === "ungranted";

        return isPanelGrant ? null : failed;
    };

    return (
        <div {...style.attrs(styles.pane, properties.xstyle)}>
            {/* Frame */}
            <FrameElement {...properties} xstyle={styles.layer} />

            {/* Loading indicator */}
            <Show when={isLoading()}>
                <Loader xstyle={styles.layer} />
            </Show>

            {/* Failure */}
            <Show when={failure()} keyed>
                {(failed) => (
                    <div {...style.attrs(styles.layer)}>
                        <ViewErrored failure={failed} retry={() => properties.frame.retry()} />
                    </div>
                )}
            </Show>

            {/* Menu the app opened over the window */}
            <Show when={properties.frame.menu()}>
                {(menu) => <FrameActionMenu menu={menu()} />}
            </Show>
        </div>
    );
}
