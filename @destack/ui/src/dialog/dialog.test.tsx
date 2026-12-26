import { expect, onTestFinished, test } from "@destack/test";
import { createSignal, flush, For, Show } from "@destack/view";
import { OpenChange } from "../layer/index.ts";
import {
    Dialog,
    DialogClose,
    DialogContent,
    DialogState,
    DialogDescription,
    DialogTitle,
    DialogTrigger,
} from "./index.ts";
import { markup, render, testBrowser } from "@destack/view/test";

/** Find the element of a container's first match, refusing none. */
function find(container: Element, selector: string): HTMLElement {
    const element = container.querySelector<HTMLElement>(selector);
    if (element === null) {
        throw new TypeError(`element matching '${selector}' not found`);
    }

    return element;
}

/** Find the dialog element of a container. */
function dialogOf(container: Element): HTMLDialogElement {
    const dialog = container.querySelector("dialog");
    if (dialog === null) {
        throw new TypeError("dialog element not found");
    }

    return dialog;
}

/** Ask an element to cancel as the platform does, reporting whether nothing prevented it. */
function cancel(target: EventTarget, isCancelable = true): boolean {
    return target.dispatchEvent(new Event("cancel", { bubbles: true, cancelable: isCancelable }));
}

/** The close button every dialog shows by default, its icon body left out. */
const CLOSE_BUTTON =
    '<button data-variant="ghost" data-size="default" type="button" data-slot="dialog-close" aria-label="Close">' +
    '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" width="1em" height="1em" aria-hidden="true" data-slot="icon"></svg></button>';

test("open a modal from its trigger", () => {
    const { container } = render(() => (
        <Dialog>
            <DialogTrigger>Rename</DialogTrigger>
            <DialogContent>
                <DialogTitle>Rename note</DialogTitle>
                <DialogDescription>Pick a new title.</DialogDescription>
            </DialogContent>
        </Dialog>
    ));
    find(container, "[data-slot=dialog-trigger]").click();
    flush();

    // the trigger reports the open dialog it controls, and the dialog is open
    expect(markup(container)).toBe(
        '<button data-slot="dialog-trigger" type="button" aria-haspopup="dialog" aria-expanded="true" aria-controls="id-1">Rename</button>' +
            '<dialog data-slot="dialog-content" id="id-1" closedby="closerequest" data-open="" aria-labelledby="id-2" aria-describedby="id-3" data-instant="" open="">' +
            '<h2 data-slot="dialog-title" id="id-2">Rename note</h2>' +
            '<p data-slot="dialog-description" id="id-3">Pick a new title.</p>' +
            `${CLOSE_BUTTON}</dialog>`,
    );
});

test("keep the content of a closed dialog that stays mounted", () => {
    const { container } = render(() => (
        <>
            <Dialog>
                <DialogContent>Rename</DialogContent>
            </Dialog>
            <Dialog>
                <DialogContent keepMounted showCloseButton={false}>
                    Find
                </DialogContent>
            </Dialog>
        </>
    ));

    // expect both closed, the second with its content
    const dialogs = [...container.querySelectorAll("dialog")];
    expect(dialogs.map(({ open, textContent }) => [open, textContent])).toEqual([
        [false, ""],
        [false, "Find"],
    ]);
});

test("close and report changes", () => {
    const changes: boolean[] = [];
    const { container } = render(() => (
        <Dialog defaultOpen onOpenChange={(open) => changes.push(open)}>
            <DialogContent showCloseButton={false}>
                <DialogTitle>Rename note</DialogTitle>
                <DialogClose>Done</DialogClose>
            </DialogContent>
        </Dialog>
    ));
    const dialog = dialogOf(container);
    const wasOpen = dialog.open;
    find(container, "[data-slot=dialog-close]").click();
    flush();

    // start the dialog open and close it once, without a description to point at
    expect([wasOpen, dialog.open, changes]).toEqual([true, false, [false]]);
    expect(dialog.hasAttribute("aria-describedby")).toBe(false);
});

