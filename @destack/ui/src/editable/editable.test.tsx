import { expect, test } from "@destack/test";
import { createSignal, flush } from "@destack/view";
import { markup, render } from "@destack/view/test";
import {
    Editable,
    EditableCancel,
    EditableInput,
    EditablePreview,
    EditableSubmit,
    EditableTrigger,
    type EditableProperties,
} from "./index.ts";

/** Render a text, and follow what it tells its owner. */
function text(properties: EditableProperties) {
    const told: string[] = [];
    const { container } = render(() => (
        <Editable
            defaultValue="Before"
            onValueCommitted={(value) => void told.push(`keep ${value}`)}
            onValueReverted={(value) => void told.push(`leave ${value}`)}
            {...properties}
        />
    ));
    const find = (slot: string): HTMLElement | null =>
        container.querySelector(`[data-slot=editable-${slot}]`);
    const send = (slot: string, event: Event): void => {
        find(slot)?.dispatchEvent(event);
        flush();
    };
    const press = (slot: string, key: string, held: KeyboardEventInit = {}): void =>
        send(slot, new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true, ...held }));
    const write = (words: string): void => {
        const input = container.querySelector<HTMLInputElement | HTMLTextAreaElement>(
            "[data-slot=editable-input]",
        );
        if (input !== null) {
            input.value = words;
            input.dispatchEvent(new Event("input", { bubbles: true }));
        }
        flush();
    };
    const read = (): string | undefined => find("preview")?.textContent;

    return { told, find, send, press, write, read };
}

test("render text as a button", () => {
    const { container } = render(() => (
        <>
            <Editable name="title" placeholder="Untitled" />
            <Editable readOnly defaultValue="Read" />
        </>
    ));

    expect(markup(container)).toBe(
        [
            '<div data-slot="editable">',
            '<span data-slot="editable-preview" role="button" tabindex="0" aria-description="Press Enter to edit">Untitled</span>',
            '<input type="hidden" name="title" value=""></div>',
            '<div data-slot="editable" data-readonly="">',
            '<span data-slot="editable-preview" data-disabled="">Read</span></div>',
        ].join(""),
    );
});

test("edit commit and cancel", () => {
    const title = text({});
    const read: (string | undefined)[] = [];

    // keep by Enter, then by leaving, then leave
    title.send("preview", new MouseEvent("click", { bubbles: true }));
    title.write("One");
    title.press("input", "Enter");
    read.push(title.read());
    title.press("preview", "Enter");
    title.write("Two");
    title.send("input", new FocusEvent("focusout", { bubbles: true }));
    title.find("input")?.dispatchEvent(new FocusEvent("blur"));
    flush();
    read.push(title.read());
    title.press("preview", "F2");
    title.write("Three");
    title.press("input", "Escape");
    read.push(title.read());

    expect({ read, told: title.told }).toEqual({
        read: ["One", "Two", "Two"],
        told: ["keep One", "keep Two", "leave Two"],
    });
});

test("go on to the owner's element as Enter keeps the change, and stay as Escape leaves it", () => {
    const next = document.createElement("textarea");
    document.body.append(next);
    const title = text({ finalFocus: () => next });

    // keep by Enter, going on, then leave by Escape, staying on the text
    title.press("preview", "Enter");
    title.write("One");
    title.press("input", "Enter");
    const isKept = document.activeElement === next;
    title.find("preview")?.focus();
    title.press("preview", "Enter");
    title.press("input", "Escape");
    const isLeft = document.activeElement === title.find("preview");
    next.remove();

    expect({ isKept, isLeft, told: title.told }).toEqual({
        isKept: true,
        isLeft: true,
        told: ["keep One", "leave One"],
    });
});

test("restore an empty required text", () => {
    const title = text({ required: true });
    title.press("preview", "Enter");
    title.write("  ");
    title.press("input", "Enter");

    expect([title.read(), title.told]).toEqual(["Before", ["leave Before"]]);
});

test("break lines in multiline text", () => {
    const note = text({ multiline: true });
    note.press("preview", "Enter");
    note.write("One\nTwo");
    note.press("input", "Enter");
    const open = note.find("input")?.tagName;
    note.press("input", "Enter", { metaKey: true });

    expect([open, note.read()]).toEqual(["TEXTAREA", "One\nTwo"]);
});

test("edit by buttons alone", () => {
    const name = text({
        activationMode: "none",
        submitMode: "none",
        get children() {
            return (
                <>
                    <EditablePreview />
                    <EditableInput />
                    <EditableTrigger />
                    <EditableSubmit />
                    <EditableCancel />
                </>
            );
        },
    });
    const slots = (): boolean[] =>
        ["trigger", "submit", "cancel"].map((slot) => name.find(slot) !== null);
    const press = (slot: string): void => {
        name.find(slot)?.click();
        flush();
    };

    // nothing begins by a press on the text, nor is kept by Enter
    press("preview");
    const before = slots();
    press("trigger");
    const during = slots();
    name.write("One");
    name.press("input", "Enter");
    const kept = slots();
    press("submit");
    const one = name.read();
    press("trigger");
    name.write("Two");
    press("cancel");

    expect({ before, during, kept, one, two: name.read() }).toEqual({
        before: [true, false, false],
        during: [false, true, true],
        kept: [false, true, true],
        one: "One",
        two: "One",
    });
});

test("show a submitted text until the owner's write settles", async () => {
    // follow a row's title the owner writes later, as a page header does
    const [row, setRow] = createSignal("Before");
    const writes: string[] = [];
    const written = Promise.withResolvers<void>();
    const title = text({
        get value() {
            return row();
        },
        onValueCommitted: async (value) => {
            writes.push(value);
            await written.promise;
        },
    });
    const read: (string | undefined)[] = [];

    // type and submit a title, then read the title while the write runs
    title.press("preview", "Enter");
    title.write("After");
    title.press("input", "Enter");
    read.push(title.read());

    // land the write's row, then settle it
    setRow("After");
    flush();
    read.push(title.read());
    written.resolve();
    await Promise.resolve();
    flush();
    read.push(title.read());

    // move the row on from elsewhere, as another device does
    setRow("Elsewhere");
    flush();
    read.push(title.read());

    expect({ writes, read }).toEqual({
        writes: ["After"],
        read: ["After", "After", "After", "Elsewhere"],
    });
});

test("show the row again once a refused write settles", async () => {
    // refuse the write, leaving the row as it was
    const title = text({
        value: "Before",
        onValueCommitted: () => Promise.resolve(),
    });
    title.press("preview", "Enter");
    title.write("After");
    title.press("input", "Enter");
    const shown = title.read();
    await Promise.resolve();
    flush();

    expect([shown, title.read()]).toEqual(["After", "Before"]);
});
