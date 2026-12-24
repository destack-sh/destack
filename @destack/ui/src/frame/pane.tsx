import { Failure } from "@destack/error";
import * as style from "@destack/style";
import { space } from "@destack/theme/tokens.stylex";
import { back, createEffect, type JSX, Show, useOutdated } from "@destack/view";
import { ViewState } from "@destack/view/declare";
import { ViewError } from "@destack/view/error";
import { FrameElement, type FrameElementProperties } from "@destack/view/frame";
import { createBack } from "../layer/index.ts";
import { Loader } from "../loader/index.ts";
import { bands, bar } from "../shell/bands.stylex.ts";
import { useShellMaybe } from "../shell/index.ts";
import { SkeletonText } from "../skeleton/index.ts";
import { PageErrored, ViewErrored } from "../view-state/index.ts";
import { FrameActionMenu } from "./menu.tsx";

/** The styles of a frame's pane: the frame and its loading indicator in one cell. */
const styles = style.create({
    pane: {
        // reset the room of the window's buttons
        [bands.room]: "0px",
        display: "grid",
        gridTemplate: "minmax(0, 1fr) / minmax(0, 1fr)",
    },
    layer: {
        gridArea: "1 / 1",
    },
    // start the lines where the app's bar starts
    skeleton: {
        paddingBlock: space[4],
        paddingInline: bar.inset,
    },
});

/** Render an app's frame, its loading indicator, its failure and its menu. */
export function FramePane(properties: FrameElementProperties): JSX.Element {
    // show the indicator until the frame shows or fails
    const isLoading = () => !properties.frame.isShown() && properties.frame.failure() === null;

    // go back in the app first while its dialog or sheet covers it
    createBack(
        () => properties.frame.isCovered(),
        () => {
            properties.frame.run(back.reference, {}).catch(reportError);
        },
    );

    // cover the shell's bar with the app's dialogs and sheets
    const shell = useShellMaybe();
    createEffect(
        () => properties.frame.isCovered(),
        (isCovered) => (isCovered ? shell?.cover() : undefined),
    );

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

        // check for a refused sign-in
        const isRefused = state === "unauthorized" && properties.frame.kind() === "frame";

        // show nothing in an outdated panel
        const isStale = state === "outdated" || (isRefused && isOutdated());
        if (isStale && properties.panel !== undefined) {
            return null;
        }

        // offer a reload
        if (failed !== null && isRefused && isOutdated()) {
            return Failure.of(
                ViewError.of(
                    "BUILD_CONFLICT",
                    `cannot sign app '${properties.title}' in: its origin serves another build`,
                    { cause: Failure.error(failed) },
                ),
            );
        }
        // show the refused sign-in
        else if (failed !== null && isRefused) {
            return Failure.of(
                ViewError.of(
                    "SIGN_IN_UNAVAILABLE",
                    `app '${properties.title}' is unavailable: its sign-in was refused`,
                    { cause: Failure.error(failed) },
                ),
            );
        }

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

            {/* Lines while a panel loads, as the tab's content has the one indicator */}
            <Show when={isLoading() && properties.panel !== undefined}>
                <div {...style.attrs(styles.layer, styles.skeleton)}>
                    <SkeletonText lines={3} />
                </div>
            </Show>

            {/* Loading indicator of the content */}
            <Show when={isLoading() && properties.panel === undefined}>
                <Loader xstyle={styles.layer} />
            </Show>

            {/* Failure */}
            <Show when={failure()} keyed>
                {(failed) => (
                    <div {...style.attrs(styles.layer)}>
                        <Show
                            when={properties.panel === undefined}
                            fallback={
                                <ViewErrored
                                    failure={failed}
                                    retry={() => properties.frame.retry()}
                                />
                            }
                        >
                            <PageErrored failure={failed} retry={() => properties.frame.retry()} />
                        </Show>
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
