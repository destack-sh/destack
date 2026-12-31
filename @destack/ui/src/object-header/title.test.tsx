import { none, principal } from "@destack/access";
import { argument, plural, t } from "@destack/locale";
import {
    defineObject,
    field,
    file,
    LocalTextBuffer,
    type ObjectRow,
    presentable,
    TextSchema,
} from "@destack/object";
import { present, schema } from "@destack/schema";
import { Scope } from "@destack/sync";
import { expect, onTestFinished, test, vi } from "@destack/test";
import { ActionHost, ActionRegistry, createSignal, flush, onCleanup, Show } from "@destack/view";
import { render, stubPopovers, wait } from "@destack/view/test";
import { objectHeaderCode, objectHeaderFixed } from "./object-header.scenario.tsx";
import { TextEditor, TextEditorContent, TextEditorGroup } from "../text-editor/index.ts";
import { ObjectItemEditor } from "./editor.tsx";
import { ObjectTitleInput } from "./title.tsx";

/** A note, titled by its name. */
const note = defineObject(
    {
        name: "note",
        plural: "notes",
        title: t`${plural(argument("count"), { one: "note", other: "notes" })}`,
        scope: Scope.universe.id,
        fields: { name: field.string(schema.string()).labeled(t`name`) },
        access: { permissions: { write: none() } },
        traits: [presentable()],
    },
    (method) => ({ edit: method.update() }),
);

test("show a title that no method changes as text", () => {
    const { container } = render(objectHeaderFixed);

    // show the title and the summary as text
    expect([container.textContent, container.querySelector("[contenteditable]")]).toEqual([
        "Invoice for berth 14Three nights in June.",
        null,
    ]);
});

test("edit a title with code from the character clicked", () => {
    // place the caret in the code as the browser does, then click
    stubPopovers();
    const { container } = render(objectHeaderCode);
    const code = present(container.querySelector("[data-slot=line-text-code]"), "the code");
    document.getSelection()?.collapse(present(code.firstChild, "the code's text"), 3);
    code.dispatchEvent(new MouseEvent("click", { bubbles: true }));
    flush();

    // read the focused text and its caret
    const selection = document.getSelection();
    expect([
        document.activeElement?.textContent,
        selection?.anchorNode?.textContent,
        selection?.anchorOffset,
    ]).toEqual([
        "Write `sorts()` into the release notes",
        "Write `sorts()` into the release notes",
        10,
    ]);
});

test("keep the selected text of a title with code on click", () => {
    // select the code as a drag does, then click
    stubPopovers();
    const { container } = render(objectHeaderCode);
    const code = present(container.querySelector("[data-slot=line-text-code]"), "the code");
    document.getSelection()?.selectAllChildren(code);
    code.dispatchEvent(new MouseEvent("click", { bubbles: true }));
    flush();

    const selection = document.getSelection();
    expect([selection?.anchorNode, selection?.isCollapsed, document.activeElement]).toEqual([
        code,
        false,
        document.body,
    ]);
});

test("write the draft of an object that goes with its editor", async () => {
    // edit the title of a note the page shows while it has one
    stubPopovers();
    const written: unknown[] = [];
    const actions = new ActionRegistry();
    const attaching = new AbortController();
    onTestFinished(() => attaching.abort());
    actions.attach(
        {
            open: ActionHost.closed,
            clients: new Map(),
            scope: Scope.universe.id,
            person: principal.anonymous.reference(Scope.universe.id, "anonymous"),
            installation: "installation-1",
        },
        attaching.signal,
    );
    const [shown, setShown] = createSignal<ObjectRow | undefined>({
        id: "note-01996ab0-0000-7000-8000-000000000001",
        scope: Scope.universe.id,
        name: "Plan",
    });
    const { container } = render(
        () => {
            onCleanup(
                actions.handle(note.setter("name"), {
                    run: ({ values }) => void written.push(values["name"]),
                }),
            );

            return (
                <Show when={shown()}>
                    {(row) => <ObjectTitleInput object={note} row={row()} />}
                </Show>
            );
        },
        { actions },
    );
    flush();
    const content = present(
        container.querySelector<HTMLElement>("[contenteditable]"),
        "the title's text",
    );
    content.focus();
    content.dispatchEvent(
        new InputEvent("beforeinput", {
            inputType: "insertText",
            data: "New ",
            bubbles: true,
            cancelable: true,
        }),
    );
    flush();
    const draft = content.textContent;

    // let the note go before the focus leaves
    setShown(undefined);
    flush();
    await wait(0);

    expect({ draft, written }).toEqual({ draft: "New Plan", written: ["New Plan"] });
});

