import { t } from "@destack/locale";
import {
    Boundary,
    type Component,
    isDecoration,
    type JSX,
    Loading,
    merge,
    useLocale,
} from "@destack/view";
import { type ViewErroredProperties, ViewState } from "@destack/view/declare";
import * as style from "@destack/style";
import { color, size, space } from "@destack/theme/tokens.stylex";
import { Button } from "../button/index.ts";
import { Icon } from "../icon/index.ts";
import { SkeletonText } from "../skeleton/index.ts";
import { Tooltip, TooltipContent, TooltipTrigger } from "../tooltip/index.ts";

/** The room a failure's title takes beside its mark, about three words. */
const WIDE_QUERY = "@container (min-width: 10rem)";

/** The styles of a boundary's failure: a mark, with its title where the place has the room. */
const styles = style.create({
    // take the width of a block in a line of text too, and a mark's beside other content
    place: {
        display: "block",
        containerType: "inline-size",
        minInlineSize: size[1],
    },
    mark: {
        maxInlineSize: "100%",
        width: { default: size[1], [WIDE_QUERY]: "fit-content" },
        gap: { default: 0, [WIDE_QUERY]: space[2] },
        color: color.mutedForeground,
        // read as text while there is nothing to press
        opacity: 1,
    },
    title: {
        display: { default: "none", [WIDE_QUERY]: "block" },
        overflow: "hidden",
        textOverflow: "ellipsis",
        whiteSpace: "nowrap",
        fontWeight: "normal",
    },
});

/** The properties of a part that loads and fails by itself. */
export interface AsyncBoundaryProperties {
    /** What shows while the children load, two lines by default, null for a decoration. */
    readonly fallback?: JSX.Element;
    /** The value whose change loads the children anew. */
    readonly on?: unknown;
    /** What draws a failure of the children, a mark that retries by default. */
    readonly failure?: Component<ViewErroredProperties>;
    /** Whether a missing grant goes to the view to ask the person, the default, or shows here. */
    readonly ungranted?: "ask" | "show";
    /** The children, which read their own data. */
    readonly children: JSX.Element;
}

/** Load children and show their failure in place, so what is around them stays as it is. */
export function AsyncBoundary(properties: AsyncBoundaryProperties): JSX.Element {
    // show two lines and a mark unless its caller gives others
    const shown = merge(
        {
            ungranted: "ask" as const,
            failure: BoundaryFailure,
            get fallback(): JSX.Element {
                return <SkeletonText lines={2} />;
            },
        },
        properties,
    );

    // end the loading with a failure too
    const content = () => (
        <Boundary ungranted={shown.ungranted} fallback={shown.failure}>
            {properties.children}
        </Boundary>
    );

    return isDecoration(properties) ? (
        <Loading on={properties.on} fallback={null}>
            {content()}
        </Loading>
    ) : (
        <Loading on={properties.on} fallback={shown.fallback}>
            {content()}
        </Loading>
    );
}

/** Render a boundary's failure as a mark, which retries its children unless it ends by itself. */
export function BoundaryFailure(properties: ViewErroredProperties): JSX.Element {
    // read the failure's text
    const locale = useLocale();
    const state = () => ViewState.of(properties.failure);
    const title = () => locale().render(ViewState.describe(state()).title);
    const description = () => {
        const isRecovering = properties.retry === null;

        return locale().render(
            ViewState.description(state(), isRecovering) ?? t.context("action")`Try again`,
        );
    };

    return (
        <span {...style.attrs(styles.place)}>
            <Tooltip>
                {/* Mark, and its title in a wide place */}
                <TooltipTrigger
                    render={(attributes) => (
                        <Button
                            {...attributes}
                            role="alert"
                            isIconOnly
                            variant="ghost"
                            size="sm"
                            aria-label={title()}
                            data-slot="boundary-failure"
                            xstyle={styles.mark}
                            aria-disabled={properties.retry === null ? "true" : undefined}
                            onClick={() => properties.retry?.()}
                        >
                            <Icon icon="triangle-exclamation-point" />
                            <span {...style.attrs(styles.title)}>{title()}</span>
                        </Button>
                    )}
                />

                {/* Description */}
                <TooltipContent>
                    {title()}. {description()}
                </TooltipContent>
            </Tooltip>
        </span>
    );
}
