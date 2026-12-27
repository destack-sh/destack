import type { KeyPress, Message } from "@destack/locale";
import { nth } from "@destack/schema";
import { CliError } from "../error/index.ts";
import { Cell } from "./cell.ts";
import { GAP, INDENT, MARGIN, type Terminal } from "./terminal.ts";

/** The most choices numbers pick from, as many as a keyboard has digits after zero. */
const NUMBERED_CHOICES = 9;

/** The most choices a question shows at once. */
const SHOWN_CHOICES = 9;

/** The mark before the choice Enter takes. */
const POINTER = "❯";

/** The keys a terminal sends in raw mode as escape sequences or control bytes, by their bytes. */
const SEQUENCES: Readonly<Record<string, string>> = {
    "\x1b[A": "ArrowUp",
    "\x1b[B": "ArrowDown",
    "\x1b[C": "ArrowRight",
    "\x1b[D": "ArrowLeft",
    "\r": "Enter",
    "\n": "Enter",
    "\x1b": "Escape",
    "\x7f": "Backspace",
    "\t": "Tab",
};

/** The first control byte, ctrl-a, which the control bytes count from. */
const CONTROL_A = 0x01;

/** The character code of a, which ctrl-a stands for. */
const LETTER_A = 0x61;

/** The last control byte a letter makes, ctrl-z. */
const CONTROL_Z = 0x1a;

