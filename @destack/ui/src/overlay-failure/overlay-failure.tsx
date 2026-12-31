import { AsyncBoundary } from "../boundary/index.ts";
import { t } from "@destack/locale";
import * as style from "@destack/style";
import { color, size, space } from "@destack/theme/tokens.stylex";
import { text } from "@destack/theme/text";
import { type JSX, Match, reload, Switch, useActions, useLocale } from "@destack/view";
import { type ViewErroredProperties, ViewState } from "@destack/view/declare";
import { Button } from "../button/index.ts";
import { Icon } from "../icon/index.ts";
import { Loader } from "../loader/index.ts";

/** The styles of an overlay's failure. */
const styles = style.create({
    // lay out as a muted row
    overlay: {
        display: "flex",
        alignItems: "center",
        minHeight: size.row,
        gap: space.rowGap,
        paddingBlock: space.rowBlock,
        paddingInline: space.rowInset,
        color: color.mutedForeground,
    },
    // take the room between the mark and the retry
    title: {
        flexGrow: 1,
    },
});

/** Render an overlay's failure as a row with its title, and a button that retries or reloads. */
export function OverlayFailure(properties: ViewErroredProperties): JSX.Element {
    // show a missing grant as no access
    const locale = useLocale();
    const actions = useActions();
    const state = () => {
        const kind = ViewState.of(properties.failure);

        return kind === "ungranted" ? "forbidden" : kind;
    };
    const description = () => ViewState.describe(state());

    return (
        <div role="alert" data-slot="overlay-failure" {...style.attrs(text.sm, styles.overlay)}>
            {/* Mark and title */}
            <Icon icon="triangle-exclamation-point" />
            <span {...style.attrs(styles.title)}>{locale().render(description().title)}</span>

            {/* Reload of an outdated page, else a retry */}
            <Switch>
                <Match when={state() === "outdated"}>
                    <Button
                        variant="ghost"
                        size="sm"
                        onClick={(event) =>
                            void actions.run(reload, event.currentTarget).catch(reportError)
                        }
                    >
                        {locale().render(t.context("action")`Reload`)}
                    </Button>
                </Match>
                <Match when={properties.retry}>
                    {(retry) => (
                        <Button variant="ghost" size="sm" onClick={() => retry()()}>
                            {locale().render(t.context("action")`Try again`)}
                        </Button>
                    )}
                </Match>
            </Switch>
        </div>
    );
}

/** Load an overlay's content, and show its failure in the overlay. */
export function OverlayBoundary(properties: {
    /** The content. */
    readonly children: JSX.Element;
}): JSX.Element {
    return (
        <AsyncBoundary fallback={<Loader />} ungranted="show" failure={OverlayFailure}>
            {properties.children}
        </AsyncBoundary>
    );
}
