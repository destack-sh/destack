import { argument, Catalog, Locale, Localization, plural, t } from "@destack/locale";
import { defineObject, field, type MethodMessage, trashable } from "@destack/object";
import { none } from "@destack/access";
import { present, TimeZone } from "@destack/schema";
import { expect, onTestFinished, test, vi } from "@destack/test";
import {
    type ActionReport,
    ActionRegistry,
    type ActionRun,
    createSignal,
    flush,
    LocaleContext,
    OutdatedContext,
    PageUndo,
} from "@destack/view";
import { OUTDATED_TOAST, Toaster, ToastManager, useToast } from "./index.ts";
import { TopLayer } from "../layer/layer.ts";
import { render, stubPopovers, testWorld, wait } from "@destack/view/test";

/** The milliseconds past a toast's end, its 5000 and some. */
const PAST_DURATION = 5100;

/** The milliseconds past a dismissed toast's slide out, its 200 and some. */
const PAST_LEAVING = 250;

/** The milliseconds past the end of a toast with an action, its 8000 and some. */
const PAST_ACTION = 8100;

/** A note that goes to the trash. */
const note = defineObject(
    {
        name: "note",
        plural: "notes",
        title: t`${plural(argument("count"), { one: "note", other: "notes" })}`,
        fields: { title: field.string().labeled(t.context("label")`title`) },
        access: { permissions: { read: none(), write: none() } },
        traits: [trashable({ within: { days: 30 }, by: "write" })],
    },
    (method) => ({ create: method.create({ permission: "write" }) }),
);

/** Refuse a call the test never makes. */
function refuse(): never {
    throw new TypeError("the test makes no such call");
}

/** Render a toaster, answering its element and its toasts. */
function drawToaster(isOutdated = false): {
    readonly container: HTMLElement;
    readonly toast: ToastManager;
} {
    // read the toasts from inside the toaster
    stubPopovers();
    let toast: ToastManager | undefined;
    const Page = () => {
        toast = useToast();

        return null;
    };
    const { container } = render(() => (
        <OutdatedContext value={() => isOutdated}>
            <Toaster>
                <Page />
            </Toaster>
        </OutdatedContext>
    ));

    return { container, toast: present(toast, "the toaster's toasts") };
}

/** Make a pointer event at a position along the swipe's axis. */
function pointer(type: string, position: number): PointerEvent {
    return new PointerEvent(type, { bubbles: true, clientY: position, pointerId: 1 });
}

/** Press a key on an element. */
function press(target: Element, key: string): void {
    target.dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true }));
}

/** Read each shown toast as its kind and title, newest first. */
function shown(container: Element): string[] {
    return [
        ...container.querySelectorAll("[data-slot=toast]:not([data-leaving], [data-limited])"),
    ].map(
        (entry) =>
            `${entry.getAttribute("data-type")}: ${entry.querySelector("[data-slot=toast-title]")?.textContent}`,
    );
}

test("announce toasts newest first", () => {
    const { container, toast } = drawToaster();
    toast.show("Note saved");
    toast.error("Upload failed", { description: "The file is too large." });
    flush();
    const region = container.querySelector("section");
    expect([
        region?.getAttribute("aria-label"),
        region?.getAttribute("aria-live"),
        shown(container),
    ]).toEqual(["Notifications", "polite", ["error: Upload failed", "default: Note saved"]]);
    expect(container.querySelector("[data-slot=toast-description]")?.textContent).toBe(
        "The file is too large.",
    );
});

test("dismiss by time or button", async () => {
    const dismissed: string[] = [];
    const { container, toast } = drawToaster();
    toast.show("Archived", { onDismiss: () => dismissed.push("Archived") });
    toast.error("Copying failed");
    flush();
    await testWorld().simulation.sleep(PAST_DURATION);
    flush();
    const afterDuration = shown(container);
    container.querySelector<HTMLElement>("[data-slot=toast-close]")?.click();
    flush();
    expect([afterDuration, shown(container), dismissed]).toEqual([
        ["error: Copying failed"],
        [],
        ["Archived"],
    ]);
});

