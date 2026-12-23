import { expect, test } from "@destack/test";
import { createSignal, flush, For } from "@destack/view";
import { render } from "@destack/view/test";
import { focusWalk } from "./walk.ts";

/** Read what has the focus, by its text. */
function focused(): string {
    return document.activeElement?.textContent ?? "";
}

/** Press a key where the focus is. */
function press(key: string): void {
    document.activeElement?.dispatchEvent(
        new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true }),
    );
}

test("step through rows with the arrows, and stay in place as a row goes", async () => {
    // list three rows, each with a link and a button, and a field after them
    const [rows, setRows] = createSignal(["one", "two", "three"]);
    const { container } = render(() => (
        <section ref={focusWalk("article")}>
            <For each={rows()}>
                {(row) => (
                    <article>
                        <a href={`/${row}`}>{row}</a>
                        <button type="button">{`archive ${row}`}</button>
                    </article>
                )}
            </For>
        </section>
    ));
    const [first] = container.querySelectorAll("a");
    first?.focus();

    // step down, past the end, up from a row's button, and to the ends
    const stepped = ["ArrowDown", "ArrowDown", "ArrowDown", "Home", "End"].map((key) => {
        press(key);

        return focused();
    });
    const [, second] = container.querySelectorAll("button");
    second?.focus();
    press("ArrowUp");
    const above = focused();

    // remove the row with the focus, then the last one with it
    const remove = async (row: string) => {
        setRows((listed) => listed.filter((each) => each !== row));
        flush();
        await expect.poll(focused).not.toBe("");

        return focused();
    };
    const after = await remove("one");
    press("End");
    const last = await remove("three");

    expect({ stepped, above, after, last }).toEqual({
        stepped: ["two", "three", "three", "one", "three"],
        above: "one",
        after: "two",
        last: "two",
    });
});
