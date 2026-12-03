import { t } from "@destack/locale";
import { DeclarationReference } from "@destack/package/declare";
import { expect, test } from "@destack/test";
import { Show } from "../solid/flow.ts";
import { createSignal, flush } from "../solid/reactive.ts";
import { render } from "../test/dom.ts";
import {
    STATUS_TEXT,
    StatusContent,
    StatusContext,
    StatusRegistry,
    defineStatus,
    useStatus,
} from "./status.ts";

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
    const registry = new StatusRegistry();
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

test("refuse text longer than the bar shows", () => {
    const long = StatusContent.safeParse({ text: "x".repeat(STATUS_TEXT + 1) });

    expect(long.error?.issues.map(({ code, path }) => ({ code, path }))).toEqual([
        { code: "too_big", path: ["text"] },
    ]);
});
