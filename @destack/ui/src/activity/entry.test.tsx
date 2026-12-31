import type { TextSpan } from "@destack/object";
import { present } from "@destack/schema";
import { expect, test } from "@destack/test";
import { createDraft, createMemo, flush, Loading } from "@destack/view";
import { render, wait } from "@destack/view/test";
import { ActivityCommentBody, ActivityComposer, ActivityEntry } from "./index.ts";

test("send a comment's words once, then clear them", async () => {
    // press Enter on the blank field, then after typing words
    const sent: (readonly TextSpan[])[] = [];
    const { container } = render(() => (
        <ActivityComposer
            draft={createDraft()}
            onComment={async (body) => {
                sent.push(body);
            }}
        />
    ));
    const content = present(
        container.querySelector<HTMLElement>("[contenteditable='true']"),
        "the comment field",
    );
    const enter = () => {
        content.dispatchEvent(
            new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true }),
        );
        flush();
    };
    enter();
    content.dispatchEvent(
        new InputEvent("beforeinput", {
            inputType: "insertText",
            data: "Looks good",
            bubbles: true,
            cancelable: true,
        }),
    );
    flush();
    enter();
    await wait(0);

    // expect one send and an empty field
    expect({ sent, text: content.textContent }).toEqual({
        sent: [[{ text: "Looks good" }]],
        text: "",
    });
});

test("give a refused comment's words back", async () => {
    // type words, then send them to a sender that refuses
    const { container } = render(() => (
        <ActivityComposer
            draft={createDraft()}
            onComment={async () => {
                throw new TypeError("the comment is refused");
            }}
        />
    ));
    const content = present(
        container.querySelector<HTMLElement>("[contenteditable='true']"),
        "the comment field",
    );
    content.dispatchEvent(
        new InputEvent("beforeinput", {
            inputType: "insertText",
            data: "Looks good",
            bubbles: true,
            cancelable: true,
        }),
    );
    flush();
    content.dispatchEvent(
        new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true }),
    );
    flush();
    await wait(0);
    flush();

    // show the words again
    expect(content.textContent).toBe("Looks good");
});

test("show a draft from another device", async () => {
    // start with words of the draft
    const draft = createDraft<readonly TextSpan[]>([{ text: "Looks" }]);
    const { container } = render(() => (
        <ActivityComposer draft={draft} onComment={async () => undefined} />
    ));
    const content = present(
        container.querySelector<HTMLElement>("[contenteditable='true']"),
        "the comment field",
    );
    const read = async () => {
        await wait(0);
        flush();

        return content.textContent;
    };
    const texts = [await read()];

    // change the words elsewhere, then send them there
    draft.set([{ text: "Looks good" }]);
    texts.push(await read());
    draft.set(undefined);
    texts.push(await read());

    // write words here
    content.dispatchEvent(
        new InputEvent("beforeinput", {
            inputType: "insertText",
            data: "Thanks",
            bubbles: true,
            cancelable: true,
        }),
    );
    texts.push(await read());

    expect({ texts, draft: draft.value() }).toEqual({
        texts: ["Looks", "Looks good", "", "Thanks"],
        draft: [{ text: "Thanks" }],
    });
});

test("show the field before its draft", async () => {
    // read a draft that never arrives
    const { container } = render(() => {
        const value = createMemo(() => Promise.withResolvers<readonly TextSpan[]>().promise);

        return (
            <Loading fallback={<p>Loading</p>}>
                <p>First comment</p>
                <ActivityComposer
                    draft={{ value, set: () => undefined }}
                    onComment={async () => undefined}
                />
            </Loading>
        );
    });
    await wait(0);
    flush();

    // expect the comment and the field's empty line
    expect([...container.querySelectorAll("p")].map((each) => each.textContent)).toEqual([
        "First comment",
        "",
    ]);
});

test("render a comment body's marks", () => {
    const { container } = render(() => (
        <ActivityCommentBody
            body={[
                { node: { type: "paragraph", value: null, depth: 0 } },
                { text: "Check the " },
                { text: "venue", marks: { bold: null } },
            ]}
        />
    ));

    // read the words, and the bold one
    const text = container.querySelector('[data-slot="activity-text"]');
    expect({
        words: text?.textContent,
        bold: text?.querySelector("strong")?.textContent,
    }).toEqual({ words: "Check the venue", bold: "venue" });
});

test("order changes before comments", () => {
    // sort a comment, a change of its time, and an earlier comment
    const entries = ActivityEntry.order([
        { kind: "thread", key: "comment", time: 2 },
        { kind: "session", key: "change", time: 2 },
        { kind: "thread", key: "first", time: 1 },
    ]);

    // expect the change between the comments
    expect(entries.map(({ key }) => key)).toEqual(["first", "change", "comment"]);
});
