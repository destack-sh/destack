import { styleText } from "node:util";
import type { Environment } from "@destack/environment";
import { Localization, LocaleTag, Message, SOURCE_LOCALE } from "@destack/locale";
import { nth } from "@destack/schema";
import { DEFAULT_HUES, type SwatchName } from "@destack/style";
import { Cell } from "./cell.ts";
import { Prompt } from "./prompt.ts";

/** A text format understood by the terminal. */
export type Format = Parameters<typeof styleText>[0];

/** Format text in a format, or leave it as it is. */
export type Style = (format: Format, text: string) => string;

/** A row of a table: its label, its value, and what to do about it. */
export interface TableRow {
    /** The label. */
    readonly label: string;
    /** The cells, none for a label that says everything. */
    readonly cells: readonly [] | readonly [value: Cell] | readonly [value: Cell, action: Cell];
}

/** The process a command line writes its output to and reads its answers from. */
export type TerminalProcess = Environment<"process">["process"];

/** Leave text unformatted. */
const plain: Style = (_, text) => text;

/** The source messages as a terminal writes them: without isolates, which it prints as text. */
export const TERMINAL_SOURCE: Localization = Localization.of(SOURCE_LOCALE, [], {
    timeZone: "UTC",
    bidiIsolation: "none",
});

/** The colours of a terminal's tones: the brand's orange, and the green and red swatches. */
const TONES = {
    accent: "#ff792e",
    done: DEFAULT_HUES.green,
    failed: DEFAULT_HUES.red,
    warning: DEFAULT_HUES.yellow,
    danger: DEFAULT_HUES.red,
} as const;

/** The COLORTERM values of terminals painting 24-bit colour. */
const TRUECOLOR_TERMINALS = new Set(["truecolor", "24bit"]);

/** The levels of each channel in the 256-colour palette's 6×6×6 cube. */
const CUBE_LEVELS: readonly number[] = [0, 95, 135, 175, 215, 255];

/**
 * The variable that asks programs for output a screen reader can follow, set to any value.
 *
 * Its source is https://github.com/charmbracelet/huh#accessibility.
 */
const ACCESSIBLE = "ACCESSIBLE";

/**
 * The variable that asks programs for output without color, set to any value but an empty one.
 *
 * Its source is https://no-color.org.
 */
const NO_COLOR = "NO_COLOR";

/** The index of the 256-colour palette's cube, after the 16 system colours. */
const CUBE_START = 16;

/** A colour a terminal paints in. */
export type Tone = keyof typeof TONES;

