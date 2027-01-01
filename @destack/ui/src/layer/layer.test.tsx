import type { Scheduler } from "@destack/environment";
import { present } from "@destack/schema";
import { expect, onTestFinished, test } from "@destack/test";
import { stubPopovers } from "@destack/view/test";
import { createRoot, createSignal, flush } from "@destack/view";
import { Dismissal, OpenState, TopLayer } from "./index.ts";

test("follow the topmost modal", () => {
    // open two modals, close the lower one first, then the top one
    const [lower, upper] = [document.createElement("dialog"), document.createElement("dialog")];
    const layer = new TopLayer();
    const tops: (string | undefined)[] = [];
    lower.id = "lower";
    upper.id = "upper";
    const stop = layer.subscribe((top) => tops.push(top?.id));
    layer.showModal(lower);
    layer.showModal(upper);
    layer.close(lower);
    layer.close(lower);
    layer.close(upper);
    stop();
    layer.showModal(lower);

    // closing a modal twice tells nobody the second time, and an unsubscribed handler hears nothing
    expect([tops, layer.top()?.id]).toEqual([["lower", "upper", "upper", undefined], "lower"]);
});

test("focus an autofocused dialog without its first button", () => {
    // open a dialog as Chrome does, which focuses the first button of one that is not inert
    const dialog = document.createElement("dialog");
    const button = document.createElement("button");
    const focused: (EventTarget | null)[] = [];
    dialog.tabIndex = -1;
    dialog.autofocus = true;
    dialog.append(button);
    document.body.append(dialog);
    onTestFinished(() => dialog.remove());
    dialog.addEventListener("focusin", (event) => focused.push(event.target));
    dialog.showModal = () => {
        if (!dialog.inert) {
            button.focus();
        }
    };
    new TopLayer().showModal(dialog);

    expect([focused, dialog.inert]).toEqual([[dialog], false]);
});

test("share one top layer per document", () => {
    const element = document.createElement("div");

    expect(TopLayer.of(element)).toBe(TopLayer.of(document.body));
});

/** Run every promise that waits, then go on in a new task. */
async function nextTask(): Promise<void> {
    const { port1, port2 } = new MessageChannel();
    const received = new Promise((resolve) => {
        port1.addEventListener("message", resolve);
    });
    port1.start();
    port2.postMessage(undefined);
    await received;
    port1.close();
}

/** A scheduler whose waiting tasks never run, so only a toggle ends a hold. */
const NEVER: Scheduler = {
    yield: () => new Promise<void>(() => {}),
    run: (start) => start(),
    waitUntil: (settled) => settled,
    task: (start) => start(),
    block: () => undefined,
};

test("order nested shows", () => {
    // ask for a second and a third show while the first runs, the third no longer wanted
    const layer = new TopLayer();
    const [first, second, third] = ["first", "second", "third"].map(() =>
        document.createElement("div"),
    );
    const ran: string[] = [];
    layer.showPopover(
        present(first, "a popover"),
        () => {
            ran.push("first");
            layer.showPopover(
                present(second, "a popover"),
                () => ran.push("second"),
                () => true,
            );
            layer.showPopover(
                present(third, "a popover"),
                () => ran.push("third"),
                () => false,
            );
            ran.push("first done");
        },
        () => true,
    );

    expect(ran).toEqual(["first", "first done", "second"]);
});

test("wait between beforetoggle and toggle", () => {
    // watch a popover, start its show, and ask for another show meanwhile
    const layer = new TopLayer();
    const [popover, other] = [document.createElement("div"), document.createElement("div")];
    const ran: string[] = [];
    layer.watch(popover, NEVER);
    popover.dispatchEvent(new Event("beforetoggle"));
    layer.showPopover(
        other,
        () => ran.push("shown"),
        () => true,
    );
    const held = [...ran];

    // its toggle ends the wait, and the show runs once
    popover.dispatchEvent(new Event("toggle"));
    popover.dispatchEvent(new Event("toggle"));

    expect([held, ran]).toEqual([[], ["shown"]]);
});

test("end the wait on refusal", async () => {
    // refuse the show in the popover's own handler
    const layer = new TopLayer();
    const [popover, other] = [document.createElement("div"), document.createElement("div")];
    const ran: string[] = [];
    layer.watch(popover, NEVER);
    popover.addEventListener("beforetoggle", (event) => event.preventDefault());
    popover.dispatchEvent(new Event("beforetoggle", { cancelable: true }));
    layer.showPopover(
        other,
        () => ran.push("shown"),
        () => true,
    );
    await Promise.resolve();

    expect(ran).toEqual(["shown"]);
});

test("act once an exit ends, though its motion stays listed", async () => {
    // hide an overlay whose motion keeps its last frame
    const layer = new TopLayer();
    const overlay = document.createElement("div");
    const motion = new Animation();
    overlay.getAnimations = () => [motion];
    const ran: string[] = [];
    layer.leave(overlay, () => ran.push("unplace"));
    layer.leave(overlay, () => ran.push("unmount"));
    await nextTask();
    const waiting = [...ran];

    // end the motion
    motion.finish();
    await nextTask();

    expect([waiting, ran]).toEqual([[], ["unplace", "unmount"]]);
});

