import { defineScenario } from "@destack/scenario";
import * as style from "@destack/style";
import {
    createMemo,
    createSignal,
    For,
    type JSX,
    onCleanup,
    Show,
    useEnvironment,
} from "@destack/view";
import { viewInteraction } from "@destack/view/scenario";
import { Press } from "../interaction/index.ts";
import { OpenChange } from "../layer/index.ts";
import { Popover, PopoverContent, PopoverTrigger } from "./popover.tsx";
import { PopoverState } from "./state.ts";

/** The farthest a popover below its trigger may sit from it, in pixels. */
const GAP = 32;

/** The milliseconds after which the content of a popover arrives, past the loading delay. */
const ARRIVAL = 600;

/** The styles of the triggers past the ends of the screen. */
const styles = style.create({
    top: {
        position: "fixed",
        insetBlockStart: -8,
    },
    bottom: {
        position: "fixed",
        insetBlockEnd: -8,
    },
    end: {
        position: "fixed",
        insetBlockEnd: 20,
    },
    people: {
        blockSize: 2000,
    },
    days: {
        display: "flex",
        gap: 320,
    },
    toolbar: {
        whiteSpace: "nowrap",
    },
});

/** A popover the browser opens from its trigger, beside the trigger from its first frame. */
export const popoverOpenFirstFrame = defineScenario({
    of: Popover,
    interaction: viewInteraction,
    name: "openFirstFrame",
    render: () => <FirstFrame />,
    when: [{ click: { role: "button", name: "Share" } }],
    then: [{ count: { text: "Anchored on its first frame" }, is: 1 }],
});

/** A popover too tall for either side of a trigger near the screen's end, scrolled above it. */
export const popoverTall = defineScenario({
    of: Popover,
    interaction: viewInteraction,
    name: "tall",
    render: () => (
        <div {...style.attrs(styles.end)}>
            <Popover>
                <PopoverTrigger>Share</PopoverTrigger>
                <PopoverContent>
                    <div data-slot="people" {...style.attrs(styles.people)}>
                        Everyone in the space
                    </div>
                </PopoverContent>
            </Popover>
        </div>
    ),
    when: [{ click: { role: "button", name: "Share" } }],
    then: [{ style: "height", of: { css: "[data-slot=popover-content]" }, is: "748px" }],
});

/** A popover whose content arrives after it opened, in place of its loading indicator. */
export const popoverLoad = defineScenario({
    of: Popover,
    interaction: viewInteraction,
    name: "load",
    render: () => <Loaded />,
    when: [{ click: { role: "button", name: "Share" } }],
    then: [
        { texts: { css: "[data-slot=popover-content]:popover-open" }, is: ["Three people"] },
        { count: { css: "[data-slot=loader]" }, is: 0 },
    ],
});

