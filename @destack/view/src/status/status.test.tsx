import { t } from "@destack/locale";
import { DeclarationReference } from "@destack/package/declare";
import { expect, test } from "@destack/test";
import { Show } from "../solid/flow.ts";
import { createSignal, flush } from "../solid/reactive.ts";
import { render } from "../test/dom.ts";
import { StatusContext, StatusRegistry, defineStatus, useStatus } from "./status.ts";

/** The line of the cursor. */
const cursor = defineStatus({ name: "cursor", title: t`Cursor`, priority: 100 });

/** The words of the document. */
const words = defineStatus({ name: "words", title: t`Words`, priority: 10 });

/** Build the cursor's item with its text. */
function cursorItem(text: string) {
    return {
        status: DeclarationReference.of(cursor),
        title: "Cursor",
        priority: 100,
        content: { text },
    };
}

/** Show a word count while it lives. */
function Count(): null {
    useStatus(words, () => ({ text: "12 words" }));

    return null;
}

test("show statuses while their components live, in the order they first showed", () => {
    // show a cursor that moves and a word count that goes away
    const registry = new StatusRegistry(() => {});
    const [line, setLine] = createSignal(1);
    const [isCounting, setCounting] = createSignal(true);
    const Cursor = () => {
        useStatus(cursor, () => ({ text: `Ln ${line()}` }));

        return null;
    };
    render(() => (
        <StatusContext value={registry}>
            <Cursor />
            <Show when={isCounting()}>
                <Count />
            </Show>
        </StatusContext>
    ));
    flush();
    const shown = [registry.items()];
    setLine(4);
    flush();
    shown.push(registry.items());
    setCounting(false);
    flush();
    shown.push(registry.items());

    // keep the cursor's place as it changes, and drop the count with its component
    const wordsItem = {
        status: DeclarationReference.of(words),
        title: "Words",
        priority: 10,
        content: { text: "12 words" },
    };
    expect(shown).toEqual([
        [cursorItem("Ln 1"), wordsItem],
        [cursorItem("Ln 4"), wordsItem],
        [cursorItem("Ln 4")],
    ]);
});

test("hide a status while it has no content, and show it again once it has", () => {
    // count words only while there are any
    const registry = new StatusRegistry(() => {});
    const [count, setCount] = createSignal(0);
    const Words = () => {
        useStatus(words, () => (count() === 0 ? undefined : { text: `${count()} words` }));

        return null;
    };
    render(() => (
        <StatusContext value={registry}>
            <Words />
        </StatusContext>
    ));
    flush();
    const shown = [registry.items()];
    setCount(3);
    flush();
    shown.push(registry.items());
    setCount(0);
    flush();
    shown.push(registry.items());

    // show nothing at none, the count at three, then nothing again
    const wordsItem = {
        status: DeclarationReference.of(words),
        title: "Words",
        priority: 10,
        content: { text: "3 words" },
    };
    expect(shown).toEqual([[], [wordsItem], []]);
});
