import { type JSX, useLocale } from "@destack/view";
import { type ViewErroredProperties, ViewState } from "@destack/view/declare";
import { Button } from "../button/index.ts";
import { Icon } from "../icon/index.ts";
import { Tooltip, TooltipContent, TooltipTrigger } from "../tooltip/index.ts";

/** Render a boundary's failure as a mark that retries its children. */
export function BoundaryFailure(properties: ViewErroredProperties): JSX.Element {
    // read the failure's text
    const locale = useLocale();
    const described = () => ViewState.describe(ViewState.of(properties.failure));
    const title = () => locale().render(described().title);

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
                        onClick={() => properties.retry()}
                    >
                        <Icon icon="triangle-exclamation-point" />
                    </Button>
                )}
            />

            {/* Description */}
            <TooltipContent>
                {title()}. {locale().render(described().description)}
            </TooltipContent>
        </Tooltip>
    );
}
