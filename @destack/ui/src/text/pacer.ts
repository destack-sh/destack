/** The unit text comes out by. */
export type TextUnit = "word" | "character" | "line";

/** The milliseconds text waits to come out evenly, about the gap between two bursts. */
const LATENCY = 200;

/** The milliseconds to release text that waited longer, without a lump. */
const LATE = 100;

/** The longest wait of a single unit: three frames at 60 Hz. */
const LONELY = 50;

/** The decay of the arrival rate per millisecond: half after 350 ms. */
const MEMORY = 0.998;

/** The word segmenter. */
const WORDS = new Intl.Segmenter(undefined, { granularity: "word" });

/** The grapheme segmenter. */
const CHARACTERS = new Intl.Segmenter(undefined, { granularity: "grapheme" });

/** Text that arrives in bursts and comes out evenly, with bounded delay. */
export class TextPacer {
    /** The unit, which may change. */
    unit: TextUnit;
    /** The released text. */
    #text = "";
    /** The waiting text. */
    #waiting = "";
    /** Whether all text arrived. */
    #isFinished = false;
    /** The arrival rate in units per millisecond, over about a second. */
    #arrival = 0;
    /** The units that arrived since the last release. */
    #arrived = 0;
    /** The fraction of a due unit not released yet. */
    #due = 0;
    /** The time of the last release, undefined before any. */
    #last: number | undefined;
    /** The end of the waiting text that arrived by each time, oldest first. */
    #arrivals: readonly { readonly time: number; readonly end: number }[] = [];

    /** Release text by a unit. */
    constructor(unit: TextUnit) {
        this.unit = unit;
    }

    /** Read the released text. */
    get text(): string {
        return this.#text;
    }

    /** Report whether text waits. */
    get isWaiting(): boolean {
        return this.#waiting !== "";
    }

    /** Set the text that arrived so far. */
    update(text: string): void {
        // retain the released text while it matches
        let same = 0;
        while (same < this.#text.length && this.#text[same] === text[same]) {
            same += 1;
        }
        const before = this.#units().length;
        this.#text = this.#text.slice(0, same);
        this.#waiting = text.slice(same);
        this.#arrived += Math.max(0, this.#units().length - before);
    }

    /** Mark the text as complete. */
    finish(): void {
        this.#isFinished = true;
    }

    /** Release all text. */
    flush(): string {
        this.#text += this.#waiting;
        this.#waiting = "";

        return this.#text;
    }

    /** Release the text due at a time, and return the released text. */
    release(now: number): string {
        // update the arrival rate, weighting new text more
        const units = this.#units();
        const passed = this.#last === undefined ? 0 : Math.max(0, now - this.#last);
        const kept = MEMORY ** passed;
        if (passed > 0) {
            this.#arrival = this.#arrival * kept + (this.#arrived / passed) * (1 - kept);
            this.#arrived = 0;
        }
        this.#last = now;

        // note the newest arrival
        const end = this.#text.length + this.#waiting.length;
        if (end > (this.#arrivals.at(-1)?.end ?? 0)) {
            this.#arrivals = [...this.#arrivals, { time: now, end }];
        }
        this.#arrivals = this.#arrivals.filter((arrival) => arrival.end > this.#text.length);
        const [oldest] = this.#arrivals;
        if (oldest === undefined || units.length === 0) {
            // count a partial word as still arriving
            this.#arrivals = [];
            this.#due = 0;

            return this.#text;
        }

        // release at the arrival rate, faster when more waits, and old text at once
        const share = (oldest.end - this.#text.length) / this.#waiting.length;
        const isLate = now - oldest.time > LATENCY;
        const pace = Math.max(
            this.#arrival,
            units.length / LATENCY,
            isLate ? (units.length * share) / LATE : 0,
            1 / LONELY,
        );
        this.#due = this.#text === "" ? 1 : this.#due + passed * pace;
        const count = Math.min(units.length, Math.floor(this.#due));
        this.#due -= count;
        const out = units.slice(0, count).join("");
        this.#text += out;
        this.#waiting = this.#waiting.slice(out.length);

        return this.#text;
    }

    /** List the whole waiting units, except a last one that may grow. */
    #units(): string[] {
        // split at line ends
        const text = this.#waiting;
        if (this.unit === "line") {
            const lines = text.match(/[^\n]*\n|[^\n]+$/gu) ?? [];

            return this.#isFinished || text.endsWith("\n") ? lines : lines.slice(0, -1);
        }

        // else into characters, or words with their trailing spaces and punctuation
        const isWords = this.unit === "word";
        const segments = Array.from((isWords ? WORDS : CHARACTERS).segment(text));
        const units: string[] = [];
        for (const { segment, isWordLike } of segments) {
            const last = units.length - 1;
            if (isWords && isWordLike !== true && last >= 0) {
                units[last] = (units[last] ?? "") + segment;
            } else {
                units.push(segment);
            }
        }

        return this.#isFinished || (isWords && /\s$/u.test(text)) ? units : units.slice(0, -1);
    }
}
