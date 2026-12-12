import type { Failure } from "@destack/error";
import { type JSX, Region, useLocale } from "@destack/view";
import { ViewState } from "@destack/view/declare";
import { Button } from "../button/index.ts";
import { Icon } from "../icon/index.ts";
import { Tooltip, TooltipContent, TooltipTrigger } from "../tooltip/index.ts";

/** The properties of a frame's region: its children, which may fail. */
export interface FrameRegionProperties {
    /** The children. */
    readonly children: JSX.Element;
}

/** Render a region of a frame, showing a failure of its children in their place. */
export function FrameRegion(properties: FrameRegionProperties): JSX.Element {
    return (
        <Region fallback={(failure, retry) => <RegionFailure failure={failure} retry={retry} />}>
            {properties.children}
        </Region>
    );
}

/** Render a region's failure: a mark that tells what failed and draws the region again. */
export function RegionFailure(properties: {
    /** How the region failed. */
    readonly failure: Failure;
    /** Draw the region again. */
    readonly retry: () => void;
}): JSX.Element {
    // read how the failure reads to the person
    const locale = useLocale();
    const described = () => ViewState.describe(ViewState.of(properties.failure));
    const title = () => locale.render(described().title);

    return (
        <Tooltip>
            {/* Mark, which draws the region again */}
            <TooltipTrigger
                render={(attributes) => (
                    <Button
                        {...attributes}
                        role="alert"
                        isIconOnly
                        variant="ghost"
                        size="sm"
                        aria-label={title()}
                        data-slot="region-failure"
                        onClick={() => properties.retry()}
                    >
                        <Icon icon="triangle-alert" />
                    </Button>
                )}
            />

            {/* What failed, and what to do */}
            <TooltipContent>
                {title()}. {locale.render(described().description)}
            </TooltipContent>
        </Tooltip>
    );
}
