import { TopLayer } from "../layer/index.ts";
import type { OpenChange } from "../layer/index.ts";
import { type Anchor, Position } from "../position/index.ts";
import { expect, onTestFinished, test, vi } from "@destack/test";
import {
    Popover,
    PopoverAnchor,
    PopoverClose,
    PopoverContent,
    PopoverState,
    PopoverDescription,
    PopoverTitle,
    PopoverTrigger,
} from "./index.ts";
import { present } from "@destack/schema";
import { createSignal, flush, type JSX, Show, usePageWindow } from "@destack/view";
import { markup, render, stubPopovers } from "@destack/view/test";

test("toggle via popover target", () => {
    const { container } = render(() => (
        <Popover>
            <PopoverTrigger>Share</PopoverTrigger>
            <PopoverContent align="start">Anyone with the link can view.</PopoverContent>
        </Popover>
    ));
    expect(markup(container)).toBe(
        '<button data-slot="popover-trigger" type="button" id="id-1-trigger" popovertarget="id-1" aria-haspopup="dialog" aria-controls="id-1">Share</button>' +
            '<div data-slot="popover-content" id="id-1" popover="auto" role="dialog" tabindex="-1" aria-labelledby="id-1-trigger" data-closed="" data-side="bottom" data-align="start"></div>',
    );
});

test("focus into a shown popover", () => {
    stubPopovers();

    // show a popover with controls, one without, and one whose second control took the focus
    const { container } = render(() => (
        <>
            <Popover defaultOpen>
                <PopoverContent id="controls">
                    <button type="button">First</button>
                </PopoverContent>
            </Popover>
            <Popover defaultOpen>
                <PopoverContent id="text">Nothing to press</PopoverContent>
            </Popover>
            <Popover defaultOpen>
                <PopoverContent id="taken">
                    <button type="button">First</button>
                    <button type="button">Second</button>
                </PopoverContent>
            </Popover>
        </>
    ));
    flush();
    const focused = ["controls", "text", "taken"].map((id) => {
        const content = container.ownerDocument.getElementById(id);
        if (id === "taken") {
            content?.querySelector<HTMLElement>("button:last-child")?.focus();
        }
        content?.dispatchEvent(
            Object.assign(new Event("toggle"), { newState: "open", oldState: "closed" }),
        );
        flush();

        return document.activeElement?.textContent;
    });

    expect(focused).toEqual(["First", "Nothing to press", "Second"]);
});

test("return focus on close", () => {
    const { container } = render(() => (
        <>
            <Popover>
                <PopoverTrigger>Share</PopoverTrigger>
                <PopoverContent id="share">
                    <button type="button">Inside</button>
                </PopoverContent>
            </Popover>
            <button type="button">Elsewhere</button>
        </>
    ));
    flush();
    const content = container.ownerDocument.getElementById("share");
    const toggle = (newState: string) => {
        content?.dispatchEvent(Object.assign(new Event("toggle"), { newState }));
        flush();

        return document.activeElement?.textContent;
    };
    toggle("open");
    const back = toggle("closed");
    toggle("open");
    [...container.querySelectorAll("button")].at(-1)?.focus();

    expect([back, toggle("closed")]).toEqual(["Share", "Elsewhere"]);
});

test("anchor a popover until it is gone", async () => {
    // render a closed popover, then let the platform open, close, open it again, and unmount it
    const { container, unmount } = render(() => (
        <Popover>
            <PopoverTrigger>Share</PopoverTrigger>
            <PopoverContent align="start">Anyone with the link can view.</PopoverContent>
        </Popover>
    ));
    const content = container.querySelector("[data-slot=popover-content]");
    const toggle = (type: string, newState: string) => {
        content?.dispatchEvent(Object.assign(new Event(type, { cancelable: true }), { newState }));
        flush();
    };
    const state = () => ({
        anchor: container
            .querySelector("[data-slot=popover-trigger]")
            ?.getAttribute("data-anchor-name"),
        anchored: content?.getAttribute("data-position-anchor"),
        sheets: document.adoptedStyleSheets.length,
    });
    const closed = state();
    toggle("beforetoggle", "open");
    const opening = state();
    toggle("toggle", "open");
    toggle("beforetoggle", "closed");
    toggle("toggle", "closed");
    const leaving = state();
    await Promise.resolve();
    await Promise.resolve();
    const hidden = state();
    toggle("beforetoggle", "open");
    toggle("toggle", "open");
    unmount();

    // add the rule as the platform opens it, before its first frame, and drop it once it is gone
    const name = `--${String(content?.id)}`;
    expect({
        closed,
        opening,
        leaving,
        hidden,
        unmounted: document.adoptedStyleSheets.length,
    }).toEqual({
        closed: { anchor: null, anchored: null, sheets: 0 },
        opening: { anchor: name, anchored: name, sheets: 1 },
        leaving: { anchor: name, anchored: name, sheets: 1 },
        hidden: { anchor: null, anchored: null, sheets: 0 },
        unmounted: 0,
    });
});

