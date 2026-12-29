import { t } from "@destack/locale";
import { Boundary, type Component, type JSX, Loading, merge, useLocale } from "@destack/view";
import { type ViewErroredProperties, ViewState } from "@destack/view/declare";
import { Button } from "../button/index.ts";
import { Icon } from "../icon/index.ts";
import { SkeletonText } from "../skeleton/index.ts";
import { Tooltip, TooltipContent, TooltipTrigger } from "../tooltip/index.ts";

/** The properties of a part that loads and fails by itself. */
export interface AsyncBoundaryProperties {
    /** What shows while the children load, two lines by default, null for nothing. */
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

    return (
        <Loading on={properties.on} fallback={shown.fallback}>
            {/* A failure ends the loading */}
            <Boundary ungranted={shown.ungranted} fallback={shown.failure}>
                {properties.children}
            </Boundary>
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
        <Tooltip>
            {/* Mark */}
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
                        aria-disabled={properties.retry === null ? "true" : undefined}
                        onClick={() => properties.retry?.()}
                    >
                        <Icon icon="triangle-exclamation-point" />
                    </Button>
                )}
            />

            {/* Description */}
            <TooltipContent>
                {title()}. {description()}
            </TooltipContent>
        </Tooltip>
    );
}
