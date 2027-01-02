import { Markdown } from "@destack/object/markdown";
import { defineScenario } from "@destack/scenario";
import { createSignal, For, type JSX, onCleanup, onSettled, useEnvironment } from "@destack/view";
import { nth, present } from "@destack/schema";
import * as style from "@destack/style";
import { Bubble, BubbleContent } from "../bubble/index.ts";
import { Button } from "../button/index.ts";
import { Cluster } from "../cluster/index.ts";
import { useMarkdown } from "../markdown/index.ts";
import {
    MessageScroller,
    MessageScrollerButton,
    MessageScrollerContent,
    MessageScrollerItem,
    MessageScrollerViewport,
} from "../message-scroller/index.ts";
import { Stack } from "../stack/index.ts";
import { ToggleGroup, ToggleGroupItem } from "../toggle-group/index.ts";
import { Text, type TextReveal } from "./index.ts";

/** An answer with every block. */
const ANSWER = `## The order form

The form goes to the printer on **Friday**. Three things are _still open_, and the [price list](https://example.com/prices) is ~~wrong~~ fixed:

1. Margins, at least \`5 mm\` on each side
2. The paper
   - 120 g, uncoated
   - the same as last year
3. The date

- [x] Ask the printer
- [ ] Send the proof

> Do not change the size after the proof.

\`\`\`ts
export function margin(width: number): number {
    return Math.max(5, width * 0.05);
}
\`\`\`

| Paper | Sheets | Price |
|:------|-------:|:-----:|
| 120 g | 1,000 | € 84 |
| 150 g | 1,000 | € 97 |

---

![A harbour at dusk](https://example.com/harbour.png)
`;

/** A plan in Arabic, whose blocks run from right to left on every page. */
const ARABIC = `## خطة المعرض

يبدأ المعرض يوم **السبت**. الصور جاهزة، والقائمة ما زالت مفتوحة.

- أحضر الصور.
  - رتب الصور حسب الحجم.
- اكتب القائمة.

1. اسأل المطبعة.
2. أرسل النسخة.

- [x] اختر التاريخ.
- [ ] احجز القاعة.

> لا تغير المقاس بعد النسخة.

> [!NOTE]
> القاعة مغلقة يوم الأحد.

The hall is closed on Sunday.
`;

/** The chunk sizes and delays, as a network streams a model's answer. */
const PIECES = [
    { length: 24, milliseconds: 120 },
    { length: 6, milliseconds: 30 },
    { length: 60, milliseconds: 280 },
    { length: 15, milliseconds: 60 },
] as const;

/** What text comes up by. */
const REVEALS = ["line", "word", "character", "none"] as const;

/** The repeats of the answer in the long answer, about ten kilobytes. */
const REPEATS = 14;

/** The styles of the conversation. */
const styles = style.create({
    frame: {
        height: "32rem",
    },
});

/** An answer with every block, read from Markdown. */
export const textAnswer = defineScenario({
    of: Text,
    name: "answer",
    render: () => <Text blocks={Markdown.parse(ANSWER)} />,
});

/** A text in Arabic with a line in English. */
export const textArabic = defineScenario({
    of: Text,
    name: "arabic",
    render: () => <Text blocks={Markdown.parse(ARABIC)} />,
});

/** An answer as an agent streams it, restarted by a button. */
function Streamed(): JSX.Element {
    // bring it up as chosen
    const [reveal, setReveal] = createSignal<TextReveal>("line");
    // add uneven pieces at uneven times
    const { clock } = useEnvironment();
    const [text, setText] = createSignal("", { ownedWrite: true });
    const [isWriting, setWriting] = createSignal(false, { ownedWrite: true });
    const blocks = useMarkdown(text, { isStreaming: isWriting });
    let writing = new AbortController();
    const write = async (signal: AbortSignal): Promise<void> => {
        // start empty and end with the whole answer
        setText("");
        setWriting(true);
        for (let from = 0, turn = 0; from < ANSWER.length; turn += 1) {
            const { length, milliseconds } = nth(PIECES, turn % PIECES.length);
            await clock.sleep(milliseconds, signal);
            from += length;
            setText(ANSWER.slice(0, from));
        }
        setWriting(false);
    };
    const start = (): void => {
        // stop, then stream from the start
        writing.abort();
        writing = new AbortController();
        const { signal } = writing;
        write(signal).catch((error: unknown) => {
            if (!signal.aborted) {
                reportError(error);
            }
        });
    };
    onSettled(start);
    onCleanup(() => writing.abort());

    return (
        <Stack space="4">
            <Cluster space="3" align="center">
                <Button variant="outline" size="sm" onClick={start}>
                    Write again
                </Button>
                <ToggleGroup
                    aria-label="Comes up by"
                    size="sm"
                    value={reveal()}
                    onValueChange={(next) => {
                        // write again in the way chosen
                        setReveal(
                            present(
                                REVEALS.find((each) => each === next),
                                "a reveal",
                            ),
                        );
                        start();
                    }}
                >
                    <For each={REVEALS}>
                        {(each) => <ToggleGroupItem value={each}>{each}</ToggleGroupItem>}
                    </For>
                </ToggleGroup>
            </Cluster>
            <Text blocks={blocks()} isStreaming={isWriting()} reveal={reveal()} />
        </Stack>
    );
}

/** An answer as an agent streams it, with finished blocks unchanged. */
export const textStreaming = defineScenario({
    of: Text,
    name: "streaming",
    render: () => <Streamed />,
});

/** A long answer in a conversation that scrolls to its end. */
function Conversation(): JSX.Element {
    // stream the answer several times
    const { clock } = useEnvironment();
    const long = ANSWER.repeat(REPEATS);
    const [text, setText] = createSignal("", { ownedWrite: true });
    const [isWriting, setWriting] = createSignal(true, { ownedWrite: true });
    const blocks = useMarkdown(text, { isStreaming: isWriting });
    const writing = new AbortController();
    const write = async (): Promise<void> => {
        for (let from = 0, turn = 0; from < long.length; turn += 1) {
            const { length, milliseconds } = nth(PIECES, turn % PIECES.length);
            await clock.sleep(milliseconds, writing.signal);
            from += 2 * length;
            setText(long.slice(0, from));
        }
        setWriting(false);
    };
    onSettled(() => {
        write().catch((error: unknown) => {
            if (!writing.signal.aborted) {
                reportError(error);
            }
        });
    });
    onCleanup(() => writing.abort());

    return (
        <div {...style.attrs(styles.frame)}>
            <MessageScroller autoScroll>
                <MessageScrollerViewport>
                    <MessageScrollerContent>
                        <MessageScrollerItem messageId="question">
                            <Bubble>
                                <BubbleContent>What is open about the order form?</BubbleContent>
                            </Bubble>
                        </MessageScrollerItem>
                        <MessageScrollerItem messageId="answer">
                            <Text blocks={blocks()} isStreaming={isWriting()} />
                        </MessageScrollerItem>
                    </MessageScrollerContent>
                </MessageScrollerViewport>
                <MessageScrollerButton />
            </MessageScroller>
        </div>
    );
}

/** A long answer in a conversation that scrolls to its end. */
export const textConversation = defineScenario({
    of: Text,
    name: "conversation",
    layout: "padded",
    render: () => <Conversation />,
});