test("open a modal popover", () => {
    const changes: boolean[] = [];
    const { container } = render(() => (
        <Popover modal onOpenChange={(open) => changes.push(open)}>
            <PopoverTrigger>Share</PopoverTrigger>
            <PopoverContent align="start">
                <button type="button">Copy link</button>
            </PopoverContent>
        </Popover>
    ));
    const closed = markup(container);
    const trigger = container.querySelector<HTMLElement>("[data-slot=popover-trigger]");
    const content = container.querySelector("dialog");
    trigger?.click();
    flush();
    const stack = TopLayer.of(document.body);
    const opened = [content?.open, stack.top() === content, markup(container)];

    // close the dialog as Escape or a click outside does
    content?.close();
    flush();
    expect([
        closed,
        opened,
        content?.open,
        stack.top(),
        document.activeElement === trigger,
        changes,
    ]).toEqual([
        '<button data-slot="popover-trigger" type="button" id="id-1-trigger" aria-haspopup="dialog" aria-expanded="false" aria-controls="id-1">Share</button>' +
            '<dialog id="id-1" closedby="any" aria-labelledby="id-1-trigger" data-slot="popover-content" data-closed="" data-side="bottom" data-align="start"></dialog>',
        [
            true,
            true,
            '<button data-slot="popover-trigger" type="button" id="id-1-trigger" aria-haspopup="dialog" aria-expanded="true" aria-controls="id-1" data-popup-open="" data-anchor-name="--id-1">Share</button>' +
                '<dialog id="id-1" closedby="closerequest" aria-labelledby="id-1-trigger" data-slot="popover-content" data-side="bottom" data-align="start" data-open="" data-instant="" open="" data-position-anchor="--id-1"><button type="button">Copy link</button></dialog>',
        ],
        false,
        undefined,
        true,
        [true, false],
    ]);
});

test("place and close a modal popover", () => {
    const { container } = render(() => (
        <Popover modal>
            <PopoverAnchor>Row</PopoverAnchor>
            <PopoverTrigger>Edit</PopoverTrigger>
            <PopoverContent>
                <PopoverTitle>Rename</PopoverTitle>
                <PopoverDescription>Names show in every list.</PopoverDescription>
                <PopoverClose>Done</PopoverClose>
            </PopoverContent>
        </Popover>
    ));
    container.querySelector<HTMLElement>("[data-slot=popover-trigger]")?.click();
    flush();
    const content = container.querySelector("dialog");
    const anchored = [
        container.querySelector("[data-slot=popover-anchor]")?.getAttribute("data-anchor-name"),
        content?.getAttribute("aria-labelledby"),
        content?.getAttribute("aria-describedby"),
    ];
    container.querySelector<HTMLElement>("[data-slot=popover-close]")?.click();
    flush();

    const id = content?.id ?? "";
    expect([anchored, content?.open]).toEqual([
        [`--${id}`, `${id}-title`, `${id}-description`],
        false,
    ]);
});

/** Let elements show as popovers for a test, and collect the ids of those that do. */
function showPopovers(): string[] {
    const shown: string[] = [];
    Object.defineProperty(HTMLElement.prototype, "showPopover", {
        configurable: true,
        value(this: HTMLElement) {
            shown.push(this.id);
        },
    });
    Object.defineProperty(HTMLElement.prototype, "hidePopover", {
        configurable: true,
        value: () => undefined,
    });
    onTestFinished(() => {
        Reflect.deleteProperty(HTMLElement.prototype, "showPopover");
        Reflect.deleteProperty(HTMLElement.prototype, "hidePopover");
    });

    return shown;
}

