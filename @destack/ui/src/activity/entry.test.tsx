import { expect, test } from "@destack/test";
import { flush } from "@destack/view";
import { render } from "@destack/view/test";
import { ActivityCommentBody, ActivityComposer } from "./index.ts";

test("send a comment's trimmed words once, then clear them", () => {
    // write blank words, then words with spaces around them, pressing Enter after each
    const sent: string[] = [];
    const { container } = render(() => <ActivityComposer onComment={(text) => sent.push(text)} />);
    const input = container.querySelector("textarea");
    const press = (value: string) => {
        if (input !== null) {
            input.value = value;
        }
        input?.dispatchEvent(
            new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true }),
        );
        flush();
    };
    press("   ");
    press("  Looks good  ");

    // send only the words, and empty the field after
    expect({ sent, value: input?.value }).toEqual({ sent: ["Looks good"], value: "" });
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
