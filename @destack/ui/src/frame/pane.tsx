import { Failure } from "@destack/error";
import * as style from "@destack/style";
import { back, createEffect, createSignal, type JSX, Show, useOutdated } from "@destack/view";
import { ViewState } from "@destack/view/declare";
import { ViewError } from "@destack/view/error";
import { FrameElement, type FrameElementProperties, useFrames } from "@destack/view/frame";
import { createBack } from "../layer/index.ts";
import { Loader } from "../loader/index.ts";
import { bands } from "../shell/bands.stylex.ts";
import { useShellMaybe } from "../shell/index.ts";
import { PageErrored, PageWaiting, ViewErrored } from "../view-state/index.ts";
import { FrameActionMenu } from "./menu.tsx";
import { FrameScrim } from "./scrim.tsx";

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
});

/** Render an app's frame, its loading indicator, its failure and its menu. */
export function FramePane(properties: FrameElementProperties): JSX.Element {
    // show the indicator until the frame shows or fails, and leave an app that shows as it waits
    const isWaiting = () => properties.frame.wait() !== null && !properties.frame.isShown();
    const isLoading = () =>
        !properties.frame.isShown() && properties.frame.failure() === null && !isWaiting();

    // leave a panel empty beside its app's own wait or failure
    const frames = useFrames();
    const isBeside = () => frames().isBesideFailure(properties.frame);

    // go back in the app first while its dialog or sheet covers it
    const goBack = () => {
        properties.frame.run(back.reference, {}).catch(reportError);
    };
    createBack(() => properties.frame.isCovered(), goBack);

    // cover the shell's bar with the app's dialogs and sheets
    const shell = useShellMaybe();
    createEffect(
        () => properties.frame.isCovered(),
        (isCovered) => (isCovered ? shell?.cover() : undefined),
    );

    // dim the window around the pane with the app's dialogs and sheets
    const [pane, setPane] = createSignal<HTMLElement | undefined>(undefined, { ownedWrite: true });

    // follow whether the shell's page is outdated
    const isOutdated = useOutdated();

    // show a failure, except one the panel settles
    const failure = () => {
        // read the frame's failure, or its wait for code a new version replaced
        const wait = properties.frame.wait();
        const isReplaced = isOutdated() && wait?.reason === "MODULE_UNREACHABLE";
        const thrown = properties.frame.failure() ?? (isReplaced ? wait : null);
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

    // give no retry to a frame that opens again by itself
    const retry = () => (properties.frame.wait() === null ? () => properties.frame.retry() : null);

    return (
        <div
            ref={(created: HTMLElement) => setPane(created)}
            {...style.attrs(styles.pane, properties.xstyle)}
        >
            {/* Frame */}
            <FrameElement {...properties} xstyle={styles.layer} />

            {/* Loading indicator of the app, over its page alone */}
            <Show when={isLoading() && properties.panel === undefined}>
                <Loader xstyle={styles.layer} />
            </Show>

            {/* Wait for a server without an answer */}
            <Show when={isWaiting() && failure() === null && properties.panel === undefined}>
                <div {...style.attrs(styles.layer)}>
                    <PageWaiting />
                </div>
            </Show>

            {/* Failure */}
            <Show when={isBeside() ? null : failure()} keyed>
                {(failed) => (
                    <div {...style.attrs(styles.layer)}>
                        <Show
                            when={properties.panel === undefined}
                            fallback={<ViewErrored failure={failed} retry={retry()} />}
                        >
                            <PageErrored failure={failed} retry={retry()} />
                        </Show>
                    </div>
                )}
            </Show>

            {/* Scrim around the app */}
            <FrameScrim frame={properties.frame} element={pane} onPress={goBack} />

            {/* Menu the app opened over the window */}
            <Show when={properties.frame.menu()} keyed>
                {(menu) => <FrameActionMenu menu={menu} />}
            </Show>
        </div>
    );
}