test("cancel open or close", () => {
    // refuse the platform opening one popover and closing another, which the page shows itself
    const shown = showPopovers();
    const asked: unknown[] = [];
    const ask = (open: boolean, change: OpenChange) => {
        asked.push([open, change.reason]);
        change.cancel();
    };
    const { container } = render(() => (
        <>
            <Popover onOpenChange={ask}>
                <PopoverContent id="shut">Shut</PopoverContent>
            </Popover>
            <Popover defaultOpen onOpenChange={ask}>
                <PopoverContent id="open">
                    <button type="button">First</button>
                    <button type="button">Second</button>
                </PopoverContent>
            </Popover>
        </>
    ));
    flush();
    const toggle = (id: string, type: string, newState: string) => {
        const element = container.ownerDocument.getElementById(id);
        const event = Object.assign(new Event(type, { cancelable: true }), { newState });
        const isTaken = element?.dispatchEvent(event);
        flush();

        return isTaken;
    };
    const isOpenTaken = toggle("shut", "beforetoggle", "open");
    toggle("open", "toggle", "open");
    container.querySelector<HTMLElement>("#open button:last-child")?.focus();
    document.body.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
    toggle("open", "beforetoggle", "closed");
    document.body.focus();
    toggle("open", "toggle", "closed");
    container.querySelector<HTMLElement>("#open button:last-child")?.blur();
    toggle("open", "toggle", "open");

    expect({
        shown,
        asked,
        isOpenTaken,
        state: container.querySelector("#open")?.hasAttribute("data-open"),
        focused: document.activeElement?.textContent,
    }).toEqual({
        shown: ["open", "open"],
        asked: [
            [true, "trigger-press"],
            [false, "escape-key"],
        ],
        isOpenTaken: false,
        state: true,
        focused: "Second",
    });
});

test("close a replaced popover", () => {
    showPopovers();
    const asked: unknown[] = [];
    const { container } = render(() => (
        <Popover
            defaultOpen
            onOpenChange={(open, change) => {
                change.cancel();
                asked.push([open, change.reason, change.isCancelable, change.isCanceled]);
            }}
        >
            <PopoverContent>Draft</PopoverContent>
        </Popover>
    ));
    flush();
    const content = container.querySelector("[data-slot=popover-content]");
    for (const newState of ["open", "closed"]) {
        content?.dispatchEvent(Object.assign(new Event("toggle"), { newState }));
        flush();
    }

    expect({ asked, isOpen: content?.hasAttribute("data-open") }).toEqual({
        asked: [[false, "none", false, false]],
        isOpen: false,
    });
});

test("open from detached triggers", () => {
    // open from one person, move to another, and close from that one
    showPopovers();
    const changes: unknown[] = [];
    const { container } = render(() => {
        const card = new PopoverState<string>({
            onOpenChange: (open, { reason, trigger }) =>
                changes.push([open, reason, trigger?.payload]),
        });

        return (
            <>
                <PopoverTrigger state={card} payload="Ada">
                    Ada
                </PopoverTrigger>
                <PopoverTrigger state={card} payload="Ben">
                    Ben
                </PopoverTrigger>
                <Popover state={card}>
                    {(name) => <PopoverContent>{name()}</PopoverContent>}
                </Popover>
            </>
        );
    });
    flush();
    const triggers = [...container.querySelectorAll<HTMLElement>("[data-slot=popover-trigger]")];
    const content = present(container.querySelector("[data-slot=popover-content]"), "the popover");
    const steps = [0, 1, 1].map((at) => {
        triggers[at]?.click();
        flush();

        return [
            content.hasAttribute("data-open"),
            content.textContent,
            content.getAttribute("aria-labelledby") === triggers[at]?.id,
            triggers.map((trigger) => trigger.getAttribute("aria-expanded")),
        ];
    });

    expect({ steps, changes, ids: new Set(triggers.map(({ id }) => id)).size }).toEqual({
        steps: [
            [true, "Ada", true, ["true", "false"]],
            [true, "Ben", true, ["false", "true"]],
            [false, "Ben", true, ["false", "false"]],
        ],
        changes: [
            [true, "trigger-press", "Ada"],
            [true, "trigger-press", "Ben"],
            [false, "trigger-press", "Ben"],
        ],
        ids: 2,
    });
});