test("follow platform closes", () => {
    const changes: boolean[] = [];
    const { container } = render(() => (
        <Dialog defaultOpen onOpenChange={(open) => changes.push(open)}>
            <DialogTrigger>Rename</DialogTrigger>
            <DialogContent>
                <DialogTitle>Rename note</DialogTitle>
            </DialogContent>
        </Dialog>
    ));
    dialogOf(container).close();
    flush();

    // the close event closes the state the trigger reports
    expect(changes).toEqual([false]);
    expect(find(container, "[data-slot=dialog-trigger]").getAttribute("aria-expanded")).toBe(
        "false",
    );
});

test("control a dialog's open state", () => {
    const [open, setOpen] = createSignal(false);
    const { container } = render(() => (
        <Dialog open={open()}>
            <DialogContent>
                <DialogTitle>Rename note</DialogTitle>
            </DialogContent>
        </Dialog>
    ));
    const dialog = dialogOf(container);
    const states = [dialog.open];
    setOpen(true);
    flush();
    states.push(dialog.open);
    setOpen(false);
    flush();
    states.push(dialog.open);
    expect(states).toEqual([false, true, false]);
});

test("close the latest dialog on the way back", () => {
    // open a dialog over one made after it
    const environment = testBrowser();
    const { container } = render(
        () => (
            <For each={["first", "second"]}>
                {(name) => (
                    <Dialog>
                        <DialogTrigger>{name}</DialogTrigger>
                        <DialogContent>
                            <DialogTitle>{name}</DialogTitle>
                        </DialogContent>
                    </Dialog>
                )}
            </For>
        ),
        { environment },
    );
    const triggers = container.querySelectorAll<HTMLElement>("[data-slot=dialog-trigger]");
    for (const trigger of [...triggers].toReversed()) {
        trigger.click();
        flush();
    }

    // go back until nothing is left to close
    const read = () => [
        environment.navigation.hasBackHandler,
        ...[...container.querySelectorAll("dialog")].map((dialog) => dialog.open),
    ];
    const steps = [read()];
    while (environment.navigation.hasBackHandler) {
        environment.navigation.goBack();
        flush();
        steps.push(read());
    }

    expect(steps).toEqual([
        [true, true, true],
        [true, false, true],
        [false, false, false],
    ]);
});

test("open from a custom trigger", () => {
    const { container } = render(() => (
        <Dialog>
            <DialogTrigger render={(part) => <span tabindex={0} {...part} />}>Rename</DialogTrigger>
            <DialogContent>
                <DialogTitle>Rename note</DialogTitle>
            </DialogContent>
        </Dialog>
    ));
    find(container, "[data-slot=dialog-trigger]").click();
    flush();
    expect([
        find(container, "[data-slot=dialog-trigger]").tagName,
        find(container, "[data-slot=dialog-trigger]").textContent,
        find(container, "[data-slot=dialog-trigger]").getAttribute("aria-expanded"),
        dialogOf(container).open,
    ]).toEqual(["SPAN", "Rename", "true", true]);
});

test("open modal and non-modal dialogs", () => {
    // record how each dialog element opens, as the test DOM has no top layer
    const opened: string[] = [];
    const prototype = HTMLDialogElement.prototype;
    const original = Object.getOwnPropertyDescriptors(prototype);
    const record = (how: string) =>
        function (this: HTMLDialogElement) {
            opened.push(`${this.textContent ?? ""} ${how}`);
            this.toggleAttribute("open", true);
        };
    Object.assign(prototype, {
        show: record("beside the page"),
        showModal: record("over the page"),
    });
    onTestFinished(() => {
        Object.defineProperties(prototype, { show: original.show, showModal: original.showModal });
    });

    render(() => (
        <>
            <Dialog defaultOpen modal={false}>
                <DialogContent showCloseButton={false}>
                    <DialogTitle>Find</DialogTitle>
                </DialogContent>
            </Dialog>
            <Dialog defaultOpen>
                <DialogContent showCloseButton={false}>
                    <DialogTitle>Rename note</DialogTitle>
                </DialogContent>
            </Dialog>
        </>
    ));
    flush();
    expect(opened).toEqual(["Find beside the page", "Rename note over the page"]);
});