/** A popover opened from a toolbar that keeps its words on one line, wrapping its own. */
export const popoverWrap = defineScenario({
    of: Popover,
    interaction: viewInteraction,
    name: "wrap",
    render: () => (
        <div {...style.attrs(styles.toolbar)}>
            <Popover>
                <PopoverTrigger>Share</PopoverTrigger>
                <PopoverContent>
                    Send the link to people who are not on Destack yet. Destack does not email them.
                </PopoverContent>
            </Popover>
        </div>
    ),
    when: [{ click: { role: "button", name: "Share" } }],
    then: [{ style: "white-space", of: { css: "[data-slot=popover-content]" }, is: "normal" }],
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

/** A popover opened by presses on elements without a trigger, which moves between them. */
export const popoverOpenByPress = defineScenario({
    of: Popover,
    interaction: viewInteraction,
    name: "openByPress",
    render: () => <PressedDays />,
    when: [
        {
            click: { role: "button", name: "Monday" },
            then: [{ texts: { role: "dialog" }, is: ["Plans of Monday"] }],
        },
        {
            click: { role: "button", name: "Tuesday" },
            then: [{ texts: { role: "dialog" }, is: ["Plans of Tuesday"] }],
        },
        {
            click: { role: "button", name: "Tuesday" },
            then: [{ texts: { role: "dialog" }, is: [] }],
        },
        {
            click: { role: "button", name: "Tuesday" },
            then: [{ texts: { role: "dialog" }, is: ["Plans of Tuesday"] }],
        },
    ],
});

/** Render two days whose press opens one popover beside the pressed day. */
function PressedDays(): JSX.Element {
    const plans = new PopoverState<string>();
    const open = (day: string, element: HTMLElement) =>
        plans.open(new OpenChange("trigger-press", undefined, { element, payload: day }));

    return (
        <div {...style.attrs(styles.days)}>
            {/* Days */}
            <PressedDay name="Monday" onPress={open} />
            <PressedDay name="Tuesday" onPress={open} />

            {/* Plans of the pressed day */}
            <Popover state={plans}>
                <PopoverContent>Plans of {plans.state.payload()}</PopoverContent>
            </Popover>
        </div>
    );
}

/** Render a day that hands its element on as it is pressed. */
function PressedDay(properties: {
    /** The day's name. */
    readonly name: string;
    /** Handle a press on the day. */
    readonly onPress: (name: string, element: HTMLElement) => void;
}): JSX.Element {
    let element: HTMLButtonElement | undefined;
    const press = new Press({
        onPress: () => element !== undefined && properties.onPress(properties.name, element),
    });

    return (
        <button
            type="button"
            {...press.attributes()}
            ref={[press.attributes().ref, (day) => (element = day)]}
        >
            {properties.name}
        </button>
    );
}

/** Popovers beside triggers cut off by the top and the bottom of the screen, both fully on it. */
export const popoverCutOffTrigger = defineScenario({
    of: Popover,
    interaction: viewInteraction,
    name: "cutOffTrigger",
    render: () => <CutOffTriggers />,
    when: [
        {
            click: { role: "button", name: "Top" },
            then: [{ text: { role: "status" }, is: "4 px from the top" }],
        },
        { press: "Escape" },
        {
            click: { role: "button", name: "Bottom" },
            then: [{ text: { role: "status" }, is: "4 px from the bottom" }],
        },
    ],
});

/** Render a trigger past each end of the screen, telling how far their popovers stay from it. */
function CutOffTriggers(): JSX.Element {
    // read the shown popover's distance from the nearer end once it is placed
    const { display } = useEnvironment();
    const [placed, setPlaced] = createSignal<string>();
    const read = () => {
        // skip a popover that closed
        const content = document.querySelector<HTMLElement>(
            "[data-slot=popover-content]:popover-open",
        );
        if (content === null) {
            return;
        }

        // measure its layout from both ends, apart from its opening motion
        const { offsetTop, offsetHeight } = content;
        const below = document.documentElement.clientHeight - offsetTop - offsetHeight;
        setPlaced(
            offsetTop < below
                ? `${String(offsetTop)} px from the top`
                : `${String(below)} px from the bottom`,
        );
    };

    return (
        <>
            <For each={["Top", "Bottom"]}>
                {(title) => (
                    <Popover onOpenChange={() => void display.frame().then(read, reportError)}>
                        <PopoverTrigger xstyle={title === "Top" ? styles.top : styles.bottom}>
                            {title}
                        </PopoverTrigger>
                        <PopoverContent side="right" align="start">
                            Anyone with the link can view.
                        </PopoverContent>
                    </Popover>
                )}
            </For>
            <Show when={placed()}>{(text) => <p role="status">{text()}</p>}</Show>
        </>
    );
}

/** Render a popover whose text arrives a while after it opened. */
function Loaded(): JSX.Element {
    // let the text arrive after the popover opened
    const { clock } = useEnvironment();
    const { promise, resolve } = Promise.withResolvers<string>();
    const load = () => void clock.setTimeout(() => resolve("Three people"), ARRIVAL);

    return (
        <Popover onOpenChange={load}>
            <PopoverTrigger>Share</PopoverTrigger>
            <PopoverContent>
                <Arriving text={promise} />
            </PopoverContent>
        </Popover>
    );
}

/** Show a text once it arrives. */
function Arriving(properties: { readonly text: Promise<string> }): JSX.Element {
    const text = createMemo(() => properties.text);

    return <p>{text()}</p>;
}
