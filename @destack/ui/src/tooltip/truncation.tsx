import { type JSX, onSettled, untrack, useActions } from "@destack/view";
import { OpenChange } from "../layer/index.ts";
import { Tooltip, TooltipContent, TooltipState } from "./tooltip.tsx";

/** The elements from the pointer up that may cut its text: a mark, its line, the line's box. */
const DEPTH = 4;

/** What shows on hover already: a tooltip's trigger, a card's, or an element with a title. */
const DESCRIBED = "[data-slot=tooltip-trigger], [data-preview], [title]";

/** Show the whole of a text the page cuts short, while a pointer rests on it. */
export function TruncationTooltip(): JSX.Element {
    // follow the pointer from one cut text of the view to the next
    const actions = useActions();
    const tooltip = new TooltipState<string>();
    onSettled(() => {
        // close as the pointer leaves the text, or presses
        const listening = new AbortController();
        const options = { signal: listening.signal, passive: true };
        let shown: HTMLElement | undefined;
        const enter = (event: PointerEvent): void => {
            // leave the text the pointer moves within
            const { target } = event;
            const isResting = event.pointerType !== "touch" && target instanceof Element;
            const cut =
                isResting && actions.contains(target) ? truncationAround(target) : undefined;
            if (cut === shown) {
                return;
            }

            // open the next one's text
            shown = cut;
            if (cut === undefined) {
                tooltip.closeLater(new OpenChange("trigger-hover", event));
            } else {
                const payload = cut.textContent.replaceAll(/\s+/gu, " ").trim();
                tooltip.openLater(
                    new OpenChange("trigger-hover", event, { element: cut, payload }),
                );
            }
        };
        const press = (event: PointerEvent): void => {
            if (untrack(tooltip.isOpen) || shown !== undefined) {
                tooltip.close(new OpenChange("trigger-press", event));
            }
        };
        document.addEventListener("pointerover", enter, options);
        document.addEventListener("pointerdown", press, options);

        return () => listening.abort();
    });

    return (
        <Tooltip state={tooltip}>
            {(payload) => <TooltipContent aria-hidden="true">{payload()}</TooltipContent>}
        </Tooltip>
    );
}

/** Find the text cut short around an element, none where hovering it shows something already. */
function truncationAround(target: Element): HTMLElement | undefined {
    // look from the element up to its line's box
    let element: Element | null = target;
    for (let depth = 0; element instanceof HTMLElement && depth < DEPTH; depth += 1) {
        if (isTruncated(element)) {
            return element.closest(DESCRIBED) === null ? element : undefined;
        }
        element = element.parentElement;
    }

    return undefined;
}

/** Read whether an element ends its text in "…", on one line or on the last it clamps to. */
function isTruncated(element: HTMLElement): boolean {
    // measure first, as most elements fit their text
    const isWide = element.scrollWidth > element.clientWidth;
    const isTall = element.scrollHeight > element.clientHeight;
    if (!isWide && !isTall) {
        return false;
    }
    const { overflowX, textOverflow, webkitLineClamp } = getComputedStyle(element);

    return isWide && overflowX !== "visible" && textOverflow === "ellipsis"
        ? true
        : isTall && webkitLineClamp !== "none";
}