test("close when the trigger goes", () => {
    showPopovers();
    const [isThere, setThere] = createSignal(true);
    const { container } = render(() => {
        const card = new PopoverState<string>();

        return (
            <>
                <Show when={isThere()}>
                    <PopoverTrigger state={card}>Ada</PopoverTrigger>
                </Show>
                <PopoverTrigger state={card}>Ben</PopoverTrigger>
                <Popover state={card}>
                    <PopoverContent>Card</PopoverContent>
                </Popover>
            </>
        );
    });
    flush();
    container.querySelector<HTMLElement>("[data-slot=popover-trigger]")?.click();
    flush();
    const isOpen = () =>
        container.querySelector("[data-slot=popover-content]")?.hasAttribute("data-open");
    const was = isOpen();
    setThere(false);
    flush();

    expect([was, isOpen()]).toEqual([true, false]);
});

test("anchor to an element", () => {
    // anchor beside an element, then where a selection is, then at the trigger again
    showPopovers();
    const heading = document.createElement("h2");
    document.body.append(heading);
    onTestFinished(() => heading.remove());
    const [anchor, setAnchor] = createSignal<Anchor | undefined>(heading);
    const placed: string[] = [];
    vi.spyOn(Position, "attach").mockImplementation((_content, beside) => {
        placed.push(beside.dataset["slot"] ?? beside.tagName);

        return () => undefined;
    });
    onTestFinished(() => void vi.restoreAllMocks());
    const { container } = render(() => (
        <Popover defaultOpen>
            <PopoverTrigger>Open</PopoverTrigger>
            <PopoverContent anchor={anchor()}>Card</PopoverContent>
        </Popover>
    ));
    flush();
    setAnchor({ x: 10, y: 20, width: 30, height: 5 });
    flush();
    const box = container.querySelector<HTMLElement>("[data-slot=position-anchor]");
    const isHidden = box?.getAttribute("aria-hidden");
    const steps = [undefined, { x: 1, y: 2, width: 3, height: 4 }, heading, undefined].map(
        (next) => {
            setAnchor(() => next);
            flush();

            return placed.at(-1);
        },
    );

    expect({
        placed: placed.filter((each, i) => each !== placed[i - 1]).slice(0, 3),
        steps,
        isHidden,
        isGone: container.querySelector("[data-slot=position-anchor]") === null,
    }).toEqual({
        placed: ["popover-trigger", "H2", "position-anchor"],
        steps: ["popover-trigger", "position-anchor", "H2", "popover-trigger"],
        isHidden: "true",
        isGone: true,
    });
});

test("label by trigger id", () => {
    // render the trigger as a button that keeps the id a field gives it
    const { container } = render(() => (
        <Popover>
            <PopoverTrigger
                render={(attributes) => (
                    <button type="button" {...attributes} id="paint-field">
                        Paint
                    </button>
                )}
            />
            <PopoverContent>Solid</PopoverContent>
        </Popover>
    ));
    const content = present(
        container.querySelector("[data-slot=popover-content]"),
        "the popover's content",
    );

    expect(content.getAttribute("aria-labelledby")).toBe("paint-field");
});

/** Render an open popover in a phone's window whose shell tells its home indicator's room. */
function PhonePopover(): JSX.Element {
    usePageWindow().follow("compact", 34, false);

    return (
        <Popover defaultOpen>
            <PopoverContent>Links</PopoverContent>
        </Popover>
    );
}

test("leave the shell's room under a sheet", () => {
    stubPopovers();
    const { container } = render(() => <PhonePopover />);
    flush();
    const content = container.querySelector<HTMLElement>("[data-slot=popover-content]");

    expect(content?.getAttribute("style")).toBe(
        "--x-paddingBlockEnd: max(var(--destack-space-surface-inset), 34px);",
    );
});
