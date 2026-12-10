import { t } from "@destack/locale";
import { DeclarationReference } from "@destack/package/declare";
import { expect, test } from "@destack/test";
import { Show } from "../solid/flow.ts";
import { createSignal, flush } from "../solid/reactive.ts";
import { render } from "../test/dom.ts";
import { StatusContext, StatusItem, StatusRegistry, defineStatus } from "./status.ts";

/** The line of the cursor. */
const cursor = defineStatus({ name: "cursor", title: t`Cursor`, priority: 100 });

/** The words of the document. */
const words = defineStatus({ name: "words", title: t`Words`, priority: 10 });

/** Build the cursor's entry with its text. */
function cursorEntry(text: string) {
    return {
        status: DeclarationReference.of(cursor),
        title: "Cursor",
        priority: 100,
        content: { text },
    };
}

test("show status items while they are mounted, in the order they first showed", () => {
    // show a cursor that moves and a word count that goes away
    const registry = new StatusRegistry(() => {});
    const [line, setLine] = createSignal(1);
    const [isCounting, setCounting] = createSignal(true);
    render(() => (
        <StatusContext value={registry}>
            <StatusItem status={cursor} content={{ text: `Ln ${line()}` }} />
            <Show when={isCounting()}>
                <StatusItem status={words} content={{ text: "12 words" }} />
            </Show>
        </StatusContext>
    ));
    flush();
    const shown = [registry.entries()];
    setLine(4);
    flush();
    shown.push(registry.entries());
    setCounting(false);
    flush();
    shown.push(registry.entries());

    // show the cursor in its first place as it changes, and drop the count with its item
    const wordsEntry = {
        status: DeclarationReference.of(words),
        title: "Words",
        priority: 10,
        content: { text: "12 words" },
    };
    expect(shown).toEqual([
        [cursorEntry("Ln 1"), wordsEntry],
        [cursorEntry("Ln 4"), wordsEntry],
        [cursorEntry("Ln 4")],
    ]);
});
