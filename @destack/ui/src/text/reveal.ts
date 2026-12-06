import { TextBlock } from "@destack/object";
import {
    type Accessor,
    createEffect,
    createMemo,
    createSignal,
    onCleanup,
    untrack,
    useEnvironment,
} from "@destack/view";
import { isMotionReduced } from "@destack/view/motion";
import { loopFrames } from "@destack/view/primitives/raf";
import { TextPacer, type TextUnit } from "./pacer.ts";

/** The unit of revealed text, or none to show it at once. */
export type TextReveal = TextUnit | "none";

/** The blocks that reveal by line and row, since half a line jumps. */
const BY_LINE: ReadonlySet<string> = new Set(["codeBlock", "table"]);

/** The milliseconds between two lines, about an eye's saccade. */
const GAP = 80;

/** The milliseconds to reveal all waiting lines. */
const CATCH_UP = 400;

/** The wait of a partial line after its last word, longer than most bursts. */
const IDLE = 350;

/** The wait of a partial line after its first word. */
const PATIENCE = 1000;

/** The attribute of a revealing stretch. */
export const REVEALED = "data-revealed";

/** A text's visible blocks and its revealing stretches. */
export interface Reveal {
    /** The visible blocks. */
    readonly blocks: Accessor<readonly TextBlock[]>;
    /** Report whether text rendered now waits. */
    readonly isWaiting: () => boolean;
    /** Report whether text rendered now fades in. */
    readonly isFading: () => boolean;
    /** Delay a stretch until it unmounts. */
    readonly add: (stretch: Element) => void;
}

/** Reveal blocks by a unit as they stream. */
export function createReveal(options: {
    /** The blocks. */
    readonly blocks: Accessor<readonly TextBlock[]>;
    /** Report whether the text is still streaming. */
    readonly isStreaming: Accessor<boolean>;
    /** Read the unit. */
    readonly unit: Accessor<TextReveal>;
}): Reveal {
    // show complete text at once
    const environment = useEnvironment();
    const start = untrack(options.isStreaming) ? 0 : Number.POSITIVE_INFINITY;
    const [length, setLength] = createSignal(start, { ownedWrite: true });
    const lines = new Lines();
    let pacer = new TextPacer("word");
    let stop: (() => void) | undefined;
    const pause = (): void => {
        stop?.();
        stop = undefined;
    };
    onCleanup(pause);

    // reveal due text on each frame
    let plain = "";
    let whole: readonly TextBlock[] | undefined;
    let isWritten = false;
    let unit: TextReveal = "none";
    const isLineWise = (): boolean =>
        isByLine(TextBlock.cut(untrack(options.blocks), untrack(length)));
    const step = (time: number): void => {
        if (unit === "line") {
            setLength(lines.step(time, plain, isWritten, isLineWise()));
        } else {
            pacer.unit = isLineWise() ? "line" : unit === "character" ? "character" : "word";
            setLength(pacer.release(time).length);
        }
        if (isWritten && untrack(length) >= plain.length && lines.isEmpty) {
            setLength(Number.POSITIVE_INFINITY);
            pause();
        }
    };
    createEffect(
        () => ({
            blocks: options.blocks(),
            isStreaming: options.isStreaming(),
            chosen: options.unit(),
        }),
        ({ blocks, isStreaming, chosen }) => {
            // skip text that shows whole, unless rewritten
            const isWhole = untrack(length) === Number.POSITIVE_INFINITY;
            if (isWhole && !isStreaming) {
                whole = blocks;

                return;
            }
            const before = whole === undefined ? plain : TextBlock.plain(whole);
            whole = undefined;
            const written = TextBlock.plain(blocks);
            plain = isStreaming ? written.trimEnd() : written;
            isWritten = !isStreaming;

            // continue after the visible text by the unit
            if (isWhole || chosen !== unit) {
                const shown = isWhole ? before.trimEnd().length : untrack(length);
                pacer = new TextPacer("word");
                pacer.update(before.slice(0, shown));
                pacer.flush();
                lines.show();
                lines.start(shown);
                setLength(shown);
            }
            unit = chosen;

            // show it at once when hidden
            const isStill =
                unit === "none" || document.hidden || isMotionReduced(document.documentElement);
            if (isStill) {
                pause();
                lines.show();
                setLength(Number.POSITIVE_INFINITY);

                return;
            }

            // else reveal it from its position
            pacer.update(plain);
            if (isWritten) {
                pacer.finish();
            }
            stop ??= loopFrames(step, environment.display);
        },
    );

    return {
        blocks: createMemo(() => TextBlock.cut(options.blocks(), length())),
        isWaiting: () => unit === "line" && stop !== undefined,
        isFading: () => unit !== "line" && unit !== "none" && stop !== undefined,
        add: (stretch) => lines.add(stretch),
    };
}

