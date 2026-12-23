import { none, principal } from "@destack/access";
import { argument, plural, t } from "@destack/locale";
import { defineObject, field, type ObjectRow, presentable } from "@destack/object";
import { present, schema } from "@destack/schema";
import { Scope } from "@destack/sync";
import { expect, onTestFinished, test } from "@destack/test";
import { ActionHost, ActionRegistry, createSignal, flush, onCleanup, Show } from "@destack/view";
import { render, stubPopovers, wait } from "@destack/view/test";
import { objectHeaderCode } from "./object-header.scenario.tsx";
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