test("wait for the last exit of an overlay", async () => {
    // hide an overlay, then hide it again before its first exit ends
    const layer = new TopLayer();
    const overlay = document.createElement("div");
    const [first, last] = [new Animation(), new Animation()];
    const ran: string[] = [];
    overlay.getAnimations = () => [first];
    layer.leave(overlay, () => ran.push("first"));
    overlay.getAnimations = () => [last];
    layer.leave(overlay, () => ran.push("last"));
    first.finish();
    await nextTask();
    const waiting = [...ran];

    // end the last exit
    last.finish();
    await nextTask();

    expect([waiting, ran]).toEqual([[], ["first", "last"]]);
});

test("dismiss a popover as focus moves into a frame outside it", () => {
    // open a popover beside a frame
    stubPopovers();
    const popover = document.createElement("div");
    popover.popover = "auto";
    const frame = document.createElement("iframe");
    document.body.append(popover, frame);
    onTestFinished(() => {
        popover.remove();
        frame.remove();
    });
    popover.showPopover();
    const dismissal = new Dismissal();
    dismissal.start(popover);
    onTestFinished(() => dismissal.stop());

    // move focus into the frame
    frame.focus();
    window.dispatchEvent(new FocusEvent("blur"));

    // expect the popover hidden
    expect([popover.matches(":popover-open"), dismissal.change(popover, undefined).reason]).toEqual(
        [false, "focus-out"],
    );
});

test("dismiss a popover as focus leaves its frame", () => {
    // open a popover with a frame inside it
    stubPopovers();
    const popover = document.createElement("div");
    popover.popover = "auto";
    const inside = document.createElement("iframe");
    popover.append(inside);
    document.body.append(popover);
    onTestFinished(() => popover.remove());
    popover.showPopover();
    const dismissal = new Dismissal();
    dismissal.start(popover);
    onTestFinished(() => dismissal.stop());

    // move focus into the frame inside it, then out to the page around the document
    inside.focus();
    window.dispatchEvent(new FocusEvent("blur"));
    const isKept = popover.matches(":popover-open");
    inside.blur();
    window.dispatchEvent(new FocusEvent("blur"));

    // expect it kept for the frame inside, then hidden as focus left
    expect([isKept, popover.matches(":popover-open")]).toEqual([true, false]);
});

test("stop the click of a closing press", () => {
    // open a popover over a row, beside another open popover
    stubPopovers();
    const row = document.createElement("button");
    const around = document.createElement("div");
    const other = document.createElement("button");
    const popover = document.createElement("div");
    around.popover = "manual";
    around.append(other);
    document.body.append(row, around, popover);
    onTestFinished(() => [row, around, popover].forEach((each) => each.remove()));
    around.showPopover();
    const dismissal = new Dismissal();
    onTestFinished(() => dismissal.stop());
    let clicks = 0;
    row.addEventListener("click", () => (clicks += 1));
    other.addEventListener("click", () => (clicks += 1));

    // press a target, close the popover as the platform does, and click twice
    const press = (
        target: HTMLElement,
        pointerType: string,
        options: { sheet?: boolean; mode?: string; isKept?: boolean } = {},
    ) => {
        const { sheet = false, mode = "auto", isKept = false } = options;
        popover.toggleAttribute("data-sheet", sheet);
        popover.setAttribute("popover", mode);
        popover.showPopover();
        dismissal.start(popover);
        target.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true, pointerType }));
        if (!isKept) {
            popover.hidePopover();
            dismissal.stop();
        }
        clicks = 0;
        target.click();
        const first = clicks;
        target.click();
        if (isKept) {
            popover.hidePopover();
        }

        return [first, clicks];
    };

    // expect the first click stopped for a finger and beside a sheet, and every later one let through
    expect({
        finger: press(row, "touch"),
        mouse: press(row, "mouse"),
        mouseBesideSheet: press(row, "mouse", { sheet: true }),
        otherPopover: press(other, "touch"),
        hint: press(row, "touch", { mode: "manual" }),
        stillOpen: press(row, "touch", { isKept: true }),
    }).toEqual({
        finger: [0, 1],
        mouse: [1, 2],
        mouseBesideSheet: [0, 1],
        otherPopover: [1, 2],
        hint: [1, 2],
        stillOpen: [1, 2],
    });
});