test("keep focused toasts", async () => {
    const { container, toast } = drawToaster();
    toast.show("Archived", { action: { label: "Undo", onClick: () => {} } });
    flush();
    const stack = container.querySelector("[data-slot=toaster-stack]");
    const action = container.querySelector<HTMLElement>("[data-slot=toast-action]");
    stack?.dispatchEvent(new PointerEvent("pointerenter"));
    action?.focus();
    stack?.dispatchEvent(new PointerEvent("pointerleave"));
    await testWorld().simulation.sleep(PAST_ACTION);
    flush();
    const shownFirst = shown(container);
    action?.blur();
    await testWorld().simulation.sleep(PAST_ACTION);
    flush();
    expect([shownFirst, shown(container)]).toEqual([["default: Archived"], []]);
});

test("run a framed toast's button in its app", async () => {
    // draw the toasts of an app in the window's toaster, as its frame does
    const { container, toast } = drawToaster();
    const closing = new AbortController();
    const app = new ToastManager(
        {
            toast: async (framed) => await toast.receive(framed, closing.signal),
            dismiss: (id) => toast.dismiss(id),
        },
        testWorld().tab,
    );
    const run: string[] = [];
    const undo = { label: "Undo", onClick: () => void run.push("undo") };

    // press the first one's button, then close the app over a second and an error
    app.show("Archived", { id: "note", icon: "archive", action: undo });
    flush();
    const archived = shown(container);
    const icon = container.querySelector("[data-slot=toast-mark] use")?.getAttribute("href");
    container.querySelector<HTMLElement>("[data-slot=toast-action]")?.click();
    await vi.waitFor(() => expect(app.leaving().has("note")).toBe(true));
    app.show("Deleted", { id: "other", action: undo });
    app.error("Upload failed");
    flush();
    const open = shown(container);
    closing.abort();
    flush();

    // expect one undo, and the error without a button left
    expect({ archived, icon, run, open, closed: shown(container) }).toEqual({
        archived: ["default: Archived"],
        icon: "#icon-archive",
        run: ["undo"],
        open: ["error: Upload failed", "default: Deleted"],
        closed: ["error: Upload failed"],
    });
});

test("run actions and replace by id", () => {
    const undone: string[] = [];
    const { container, toast } = drawToaster();
    const id = toast.show("Moved to Trips", {
        action: { label: "Undo", onClick: () => void undone.push("undo") },
    });
    toast.info("Moved to Work", { id });
    flush();
    const replaced = shown(container);
    toast.show("Deleted", { action: { label: "Undo", onClick: () => void undone.push("delete") } });
    flush();
    container.querySelector<HTMLElement>("[data-slot=toast-action]")?.click();
    flush();
    expect([replaced, undone, shown(container)]).toEqual([
        ["info: Moved to Work"],
        ["delete"],
        ["info: Moved to Work"],
    ]);
});

test("render a toast in the language of the page", () => {
    // draw a toaster whose page changes from English to German
    stubPopovers();
    const title = t.context("title")`Language changed`;
    const label = t.context("action")`Undo`;
    const german = Catalog.parse({
        package: title.package,
        locale: "de",
        messages: { [title.id]: "Sprache geändert", [label.id]: "Rückgängig" },
    });
    const [tag, setTag] = createSignal("en");
    const localization = () =>
        Localization.of(Locale.parse(tag()), [german], { timeZone: TimeZone.utc });
    let toast: ToastManager | undefined;
    const Page = () => {
        toast = useToast();

        return null;
    };
    const { container } = render(() => (
        <LocaleContext value={localization}>
            <Toaster>
                <Page />
            </Toaster>
        </LocaleContext>
    ));

    // show a message and a person's own text
    present(toast, "the toaster's toasts").success(title, {
        description: "Ada",
        action: { label, onClick: () => {} },
    });
    flush();
    const read = () =>
        ["title", "description", "action"].map(
            (name) => container.querySelector(`[data-slot=toast-${name}]`)?.textContent,
        );
    const before = read();
    setTag("de");
    flush();
    expect([before, read()]).toEqual([
        ["Language changed", "Ada", "Undo"],
        ["Sprache geändert", "Ada", "Rückgängig"],
    ]);
});

test("follow a promise", async () => {
    const { container, toast } = drawToaster();
    const saving = toast.promise(Promise.resolve(3), {
        loading: "Saving",
        success: (count) => `Saved ${count} notes`,
        error: "Saving failed",
    });
    flush();
    const pending = shown(container);
    await saving;
    await wait(0);
    flush();
    expect([pending, shown(container)]).toEqual([["loading: Saving"], ["success: Saved 3 notes"]]);
});

test("limit visible toasts", () => {
    const { container, toast } = drawToaster();
    for (const title of ["one", "two", "three", "four"]) {
        toast.show(title);
    }
    flush();
    expect(shown(container)).toEqual(["default: four", "default: three", "default: two"]);
});