/** The sequences setting or resetting a text or background color, not bold, dim or underline. */
const COLOR_SEQUENCE = /\x1b\[[34]\d(?:;\d+)*m/gu;

/** The mark before a sentence: how its work stands, or that it asks. */
export type Mark = "done" | "running" | "waiting" | "failed" | "question";

/** The glyph and colour of each mark. */
const MARKS: Readonly<Record<Mark, { readonly glyph: string; readonly tone?: Tone }>> = {
    done: { glyph: "✓", tone: "done" },
    running: { glyph: "◐", tone: "accent" },
    waiting: { glyph: "○" },
    failed: { glyph: "✕", tone: "failed" },
    question: { glyph: "?" },
};

/** The quarter turns of the mark of running work. */
const TURNS = ["◐", "◓", "◑", "◒"];

/** The mark before a command to run next. */
const NEXT = "→";

/** The space before a line's mark, two columns. */
export const MARGIN = "  ";

/** The space before a line without a mark, as wide as a margin, a mark and its gap. */
export const INDENT = "     ";

/** The narrowest a wrapped cell is, in columns, as one word of most languages. */
const MINIMUM_CELL = 16;

/** The space between two columns of a line. */
export const GAP = "   ";

/** The opening quote of any language, with the space French writes after it. */
const OPENING = "[\\p{Pi}\\p{Ps}]\\s?";

/** The closing quote of any language, with the space French writes before it. */
const CLOSING = "\\s?[\\p{Pf}\\p{Pi}\\p{Pe}]";

/** A quoted value alone. */
const QUOTED = new RegExp(`^${OPENING}(.*?)${CLOSING}$`, "su");

/** The terminal a command line writes its output and diagnostics to. */
export class Terminal implements AsyncDisposable {
    /** The process whose standard streams the terminal writes. */
    readonly process: TerminalProcess;
    /** Format text only when standard output is a terminal accepting colour. */
    readonly style: Style;
    /** Paint text in a colour only when standard output is a terminal accepting colour. */
    readonly tone: (tone: Tone, text: string) => string;
    /** Paint text in a swatch: a hue in its color, the text and page colors as plain text. */
    readonly swatch: (swatch: SwatchName, text: string) => string;
    /** Paint text in colours of the text and its ground, the terminal's own for an absent one. */
    readonly paint: (text: string, front?: string, back?: string) => string;
    /** Whether standard output is a terminal, which tables align for, else tab-separated. */
    readonly isTerminal: boolean;
    /** Whether drawings stand still while work runs. */
    readonly isStill: boolean;
    /** The answers a person types or a script pipes on standard input, read by one reader. */
    readonly prompt: Prompt;
    /** The time zone the terminal shows times in, such as Europe/Zurich. */
    readonly timeZone: string;
    /** The locale the terminal writes dates in, such as de-AT. */
    readonly locale: string;
    /** The messages the terminal writes, in its locale where a discovery has them. */
    readonly localization: Localization;

    /** Write to a process's standard streams. */
    constructor(running: TerminalProcess, environment: Pick<Environment, "timeZone" | "locale">) {
        // set the process, and colour output only on a terminal without NO_COLOR
        this.process = running;
        this.isTerminal = running.stdout.isTerminal;
        this.isStill = (running.variables[ACCESSIBLE] ?? "") !== "";
        this.timeZone = environment.timeZone;
        this.locale = environment.locale;
        this.localization = Localization.of(LocaleTag.parse(environment.locale), [], {
            timeZone: environment.timeZone,
            bidiIsolation: "none",
        });
        const isColored = this.isTerminal && (running.variables[NO_COLOR] ?? "") === "";
        this.style = isColored
            ? (format, text) => styleText(format, text, { validateStream: false })
            : plain;
        const isTruecolor = TRUECOLOR_TERMINALS.has(running.variables["COLORTERM"] ?? "");
        this.paint = (text, front, back) => {
            const fronted =
                front === undefined || !isColored
                    ? text
                    : `\x1b[3${colorOf(front, isTruecolor)}m${text}\x1b[39m`;

            return back === undefined || !isColored
                ? fronted
                : `\x1b[4${colorOf(back, isTruecolor)}m${fronted}\x1b[49m`;
        };
        this.tone = (tone, text) => this.paint(text, TONES[tone]);
        this.swatch = (swatch, text) =>
            swatch === "foreground" || swatch === "background"
                ? text
                : this.paint(text, DEFAULT_HUES[swatch]);
        this.prompt = new Prompt(this);
    }

    /** The terminal's width in characters as it stands now, absent without a terminal. */
    get columns(): number | undefined {
        return this.process.stdout.columns;
    }

    /** The terminal's height in lines as it stands now, absent without a terminal. */
    get rows(): number | undefined {
        return this.process.stdout.rows;
    }

    /** Whether a person reads the output and answers with keys. */
    get isInteractive(): boolean {
        return this.isTerminal && this.process.stdin.isTerminal;
    }

    /** Whether bold text shows. */
    get isBold(): boolean {
        return this.style !== plain;
    }

    /** Draw a mark in its colour, the one of running work turned by ticks. */
    mark(mark: Mark, ticks = 0): string {
        const { glyph, tone } = MARKS[mark];
        const turned =
            mark === "running" ? nth(TURNS, Math.floor(ticks / 2) % TURNS.length) : glyph;

        return tone === undefined ? turned : this.tone(tone, turned);
    }

    /** Write a sentence with its mark and a dim detail, and without either look for a program. */
    line(mark: Mark, sentence: Message | string, detail = "", ticks = 0): string {
        // separate the detail by a space for a program
        const text = this.sentence(sentence);
        if (!this.isTerminal) {
            return detail === "" ? text : `${text} ${detail}`;
        }

        // set the mark apart in its own column
        const told = detail === "" ? "" : `${GAP}${this.style("dim", detail)}`;

        return `${MARGIN}${this.mark(mark, ticks)}${MARGIN}${text}${told}`;
    }

    /** Draw values beside their labels, the labels dim and capitalized for a person. */
    values(rows: readonly (readonly [label: string, value: string])[]): string {
        const width = Math.max(0, ...rows.map(([label]) => label.length));

        return rows
            .map(([label, value]) =>
                this.isTerminal
                    ? `${INDENT}${this.style("dim", this.localization.capitalize(label).padEnd(width))}${GAP}${value}`
                    : `${label.padEnd(width)}  ${value}`,
            )
            .join("\n");
    }

    /** Draw rows of a dim label and its cells in shared columns, long cells wrapped. */
    table(rows: readonly TableRow[]): string {
        // separate them by tabs for a program
        if (!this.isTerminal) {
            return rows
                .map(({ label, cells }) => [label, ...cells.map(({ text }) => text)].join("\t"))
                .join("\n");
        }

        // measure the labels, the numbers, and the cells before others in at most half the room
        const labels = measure(
            rows.flatMap(({ label, cells }) => (cells.length === 0 ? [] : [label])),
        );
        const start = INDENT.length + labels + GAP.length;
        const room = Math.max(MINIMUM_CELL, (this.columns ?? Infinity) - start);
        const numbers = measure(
            rows.flatMap(({ cells: [cell] }) => (cell?.align === "end" ? [cell.text] : [])),
        );
        const firsts = rows.flatMap(({ cells: [cell, next] }) =>
            cell === undefined || next === undefined ? [] : [cell.text],
        );
        const first = Math.min(measure(firsts), Math.floor(room / 2));

        // write each row over as many lines as its longest cell needs
        return rows
            .flatMap(({ label, cells: [cell, next] }) => {
                // wrap the cells
                const rest = Math.max(MINIMUM_CELL, room - first - GAP.length);
                const left =
                    cell === undefined
                        ? []
                        : Cell.wrap(cell.text, next === undefined ? room : first);
                const right = next === undefined ? [] : Cell.wrap(next.text, rest);
                const count = Math.max(1, left.length, right.length);

                return Array.from({ length: count }, (_, index) => {
                    // write a line of each cell
                    const { [index]: text = "" } = left;
                    const { [index]: more = "" } = right;
                    const shown = index === 0 ? label : "";
                    const gap = cell?.align === "end" ? numbers - Cell.width(text) : 0;
                    const pad = next === undefined ? 0 : first - Cell.width(text);
                    const columns = [
                        `${INDENT}${this.style("dim", shown)}${" ".repeat(Math.max(0, labels - Cell.width(shown)))}`,
                        ...(cell === undefined
                            ? []
                            : [`${" ".repeat(gap)}${cell.paint(text)}${" ".repeat(pad)}`]),
                        ...(next === undefined ? [] : [next.paint(more)]),
                    ];

                    return columns.join(GAP).trimEnd();
                });
            })
            .join("\n");
    }

    /** Write a title in bold after a margin, with dim details. */
    heading(title: string, ...details: readonly string[]): string {
        return this.isTerminal
            ? [
                  `${MARGIN}${this.style("bold", title)}`,
                  ...details.map((each) => this.style("dim", each)),
              ].join(GAP)
            : [title, ...details].join("\t");
    }

    /** Write the command to run next. */
    next(command: string): string {
        return this.isTerminal
            ? this.style("dim", `${MARGIN}${NEXT}${MARGIN}${command}`)
            : `${NEXT} ${command}`;
    }

    /** Write a message, its quoted values bold in place of their quotes where bold shows. */
    sentence(message: Message | string): string {
        // write text as it is
        if (typeof message === "string" || !this.isBold) {
            return this.localization.render(message);
        }

        // read the values it can quote, those of messages without their own quotes
        const { localization } = this;
        const subjects = Object.values(message.values).flatMap((value) => {
            const inner = Message.safeParse(value).data;
            const text = inner === undefined ? value : QUOTED.exec(localization.render(inner))?.[1];

            return typeof text === "string" && text !== "" ? [RegExp.escape(text)] : [];
        });
        if (subjects.length === 0) {
            return localization.render(message);
        }

        // write each quoted one in bold in place of its quotes
        const quoted = new RegExp(`${OPENING}(${subjects.join("|")})${CLOSING}`, "gsu");

        return localization
            .render(message)
            .replaceAll(quoted, (_, subject: string) => this.style("bold", subject));
    }

    /** Write Markdown as it reads, wrapped to a width: bold, lists, tables and code, uncolored. */
    markdown(text: string, columns: number): string {
        // lay it out, in the terminal's own color as a light or dark theme sets it
        const drawn = Bun.markdown.ansi(text, { columns, hyperlinks: false }).trimEnd();

        return !this.isBold ? Bun.stripANSI(drawn) : drawn.replaceAll(COLOR_SEQUENCE, "");
    }

    /** Write a line of a command's output to standard output. */
    async print(text: string): Promise<void> {
        await this.process.stdout.write(`${text}\n`);
    }

    /** Write a line of a command's progress notes and failures to standard error. */
    async printDiagnostic(text: string): Promise<void> {
        await this.process.stderr.write(`${text}\n`);
    }

    /** Show diagnostics below each other while work runs, erased from a terminal at its end. */
    async during<Result>(
        text: string,
        work: (show: (more: string) => Promise<void>) => Promise<Result>,
    ): Promise<Result> {
        // write them on a terminal in place, elsewhere line by line
        const { stderr } = this.process;
        const live = new Live(stderr, false, true);
        const show = async (more: string) =>
            await live.show(stderr.isTerminal ? `${text}\n${more}` : more);
        await live.show(text);
        try {
            return await work(show);
        } finally {
            await live.clear();
        }
    }

    /** Stop reading the answers on standard input. */
    async [Symbol.asyncDispose](): Promise<void> {
        await this.prompt[Symbol.asyncDispose]();
    }

    /** Start output following a changing value, as text or JSON. */
    live(json: boolean): Live {
        return new Live(this.process.stdout, json, this.isStill);
    }
}

/** Output following a changing value, redrawn in place on a terminal. */
export class Live {
    /** The standard output the renderings go to. */
    readonly #output: TerminalProcess["stdout"];
    /** Whether the renderings are JSON, appended one line per value. */
    readonly #isJson: boolean;
    /** Whether a drawing stands still while work runs. */
    readonly isStill: boolean;
    /** The lines the last drawing took on the terminal. */
    #lines: number;
    /** The last rendering appended elsewhere, absent before the first. */
    #last: string | undefined;

    /** Start with nothing drawn on a standard output, as text or JSON. */
    constructor(output: TerminalProcess["stdout"], json: boolean, isStill: boolean) {
        // take the output and its form, with nothing drawn
        this.#output = output;
        this.#isJson = json;
        this.isStill = isStill;
        this.#lines = 0;
    }

    /** Show the latest rendering: text redrawn on a terminal, else appended line by line. */
    async show(text: string): Promise<void> {
        // redraw text in place on a terminal, erasing the previous rendering
        if (this.#output.isTerminal && !this.#isJson) {
            const erase = this.#lines === 0 ? "" : `\x1b[${this.#lines}F\x1b[J`;
            await this.#output.write(`${erase}${text}\n`);

            // count the lines that the terminal wrapped, as it erases those
            const width = this.#output.columns ?? Infinity;
            this.#lines = text
                .split("\n")
                .reduce(
                    (count, line) => count + Math.max(1, Math.ceil(Cell.width(line) / width)),
                    0,
                );
        }
        // append each changed rendering elsewhere, as NDJSON when the text is JSON
        else if (text !== this.#last) {
            this.#last = text;
            await this.#output.write(`${text}\n`);
        }
    }

    /** Erase the last rendering from a terminal. */
    async clear(): Promise<void> {
        if (this.#lines > 0) {
            await this.#output.write(`\x1b[${this.#lines}F\x1b[J`);
            this.#lines = 0;
        }
    }
}

/** Write a colour's escape parameters after its plane: 24-bit, else the nearest of 256. */
function colorOf(hex: string, isTruecolor: boolean): string {
    // read the channels
    const value = Number.parseInt(hex.slice(1), 16);
    const channels = [(value >> 16) & 0xff, (value >> 8) & 0xff, value & 0xff];
    if (isTruecolor) {
        return `8;2;${channels.join(";")}`;
    }

    // take each channel's nearest cube level
    const [red = 0, green = 0, blue = 0] = channels.map((channel) => {
        const distances = CUBE_LEVELS.map((level) => Math.abs(level - channel));

        return distances.indexOf(Math.min(...distances));
    });

    return `8;5;${String(CUBE_START + 36 * red + 6 * green + blue)}`;
}

/** Measure the widest of some texts, 0 for none. */
function measure(texts: readonly string[]): number {
    return Math.max(0, ...texts.map((each) => Cell.width(each)));
}