test("select a renamed file up to its extension", () => {
    // begin a rename of a file, and of a note with a dot in its title
    stubPopovers();
    const scope = "space-01996ab0-0000-7000-8000-0000000000c1";
    const id = "file-01996ab0-0000-7000-8000-000000000001";
    const titles = [
        { object: file, row: { id, scope, name: "Harbour at dusk.png" } },
        { object: note, row: noteRow("v1.2") },
    ].map(({ object, row }) => {
        render(() => <ObjectTitleInput object={object} row={row} onEnd={() => undefined} />);
        flush();

        return document.getSelection()?.toString();
    });

    expect(titles).toEqual(["Harbour at dusk", "v1.2"]);
});

test("end the edit of one item alone", () => {
    // start editing a second item while the first is still writing
    const [first, second] = ["note-first", "note-second"].map((id) => ({
        object: note,
        row: { ...noteRow("Plan"), id },
    }));
    const rows = [present(first, "the first row"), present(second, "the second row")];
    let created: ObjectItemEditor | undefined;
    const { container } = render(() => {
        created = new ObjectItemEditor((element) => rows.find(({ row }) => row.id === element.id));

        return rows.map(({ row }) => <p id={row.id} />);
    });
    const editor = present(created, "the editor");
    for (const { row } of rows) {
        editor.start(present(container.querySelector(`#${row.id}`), "the row"));
        flush();
    }

    // end the first
    editor.end(present(first, "the first row"));
    flush();

    expect(rows.map((row) => editor.isEditing(row))).toEqual([false, true]);
});

/** Build a note's row with a title. */
function noteRow(name: string): ObjectRow {
    return { id: "note-01996ab0-0000-7000-8000-000000000001", scope: Scope.universe.id, name };
}

/** Render a note's title beside a button, its writes answered by the test. */
function renderNote(name: string, isEnded: () => boolean = () => false) {
    // take each write until the test answers it
    stubPopovers();
    const writes: { readonly name: unknown; readonly answer: PromiseWithResolvers<void> }[] = [];
    const actions = new ActionRegistry();
    vi.spyOn(actions, "isEnded").mockImplementation(isEnded);
    const attaching = new AbortController();
    onTestFinished(() => attaching.abort());
    actions.attach(
        {
            open: ActionHost.closed,
            clients: new Map(),
            scope: Scope.universe.id,
            person: principal.anonymous.reference(Scope.universe.id, "anonymous"),
            installation: "installation-1",
        },
        attaching.signal,
    );

    // render the title of a row the test replaces, before a body
    const body = new LocalTextBuffer(TextSchema.of());
    const [shown, setShown] = createSignal(noteRow(name));
    const { container } = render(
        () => {
            onCleanup(
                actions.handle(note.setter("name"), {
                    run: ({ values }) => {
                        const answer = Promise.withResolvers<void>();
                        writes.push({ name: values["name"], answer });

                        return answer.promise;
                    },
                }),
            );

            return (
                <TextEditorGroup>
                    <ObjectTitleInput object={note} row={shown()} />
                    <TextEditor text={body} kinds={[]} marks={[]}>
                        <TextEditorContent aria-label="Body" />
                    </TextEditor>
                    <button type="button">Leave</button>
                </TextEditorGroup>
            );
        },
        { actions },
    );
    flush();
    const content = present(
        container.querySelector<HTMLElement>("[contenteditable]"),
        "the title's text",
    );
    const title = present(container.querySelector("[data-slot=object-title]"), "the title");

    return {
        writes,
        body: () => body.read().read().text(),
        /** Read the title as the editor and the drawn title over it show it. */
        read: () => [title.querySelector("[aria-hidden]")?.textContent, content.textContent],
        /** Show the row with a title. */
        arrive: async (next: string) => {
            setShown(noteRow(next));
            flush();
            await wait(0);
        },
        /** Focus the title. */
        focus: () => content.focus(),
        /** Press Enter before the title. */
        enter: async () => {
            document.getSelection()?.collapse(content, 0);
            content.dispatchEvent(
                new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true }),
            );
            flush();
            await wait(0);
        },
        /** Type before the title. */
        type: (data: string) => {
            content.dispatchEvent(
                new InputEvent("beforeinput", {
                    inputType: "insertText",
                    data,
                    bubbles: true,
                    cancelable: true,
                }),
            );
            flush();
        },
        /** Move the focus out of the title. */
        leave: async () => {
            present(container.querySelector("button"), "the button").focus();
            flush();
            await wait(0);
        },
    };
}