/** The lines of a text that reveal in order. */
class Lines {
    /** The waiting stretches and when each appeared. */
    readonly #waiting = new Map<Element, number | undefined>();
    /** The start of the next line to reveal. */
    #start = 0;
    /** The rendered length. */
    #length = 0;
    /** The time of the last revealed line. */
    #last = Number.NEGATIVE_INFINITY;

    /** Whether no stretch waits. */
    get isEmpty(): boolean {
        return this.#waiting.size === 0;
    }

    /** Start after a visible length. */
    start(length: number): void {
        this.#start = length;
        this.#length = length;
    }

    /** Delay a stretch. */
    add(stretch: Element): void {
        this.#waiting.set(stretch, undefined);
    }

    /** Reveal every stretch. */
    show(): void {
        for (const stretch of this.#waiting.keys()) {
            stretch.setAttribute(REVEALED, "");
        }
        this.#waiting.clear();
    }

    /** Reveal the line due at a time, and return the length to render. */
    step(time: number, plain: string, isWritten: boolean, isByLineBreak: boolean): number {
        // render the current line, or all of it if half would jump
        this.#start = Math.min(this.#start, plain.length);
        const lineBreak = plain.indexOf("\n", this.#start);
        const end = lineBreak === -1 ? plain.length : lineBreak + 1;
        const isWhole = lineBreak !== -1 || isWritten;
        const isDrawn = this.#length >= end;
        this.#length = isWhole || !isByLineBreak ? end : this.#start;

        // wait between lines, less when more wait
        for (const [stretch, since] of this.#waiting) {
            if (!stretch.isConnected) {
                this.#waiting.delete(stretch);
            } else if (since === undefined) {
                this.#waiting.set(stretch, time);
            }
        }
        const count = plain.slice(this.#start).split("\n").length;
        if (time - this.#last < Math.min(GAP, CATCH_UP / count)) {
            return this.#length;
        }

        // reveal the first line once full or waited long
        const [first, next] = this.#visible();
        if (first !== undefined) {
            const times = first.map((stretch) => this.#waiting.get(stretch) ?? time);
            const isLate = time - Math.max(...times) > IDLE || time - Math.min(...times) > PATIENCE;
            if (next !== undefined || isWhole || isLate) {
                for (const stretch of first) {
                    stretch.setAttribute(REVEALED, "");
                    this.#waiting.delete(stretch);
                }
                this.#last = time;
            }
        }
        // else move to the next line once rendered
        else if (isWhole && isDrawn && end > this.#start) {
            this.#start = end;
            this.#last = time;
        }

        return this.#length;
    }

    /** Group the waiting stretches by line. */
    #visible(): Element[][] {
        // sort them in page order and start a new line below the last
        const lines: Element[][] = [];
        let bottom = Number.NEGATIVE_INFINITY;
        const stretches = [...this.#waiting.keys()].toSorted((one, other) =>
            (one.compareDocumentPosition(other) & Node.DOCUMENT_POSITION_FOLLOWING) === 0 ? 1 : -1,
        );
        for (const stretch of stretches) {
            const { top, height } = stretch.getBoundingClientRect();
            if (lines.length === 0 || top + height / 2 > bottom) {
                lines.push([]);
                bottom = top + height;
            }
            lines.at(-1)?.push(stretch);
        }

        return lines;
    }
}

/** Report whether text at the end of the blocks reveals by line. */
function isByLine(blocks: readonly TextBlock[]): boolean {
    const last = blocks.at(-1);

    return last !== undefined && (BY_LINE.has(last.type) || isByLine(last.blocks));
}