test("wait for a new press to close a dialog", () => {
    // open a dialog that a press outside closes
    const dialog = document.createElement("dialog");
    dialog.setAttribute("closedby", "any");
    document.body.append(dialog);
    onTestFinished(() => dialog.remove());
    const dismissal = new Dismissal();
    dismissal.start(dialog);

    // release the first press, press again, then start and stop once more
    const seen = [dialog.getAttribute("closedby")];
    document.dispatchEvent(new PointerEvent("pointerup"));
    seen.push(dialog.getAttribute("closedby"));
    document.dispatchEvent(new PointerEvent("pointerdown"));
    seen.push(dialog.getAttribute("closedby"));
    dismissal.start(dialog);
    dismissal.stop();
    seen.push(dialog.getAttribute("closedby"));

    expect(seen).toEqual(["closerequest", "closerequest", "any", "any"]);
});

test("close dialog by press without closedBy", () => {
    // open a dialog in a browser that lacks closedBy
    const dialog = document.createElement("dialog");
    dialog.setAttribute("closedby", "any");
    document.body.append(dialog);
    onTestFinished(() => dialog.remove());
    dialog.getBoundingClientRect = () => new DOMRect(100, 100, 200, 200);
    const layer = TopLayer.of(dialog);
    layer.showModal(dialog);
    onTestFinished(() => layer.close(dialog));
    const closes: string[] = [];
    let step = "";
    dialog.requestClose = () => void closes.push(step);

    // press between a point in the dialog and one on its backdrop
    const dismissal = new Dismissal();
    onTestFinished(() => dismissal.stop());
    const send = (type: string, at: number) =>
        dialog.dispatchEvent(new PointerEvent(type, { bubbles: true, clientX: at, clientY: at }));
    const press = (name: string, from: number, to: number) => {
        step = name;
        send("pointerdown", from);
        send("pointerup", to);
    };
    dismissal.start(dialog);
    step = "release of the press that opened it";
    send("pointerup", 20);
    press("inside", 150, 150);
    press("from inside out", 150, 20);
    press("from outside in", 20, 150);
    press("outside", 20, 20);

    // scroll from the backdrop
    step = "scroll";
    send("pointerdown", 20);
    send("pointercancel", 20);
    send("pointerup", 20);

    // press outside under another modal, then once stopped
    const upper = document.createElement("dialog");
    dialog.append(upper);
    layer.showModal(upper);
    press("below another modal", 20, 20);
    layer.close(upper);
    press("on top again", 20, 20);
    dismissal.stop();
    press("stopped", 20, 20);

    // press outside a dialog that only a request closes
    dialog.setAttribute("closedby", "closerequest");
    dismissal.start(dialog);
    press("alert", 20, 20);

    expect(closes).toEqual(["outside", "on top again"]);
});

test("show an overlay once its content is ready", () => {
    // open two overlays whose content waits, on a clock that fires on demand
    const timers: (() => void)[] = [];
    const clock = {
        setTimeout: (handler: () => void) => timers.push(handler),
        clearTimeout: () => undefined,
    };
    const [isReady, setReady] = createSignal(false);
    const [isReadyShown, isLateShown, dispose] = createRoot((disposeRoot) => {
        const ready = new OpenState({ open: true }, "ready");
        const late = new OpenState({ open: true }, "late");
        ready.wait(isReady);
        late.wait(() => false);

        return [ready.visibility(clock), late.visibility(clock), disposeRoot] as const;
    });
    onTestFinished(dispose);
    flush();
    const before = [isReadyShown(), isLateShown()];

    // ready the first, then let the delay pass for the second
    setReady(true);
    flush();
    const afterReady = [isReadyShown(), isLateShown()];
    for (const fire of timers) {
        fire();
    }
    flush();
    const seen = [before, afterReady, [isReadyShown(), isLateShown()]];

    // expect each hidden until ready or late, the ready one first
    expect(seen).toEqual([
        [false, false],
        [true, false],
        [true, true],
    ]);
});

test("hide hints as manual popovers", () => {
    // follow a hint in a browser that reads it as manual
    const hint = document.createElement("div");
    hint.setAttribute("popover", "hint");
    Object.defineProperty(hint, "popover", { value: "manual" });
    document.body.append(hint);
    onTestFinished(() => hint.remove());
    const hides: string[] = [];
    let step = "";
    hint.hidePopover = () => void hides.push(step);
    const dismissal = new Dismissal();
    onTestFinished(() => dismissal.stop());
    dismissal.start(hint);

    // press inside and outside
    const press = (name: string, element: Element) => {
        step = name;
        element.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true }));
    };
    press("inside", hint);
    press("outside", document.body);

    // press keys, one of them used already
    const key = (name: string, isUsed: boolean): boolean => {
        step = name;
        const event = new KeyboardEvent("keydown", { key: name, bubbles: true, cancelable: true });
        if (isUsed) {
            event.preventDefault();
        }
        document.body.dispatchEvent(event);

        return event.defaultPrevented;
    };
    const used = [key("ArrowDown", false), key("Escape", false)];
    key("Escape", true);

    // press once stopped
    dismissal.stop();
    press("stopped", document.body);

    // expect Escape to stay with the hint
    expect({ hides, used }).toEqual({ hides: ["outside", "Escape"], used: [false, true] });
});