test("show a written title over rows without it", async () => {
    // edit the title and leave it
    const shown = renderNote("Plan");
    shown.focus();
    shown.type("New ");
    await shown.leave();
    const left = shown.read();

    // bring the row again without the new title, then with it as its write is answered
    await shown.arrive("Plan");
    const before = shown.read();
    await shown.arrive("New Plan");
    present(shown.writes[0], "the write").answer.resolve();
    await wait(0);
    flush();
    const after = shown.read();

    // follow a later title of someone else
    await shown.arrive("Their plan");
    expect({ left, before, after, last: shown.read() }).toEqual({
        left: [undefined, "New Plan"],
        before: [undefined, "New Plan"],
        after: [undefined, "New Plan"],
        last: [undefined, "Their plan"],
    });
});

test("draw a written title with code over rows without it", async () => {
    // edit the title and leave it, then bring the row again without the new title
    const shown = renderNote("Run `sort`");
    shown.focus();
    shown.type("Now ");
    await shown.leave();
    const left = shown.read();
    await shown.arrive("Run `sort`");

    expect([left, shown.read()]).toEqual([
        ["Now Run sort", "Now Run `sort`"],
        ["Now Run sort", "Now Run `sort`"],
    ]);
});

test("show the row's title again once a write fails", async () => {
    // edit the title and leave it, then refuse its write
    const shown = renderNote("Plan");
    shown.focus();
    shown.type("New ");
    await shown.leave();
    present(shown.writes[0], "the write").answer.reject(
        new DOMException("the client closed", "AbortError"),
    );
    await wait(0);
    flush();

    expect(shown.read()).toEqual([undefined, "Plan"]);
});

test("retain a draft once the page ends", async () => {
    // write a title, then type more as a later page takes the device
    const [isEnded, setEnded] = createSignal(false);
    const shown = renderNote("Plan", isEnded);
    shown.focus();
    shown.type("New ");
    await shown.leave();
    shown.focus();
    shown.type("Very ");
    setEnded(true);
    flush();
    present(shown.writes[0], "the write").answer.reject(
        new DOMException("a later page leads", "AbortError"),
    );
    await wait(0);
    const isReadonly = document.activeElement?.getAttribute("contenteditable") === "false";
    await shown.leave();

    expect({ isReadonly, read: shown.read()[1], writes: shown.writes.length }).toEqual({
        isReadonly: true,
        read: "New Very Plan",
        writes: 1,
    });
});

test("leave a title someone else changed under an unedited one", async () => {
    // focus the title, and leave it after someone else changes it
    const shown = renderNote("Plan");
    shown.focus();
    await shown.arrive("Their plan");
    await shown.leave();

    expect([shown.read(), shown.writes]).toEqual([[undefined, "Their plan"], []]);
});

test("keep a required title whole on Enter before it", async () => {
    // press Enter before the title, which would leave it empty
    const shown = renderNote("Plan");
    shown.focus();
    await shown.enter();

    expect([shown.read(), shown.body(), shown.writes]).toEqual([[undefined, "Plan"], "", []]);
});