test("show the region only with toasts", async () => {
    const { container, toast } = drawToaster();
    const region = container.querySelector("section");
    const stack = container.querySelector("[data-slot=toaster-stack]");
    const empty = [region?.getAttribute("aria-live"), stack?.hasAttribute("data-popover-open")];
    const id = toast.show("Note saved");
    flush();
    const isShown = [
        stack?.getAttribute("popover"),
        stack?.hasAttribute("data-popover-open"),
        stack?.parentElement === region,
    ];
    toast.dismiss(id);
    flush();
    const leaving = stack?.hasAttribute("data-popover-open");

    // the stack stays while the toast slides out, and leaves the top layer once it unmounted
    await testWorld().simulation.sleep(PAST_LEAVING);
    flush();
    expect([
        empty,
        isShown,
        leaving,
        region?.isConnected,
        stack?.hasAttribute("data-popover-open"),
    ]).toEqual([["polite", false], ["manual", true, true], true, true, false]);
});

test("leave a modal closed after the page", () => {
    // show a toast inside an open modal
    const { container, toast } = drawToaster();
    const dialog = document.createElement("dialog");
    document.body.append(dialog);
    onTestFinished(() => dialog.remove());
    const layer = TopLayer.of(dialog);
    layer.showModal(dialog);
    toast.show("Note saved");
    flush();

    // remove the page, then close the modal
    container.remove();
    dialog.remove();
    layer.close(dialog);

    expect(
        container.querySelector("[data-slot=toaster-stack]")?.hasAttribute("data-popover-open"),
    ).toBe(false);
});

test("move focus by F6", () => {
    // start from a focused button on the page
    const { container, toast } = drawToaster();
    const button = document.createElement("button");
    document.body.append(button);
    onTestFinished(() => button.remove());
    const region = container.querySelector<HTMLElement>("section");
    const stack = container.querySelector("[data-slot=toaster-stack]");
    const focused = () =>
        document.activeElement === button
            ? "page"
            : document.activeElement === region
              ? "toasts"
              : document.activeElement?.getAttribute("data-slot");
    button.focus();

    // leave F6 to the page without toasts, then go to them and back
    const steps: (readonly [string | null | undefined, boolean | undefined])[] = [];
    const record = () => {
        flush();
        steps.push([focused(), stack?.hasAttribute("data-expanded")]);
    };
    press(document.body, "F6");
    record();
    toast.error("Upload failed");
    toast.error("Saving failed");
    flush();
    press(document.body, "F6");
    record();
    press(present(region, "the region"), "F6");
    record();

    // dismiss both from their close buttons with Escape, going back to the page after the last
    press(document.body, "F6");
    for (let count = 0; count < 2; count += 1) {
        const close = container.querySelector<HTMLElement>(
            "[data-slot=toast]:not([data-leaving], [data-limited]) [data-slot=toast-close]",
        );
        close?.focus();
        press(present(close, "a close button"), "Escape");
        record();
    }

    expect([steps, shown(container)]).toEqual([
        [
            ["page", false],
            ["toasts", true],
            ["page", false],
            ["toasts", true],
            ["page", false],
        ],
        [],
    ]);
});

test("time toasts by kind", async () => {
    const { container, toast } = drawToaster();
    toast.error("Upload failed");
    toast.loading("Uploading");
    toast.show("Archived", { action: { label: "Undo", onClick: () => {} } });
    flush();
    await testWorld().simulation.sleep(PAST_DURATION);
    flush();
    const early = shown(container);
    await testWorld().simulation.sleep(PAST_ACTION);
    flush();
    expect([early, shown(container)]).toEqual([
        ["default: Archived", "loading: Uploading", "error: Upload failed"],
        ["loading: Uploading", "error: Upload failed"],
    ]);
});

test("dismiss by swipe", () => {
    const { container, toast } = drawToaster();
    toast.show("Note saved", { id: "saved" });
    flush();
    const swipeDown = (distance: number): void => {
        const entry = container.querySelector("[data-slot=toast-title]");
        entry?.dispatchEvent(pointer("pointerdown", 0));
        entry?.dispatchEvent(pointer("pointermove", distance));
        flush();
        entry?.dispatchEvent(pointer("pointerup", distance));
        flush();
    };
    swipeDown(4);
    const remaining = shown(container);
    swipeDown(300);
    expect([remaining, shown(container)]).toEqual([["default: Note saved"], []]);
});

