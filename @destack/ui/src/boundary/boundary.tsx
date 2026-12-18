import { t } from "@destack/locale";
import * as style from "@destack/style";
import { color, space } from "@destack/theme/tokens.stylex";
import { text } from "@destack/theme/text";
import { type JSX, useLocale } from "@destack/view";
import { type ViewErroredProperties, ViewState } from "@destack/view/declare";
import { Button } from "../button/index.ts";
import { Icon } from "../icon/index.ts";
import { Tooltip, TooltipContent, TooltipTrigger } from "../tooltip/index.ts";

/** The styles of an overlay's failure. */
const styles = style.create({
    // sit in a row's room, muted, its retry at the end
    overlay: {
        display: "flex",
        alignItems: "center",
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

/** Render an overlay's failure as a row with its title, and a button that retries its children. */
export function OverlayFailure(properties: ViewErroredProperties): JSX.Element {
    // show a missing grant as no access
    const locale = useLocale();
    const state = () => {
        const read = ViewState.of(properties.failure);

        return read === "ungranted" ? "forbidden" : read;
    };
    const described = () => ViewState.describe(state());

    return (
        <div role="alert" data-slot="overlay-failure" {...style.attrs(text.sm, styles.overlay)}>
            {/* Mark and title */}
            <Icon icon="triangle-exclamation-point" />
            <span {...style.attrs(styles.title)}>{locale().render(described().title)}</span>

            {/* Retry */}
            <Button variant="ghost" size="sm" onClick={() => properties.retry()}>
                {locale().render(t.context("action")`Try again`)}
            </Button>
        </div>
    );
}
