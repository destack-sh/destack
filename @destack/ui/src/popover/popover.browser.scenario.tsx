import { t } from "@destack/locale";
import { defineScenario } from "@destack/scenario";
import { createSignal, type JSX, onCleanup, Show, useEnvironment } from "@destack/view";
import { viewInteraction } from "@destack/view/scenario";
import { Popover, PopoverContent, PopoverTrigger } from "./popover.tsx";

/** The farthest a popover below its trigger may sit from it, in pixels. */
const GAP = 32;

/** A popover the browser opens from its trigger, beside the trigger from its first frame. */
export const popoverFirstFrame = defineScenario({
    of: Popover,
    interaction: viewInteraction,
    name: "firstFrame",
    description: t`A popover the browser opens, beside its trigger from its first frame.`,
    render: () => <FirstFrame />,
    when: [{ click: { role: "button", name: "Share" } }],
    then: [{ count: { text: "Anchored on its first frame" }, is: 1 }],
});

/** Render a popover, telling where its first frame after the browser opens it places it. */
function FirstFrame(): JSX.Element {
    // read the popover's anchor and place in the frame after each show
    const { display } = useEnvironment();
    const [placed, setPlaced] = createSignal<string>();
    const shown = (event: Event) => {
        // leave hides and other overlays
        const content = event.target;
        const isShow = event instanceof ToggleEvent && event.newState === "open";
        if (!isShow || !(content instanceof HTMLElement)) {
            return;
        }
        if (content.dataset["slot"] !== "popover-content") {
            return;
        }

        // place it in the next frame
        void display.frame().then(() => setPlaced(placement(content)), reportError);
    };
    document.addEventListener("beforetoggle", shown, { capture: true });
    onCleanup(() => document.removeEventListener("beforetoggle", shown, { capture: true }));

    return (
        <>
            <Popover>
                <PopoverTrigger>Share</PopoverTrigger>
                <PopoverContent>Anyone with the link can view.</PopoverContent>
            </Popover>
            <Show when={placed()}>{(text) => <p role="status">{text()}</p>}</Show>
        </>
    );
}

/** Tell whether a shown popover takes its trigger's anchor name and sits just below it. */
function placement(content: HTMLElement): string {
    // compare its position anchor with its trigger's name, and its top with the trigger's bottom
    const trigger = document.querySelector("[data-slot=popover-trigger]");
    const name = trigger?.getAttribute("data-anchor-name");
    const anchored = getComputedStyle(content).getPropertyValue("position-anchor");
    const gap =
        content.getBoundingClientRect().top - (trigger?.getBoundingClientRect().bottom ?? 0);

    return anchored === name && gap >= 0 && gap < GAP
        ? "Anchored on its first frame"
        : `Unanchored on its first frame: '${anchored}' for '${String(name)}', ${String(gap)} px below`;
}
