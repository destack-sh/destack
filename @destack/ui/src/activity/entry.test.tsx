import type { TextSpan } from "@destack/object";
import { present } from "@destack/schema";
import { expect, test } from "@destack/test";
import { flush } from "@destack/view";
import { render, wait } from "@destack/view/test";
import { ActivityCommentBody, ActivityComposer, ActivityEntry } from "./index.ts";

test("send a comment's words once, then clear them", async () => {
    // press Enter on the blank field, then after typing words
    const sent: (readonly TextSpan[])[] = [];
    const { container } = render(() => (
        <ActivityComposer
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

test("order a change before a comment of the same time", () => {
    // sort a comment, a change of its time, and an earlier comment
    const entries = ActivityEntry.order([
        { kind: "thread", key: "comment", time: 2 },
        { kind: "session", key: "change", time: 2 },
        { kind: "thread", key: "first", time: 1 },
    ]);

    // expect the change between the comments
    expect(entries.map(({ key }) => key)).toEqual(["first", "change", "comment"]);
});