test("open the stack by tap", () => {
    // tap a toast, then the page beside the stack
    const { container, toast } = drawToaster();
    toast.show("Note saved");
    toast.show("Note archived");
    flush();
    const tap = (target: Element | null): boolean => {
        target?.dispatchEvent(new PointerEvent("click", { bubbles: true, pointerType: "touch" }));
        flush();

        return container.querySelector("[data-slot=toaster-stack][data-expanded]") !== null;
    };
    const onToast = tap(container.querySelector("[data-slot=toast-title]"));
    const onPage = tap(document.body);
    expect([onToast, onPage]).toEqual([true, false]);
});

test("fade pushed-out toasts", () => {
    const { container, toast } = drawToaster();
    const ids = Array.from({ length: 9 }, (_, index) => toast.show(`Note ${String(index)}`));
    flush();
    const read = (state: string): string[] =>
        [...container.querySelectorAll(`[data-slot=toast]${state}`)].map(
            (entry) => entry.querySelector("[data-slot=toast-title]")?.textContent ?? "no title",
        );
    const limited = read("[data-limited][inert]");
    const inView = shown(container);
    toast.dismiss(ids.at(-1));
    flush();

    expect({ inView, limited, after: shown(container), left: read("[data-limited]") }).toEqual({
        inView: ["default: Note 8", "default: Note 7", "default: Note 6"],
        limited: ["Note 5", "Note 4", "Note 3"],
        after: ["default: Note 7", "default: Note 6", "default: Note 5"],
        left: ["Note 4", "Note 3", "Note 2"],
    });
});

test("keep the reason of a refused deletion after another change", () => {
    // follow a page's undo over one stack
    let queue: ((mutation: string) => void) | undefined;
    const pageUndo = new PageUndo([
        {
            undo: refuse,
            redo: refuse,
            close: async () => {},
            latest: () => new Promise(() => {}),
            watch: async function* () {},
            listen: (listener) => {
                queue = listener;

                return () => {};
            },
        },
    ]);
    const closing = new AbortController();
    onTestFinished(() => closing.abort());
    pageUndo.listen(closing.signal);

    // draw a toaster on the page's actions
    stubPopovers();
    const actions = new ActionRegistry();
    vi.spyOn(actions, "undo").mockReturnValue(pageUndo);
    let report: ActionReport | undefined;
    vi.spyOn(actions, "report").mockImplementation((given) => {
        report = given;

        return () => {};
    });
    const { container } = render(() => <Toaster />, { actions });
    const change = (run: ActionRun, mutation: string) => {
        pageUndo.act(run);
        queue?.(mutation);
        flush();
    };

    // offer to undo a deletion, which its home then refuses
    const deletion = { action: note.action("delete"), place: null };
    const told = {
        key: "note.delete",
        message: (which: MethodMessage) =>
            which === "failure" ? t`Could not delete the note` : t`Note deleted`,
    };
    change(deletion, "mutation-1");
    report?.({ ...told, kind: "succeeded", run: deletion, next: null });
    flush();
    const seen = [shown(container)];
    report?.({ ...told, kind: "failed", description: t`Closed.`, arguments: {} });
    flush();
    seen.push(shown(container));

    // change something else, which ends an offer but no reason
    change({ action: note.action("restore"), place: null }, "mutation-2");
    seen.push(shown(container));
    expect(seen).toEqual([
        ["default: Note deleted"],
        ["error: Could not delete the note"],
        ["error: Could not delete the note"],
    ]);
});

test("offer a reload once the page is outdated", () => {
    // render on a page whose origin serves another build
    const { container } = drawToaster(true);
    flush();

    // expect one reload toast
    const button = container.querySelector("[data-slot=toast] button:not([aria-label])");
    expect({ shown: shown(container), button: button?.textContent }).toEqual({
        shown: ["default: New version"],
        button: "Reload",
    });
});

test("leave the reload to a part of the page that offers it", () => {
    // render two outdated parts
    const { container, toast } = drawToaster(true);
    flush();
    const releases = [toast.mute(OUTDATED_TOAST), toast.mute(OUTDATED_TOAST)];
    flush();
    const seen = [[...toast.leaving()]];

    // expect the toast after both unmount
    for (const release of releases) {
        release();
        flush();
        seen.push([...toast.leaving()]);
    }
    expect([seen, shown(container)]).toEqual([
        [["outdated"], ["outdated"], []],
        ["default: New version"],
    ]);
});