test("cancel a close", () => {
    // cancel every close, asked for by Escape, a press outside, a button and the platform itself
    const asked: unknown[] = [];
    const { container } = render(() => (
        <Dialog
            defaultOpen
            onOpenChange={(open, change) => {
                asked.push([open, change.reason, change.event?.type]);
                change.cancel();
            }}
        >
            <DialogContent showCloseButton={false}>
                <DialogTitle>Draft</DialogTitle>
                <DialogClose>Done</DialogClose>
                <input type="file" />
            </DialogContent>
        </Dialog>
    ));
    const dialog = dialogOf(container);
    document.body.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
    const isEscapeTaken = cancel(dialog);
    document.body.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true }));
    cancel(dialog);
    find(container, "[data-slot=dialog-close]").click();
    document.body.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
    const isForcedTaken = cancel(dialog, false);
    dialog.close();
    flush();

    // leave a file picker's own cancel alone, and show the dialog again after the platform closed it
    const isPickerTaken = cancel(find(container, "input"));
    expect({ asked, isEscapeTaken, isForcedTaken, isPickerTaken, isOpen: dialog.open }).toEqual({
        asked: [
            [false, "escape-key", "keydown"],
            [false, "outside-press", "pointerdown"],
            [false, "close-press", "click"],
            [false, "escape-key", "keydown"],
        ],
        isEscapeTaken: false,
        isForcedTaken: true,
        isPickerTaken: true,
        isOpen: true,
    });
});

test("show while controlled open", () => {
    const [isOpen, setOpen] = createSignal(true);
    const { container } = render(() => (
        <Dialog open={isOpen()} onOpenChange={() => {}}>
            <DialogContent>
                <DialogTitle>Draft</DialogTitle>
            </DialogContent>
        </Dialog>
    ));
    const dialog = dialogOf(container);
    dialog.close();
    flush();
    const isLeft = dialog.open;
    setOpen(false);
    flush();

    expect([isLeft, dialog.open]).toEqual([true, false]);
});

test("leave the state of a dialog that unmounts open", () => {
    // unmount a dialog whose owner keeps it open
    const [isShown, setShown] = createSignal(true);
    const changes: boolean[] = [];
    const { container } = render(() => (
        <Show when={isShown()}>
            <Dialog open onOpenChange={(isOpen) => changes.push(isOpen)}>
                <DialogContent>
                    <DialogTitle>Draft</DialogTitle>
                </DialogContent>
            </Dialog>
        </Show>
    ));
    const dialog = dialogOf(container);
    setShown(false);
    flush();

    // tell it that it closed, as the platform does later
    dialog.dispatchEvent(new Event("close"));
    flush();

    expect({ isOpen: dialog.open, changes }).toEqual({ isOpen: false, changes: [] });
});

test("open from detached triggers", () => {
    // open from the second picture, then show the third while it is open
    const { container } = render(() => {
        const viewer = new DialogState<string>();

        return (
            <>
                <DialogTrigger state={viewer} payload="Lake">
                    Lake
                </DialogTrigger>
                <DialogTrigger state={viewer} payload="Tram">
                    Tram
                </DialogTrigger>
                <button
                    type="button"
                    id="next"
                    onClick={(event) => {
                        const trigger = { element: event.currentTarget, payload: "Pass" };
                        viewer.open(new OpenChange("none", event, trigger));
                    }}
                >
                    Next
                </button>
                <Dialog state={viewer}>
                    {(name) => (
                        <DialogContent showCloseButton={false}>
                            <DialogTitle>{name()}</DialogTitle>
                        </DialogContent>
                    )}
                </Dialog>
            </>
        );
    });
    flush();
    const dialog = dialogOf(container);
    const steps = ["[data-slot=dialog-trigger]:nth-of-type(2)", "#next"].map((selector) => {
        find(container, selector).click();
        flush();

        return [dialog.open, dialog.textContent];
    });

    expect(steps).toEqual([
        [true, "Tram"],
        [true, "Pass"],
    ]);
});