/** One key's bytes in a chunk: an escape sequence such as an arrow, else one character. */
const KEY_SEQUENCE = /\x1b\[[A-D]|[\s\S]/gu;

/** One answer a person picks. */
export interface PromptChoice<Value> {
    /** The value it answers with. */
    readonly value: Value;
    /** The title. */
    readonly title: Message | string;
    /** What tells it from the others, dim after its title. */
    readonly detail?: string | undefined;
}

/** A question answered by one of its choices, the first unless a person picks another. */
export interface PromptQuestion<Value> {
    /** The question. */
    readonly title: Message | string;
    /** The choices. */
    readonly choices: readonly PromptChoice<Value>[];
}

/** A question answered by yes or no. */
export interface Confirmation {
    /** The question. */
    readonly title: Message | string;
    /** The lines below the question. */
    readonly lines?: readonly string[];
    /** The verb of a yes. */
    readonly action: Message | string;
    /** Whether a yes is for good, which makes no the default. */
    readonly isFinal: boolean;
}

/** An answer to a confirmation, none where the input ended before it. */
export type ConfirmationAnswer = "yes" | "no" | "unanswered";

/** A question as it is drawn: its lines, its choices, and the key of each or none. */
interface Drawn<Value> extends PromptQuestion<Value> {
    /** The lines below the question. */
    readonly lines: readonly string[];
    /** The key of each choice. */
    readonly keys: readonly string[];
    /** Paint a choice's title. */
    readonly paint: (title: string) => string;
}

/** The answers a person gives by keys or a script pipes, read one at a time. */
export class Prompt implements AsyncDisposable {
    /** The terminal the questions are drawn on. */
    readonly #terminal: Terminal;
    /** The reader of a waiting question. */
    #reader: Pick<ReadableStreamDefaultReader<Uint8Array>, "cancel"> | undefined;
    /** The lines of standard input, read on the first question. */
    #lines: AsyncIterator<string> | undefined;
    /** Whether anything read standard input. */
    #isRead = false;

    /** Ask on a terminal. */
    constructor(terminal: Terminal) {
        this.#terminal = terminal;
    }

    /** Ask for a line on a terminal, or read the next piped one, refusing the end of input. */
    async ask(question: Message | string): Promise<string> {
        // mark the question for a person, and refuse input that ended before the answer
        const { isInteractive, localization } = this.#terminal;
        const asked = localization.render(question);
        const shown = isInteractive
            ? `${this.#terminal.line("question", asked)}${GAP}`
            : `${asked}: `;
        const answer = await this.#answer(shown);
        if (answer === undefined) {
            throw CliError.of(
                "USAGE_INVALID",
                `standard input is invalid: ended before the answer to '${asked}'`,
            );
        }

        return answer;
    }

    /** Ask for one of several choices by its title, cancelled where a person picks none. */
    async choose<Value>(question: PromptQuestion<Value>): Promise<Value> {
        // number a few choices, and filter many by typing
        const { choices } = question;
        const isShort = choices.length <= NUMBERED_CHOICES;
        const keys = isShort ? choices.map((_, index) => String(index + 1)) : [];
        const paint = (title: string) => this.#terminal.style("bold", title);

        return await this.#pick({ ...question, lines: [], keys, paint });
    }

    /** Ask a yes or no question, unanswered once input ends, which a caller then refuses. */
    async confirm({
        title,
        lines = [],
        action,
        isFinal,
    }: Confirmation): Promise<ConfirmationAnswer> {
        // pick by a key on a terminal, no first where a yes is for good
        const { localization, isInteractive } = this.#terminal;
        if (isInteractive) {
            const yes = { value: "yes", title: action } as const;
            const no = { value: "no", title: "Cancel" } as const;

            return await this.#pick<"yes" | "no">({
                title,
                lines,
                choices: isFinal ? [no, yes] : [yes, no],
                keys: isFinal ? ["n", "y"] : ["y", "n"],
                paint: (each) => each,
            });
        }

        // take yes alone as yes elsewhere
        const asked = [localization.render(title), ...lines].join("\n");
        const answer = await this.#answer(`${asked} (yes/no): `);
        if (answer === undefined) {
            return "unanswered";
        }

        return answer.toLowerCase() === "yes" ? "yes" : "no";
    }

    /** Draw a question's choices until a key picks one, then erase them. */
    async #pick<Value>(question: Drawn<Value>): Promise<Value> {
        // start at the first choice
        const live = this.#terminal.live(false);
        const reading = new AbortController();
        let filter = "";
        let index = 0;

        // redraw it after each key
        try {
            await live.show(this.#draw(question, question.choices, index, filter));
            for await (const press of this.keys(reading.signal)) {
                // list the choices whose title has the filter
                const shown = this.#filtered(question.choices, filter);
                const isEscape = press.key === "Escape";
                const keyed = question.keys.indexOf(isEscape ? "n" : press.key.toLowerCase());
                const step = stepOf(press, question.keys.length > 0);

                // cancel the command, Escape where no key says no
                if ((isEscape && keyed === -1) || (press.ctrlKey && press.key === "c")) {
                    break;
                }
                // take the choice of a key, or the one under the pointer
                else if (keyed !== -1) {
                    return nth(question.choices, keyed).value;
                } else if (press.key === "Enter" && shown.length > 0) {
                    return nth(shown, index).value;
                }
                // move the pointer around the ends
                else if (step !== 0 && shown.length > 0) {
                    index = (index + step + shown.length) % shown.length;
                }
                // filter by what is typed
                else if (question.keys.length === 0 && press.key === "Backspace") {
                    filter = filter.slice(0, -1);
                    index = 0;
                } else if (question.keys.length === 0 && press.key.length === 1 && !press.ctrlKey) {
                    filter = `${filter}${press.key}`;
                    index = 0;
                }
                const left = this.#filtered(question.choices, filter);
                await live.show(this.#draw(question, left, index, filter));
            }
        } finally {
            reading.abort();
            await live.clear();
        }

        // fail where the person cancels
        throw CliError.of("COMMAND_CANCELLED", "command was cancelled");
    }

    /** List the choices whose title or detail has a text, ignoring case. */
    #filtered<Value>(
        choices: readonly PromptChoice<Value>[],
        filter: string,
    ): readonly PromptChoice<Value>[] {
        const { localization } = this.#terminal;
        const wanted = filter.toLowerCase();

        return choices.filter(({ title, detail = "" }) =>
            `${localization.render(title)} ${detail}`.toLowerCase().includes(wanted),
        );
    }

    /** Draw a question over its choices, the one under the pointer marked. */
    #draw<Value>(
        { title, lines, keys, paint, choices: all }: Drawn<Value>,
        choices: readonly PromptChoice<Value>[],
        index: number,
        filter: string,
    ): string {
        // take the choices around the pointer
        const terminal = this.#terminal;
        const { localization } = terminal;
        const start = Math.max(0, index - SHOWN_CHOICES + 1);
        const shown = choices.slice(start, start + SHOWN_CHOICES);

        // write each with its detail and key in shared columns
        const titles = shown.map((choice) => localization.render(choice.title));
        const details = shown.map(({ detail = "" }) => detail);
        const titleWidth = Math.max(0, ...titles.map((each) => Cell.width(each)));
        const detailWidth = Math.max(0, ...details.map((each) => Cell.width(each)));
        const drawn = shown.map((choice, position) => {
            // take its title, its detail and its key
            const isHere = start + position === index;
            const named = nth(titles, position);
            const told = nth(details, position);
            const key = keys[all.indexOf(choice)] ?? "";
            const cells = [
                `${paint(named)}${" ".repeat(titleWidth - Cell.width(named))}`,
                ...(detailWidth === 0 ? [] : [terminal.style("dim", told.padEnd(detailWidth))]),
                ...(key === "" ? [] : [terminal.style("dim", key)]),
            ];

            return `${isHere ? `${MARGIN}${POINTER}${MARGIN}` : INDENT}${cells.join(GAP)}`;
        });

        // say that a filter matches none
        const answers =
            drawn.length > 0 ? drawn : [`${INDENT}No results for \u201c${filter}\u201d`];

        return [
            terminal.line("question", title, filter),
            ...lines.map((line) => `${INDENT}${line}`),
            "",
            ...answers,
        ].join("\n");
    }

    /** Ask on the terminal, or read silently from a pipe, absent once input ended. */
    async #answer(question: string): Promise<string | undefined> {
        // write the question on a terminal alone
        const { stdin, stderr } = this.#terminal.process;
        if (stdin.isTerminal) {
            await stderr.write(question);
        }

        // read the next line
        this.#lines ??= this.#read();
        const next = await this.#lines.next();

        return next.done === true ? undefined : next.value.trim();
    }

    /** Read the rest of standard input as text. */
    async rest(): Promise<string> {
        // read every line not read yet
        this.#lines ??= this.#read();
        const lines: string[] = [];
        for (
            let next = await this.#lines.next();
            next.done !== true;
            next = await this.#lines.next()
        ) {
            lines.push(next.value);
        }

        return lines.join("\n");
    }

    /** Read a terminal's keys as they are pressed, in raw mode until a signal ends it. */
    async *keys(signal: AbortSignal): AsyncGenerator<KeyPress> {
        // switch the terminal to raw mode and read its bytes
        const { stdin } = this.#terminal.process;
        this.#isRead = true;
        stdin.setRawMode(true);
        const reader = stdin.readable.getReader();
        const decoder = new TextDecoder();

        // leave a waiting read with the signal
        const { promise: ended, resolve } = Promise.withResolvers<undefined>();
        const end = () => resolve(undefined);
        signal.addEventListener("abort", end, { once: true });
        const next = async () => (await Promise.race([reader.read(), ended]))?.value;

        // yield each key a chunk has, an escape sequence as one key, restoring the mode once done
        try {
            for (let bytes = await next(); bytes !== undefined; bytes = await next()) {
                const text = decoder.decode(bytes, { stream: true });
                for (const sequence of text.match(KEY_SEQUENCE) ?? []) {
                    yield pressOf(sequence);
                }
            }
        } finally {
            signal.removeEventListener("abort", end);
            reader.releaseLock();
            stdin.setRawMode(false);
        }
    }

    /** Stop reading standard input, cancelling a waiting read so the process can end. */
    async [Symbol.asyncDispose](): Promise<void> {
        if (this.#isRead) {
            await (this.#reader ?? this.#terminal.process.stdin.readable).cancel();
        }
    }

    /** Read the lines of standard input as they arrive, ending carriage returns dropped. */
    async *#read(): AsyncGenerator<string> {
        // split the decoded text at each line feed, leaving the partial rest for the next read
        const decoder = new TextDecoder();
        let rest = "";
        for (let bytes = await this.#next(); bytes !== undefined; bytes = await this.#next()) {
            const lines = `${rest}${decoder.decode(bytes, { stream: true })}`.split("\n");
            rest = nth(lines, -1);
            for (const line of lines.slice(0, -1)) {
                yield line.replace(/\r$/u, "");
            }
        }

        // answer a last line without a line feed
        if (rest !== "") {
            yield rest;
        }
    }

    /** Read the next bytes, absent at the end, leaving the input to others between questions. */
    async #next(): Promise<Uint8Array | undefined> {
        // take the input for one read
        this.#isRead = true;
        const reader = this.#terminal.process.stdin.readable.getReader();
        this.#reader = reader;

        // release it after the read
        try {
            return (await reader.read()).value;
        } finally {
            this.#reader = undefined;
            reader.releaseLock();
        }
    }
}

/** Read how far a key moves the pointer, letters only where typing does not filter. */
function stepOf({ key }: KeyPress, isKeyed: boolean): number {
    if (key === "ArrowUp" || (isKeyed && key === "k")) {
        return -1;
    } else if (key === "ArrowDown" || (isKeyed && key === "j")) {
        return 1;
    } else {
        return 0;
    }
}

/** Read a key's bytes as the key press a keyboard event reports. */
function pressOf(sequence: string): KeyPress {
    // read a named key, a control letter, or a character as typed
    const named = SEQUENCES[sequence];
    const byte = sequence.codePointAt(0) ?? 0;
    const isControl =
        sequence.length === 1 && byte >= CONTROL_A && byte <= CONTROL_Z && named === undefined;
    const key = named ?? (isControl ? String.fromCodePoint(byte - CONTROL_A + LETTER_A) : sequence);
    const isLetter = /^[a-z]$/iu.test(key);

    return {
        key,
        code: isLetter ? `Key${key.toUpperCase()}` : key,
        altKey: false,
        ctrlKey: isControl,
        metaKey: false,
        shiftKey: isLetter && key !== key.toLowerCase(),
    };
}
