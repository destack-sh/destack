import { SpanTree } from "@destack/telemetry/inspect";
import { OtlpExport } from "@destack/telemetry/otlp";
import {
    SPAN_OUTERMOST_ATTRIBUTE,
    SpanPath,
    STATEMENT_TABLES_ATTRIBUTE,
} from "@destack/environment";
import { present, schema } from "@destack/schema";
import type { CommandBody } from "../command/command.ts";
import type { CommandContext } from "../command/context.ts";
import { CliError } from "../error/index.ts";

/** A recorded span, as an OTLP export reads it. */
type ReadableSpan = ReturnType<OtlpExport["spans"]>[number];

/** The spans that run statements on behalf of others, which never own a statement. */
const PLUMBING = new Set(["destack.transaction.run", "destack.log.read", "destack.journal.replay"]);

/** The SQL verbs that start a statement span's name. */
const STATEMENT = /^(?:SELECT|INSERT|UPDATE|DELETE|WITH|CREATE|DROP|ALTER|PRAGMA)\b/u;

/** The nanoseconds in a second, which a span's duration counts below its seconds. */
const NANOSECONDS = 1e9;

/** The rows a section shows by default, the largest first, as a screen holds a few sections. */
const TOP = 20;

/** Summarize a run's telemetry: the statements and passes by owner, and where its time went. */
export const traceCommand: CommandBody = {
    arguments: [{ name: "file", usage: "otlp.jsonl" }],
    options: {
        baseline: {
            type: "string",
            description: "Compare against an earlier run's telemetry",
            argument: "file",
        },
        top: {
            type: "string",
            description: `The rows each section shows, ${TOP} by default`,
            argument: "count",
        },
    },
    isJson: true,
    async run({ arguments: { file }, options, isJson }, context) {
        // read the run, and the run it compares against
        const run = await Trace.read(present(file, "the file argument"), context);
        const baseline =
            typeof options["baseline"] === "string"
                ? await Trace.read(options["baseline"], context)
                : undefined;
        const given = typeof options["top"] === "string" ? options["top"] : String(TOP);
        const top = Number(given);
        if (!Number.isInteger(top) || top < 1) {
            throw CliError.of("USAGE_INVALID", `usage is invalid: --top '${given}' is no count`);
        }

        // print the sections as JSON, or each as a heading and its largest rows
        if (isJson) {
            await context.terminal.print(JSON.stringify(run.compare(baseline)));
            return;
        }
        for (const [title, rows] of Object.entries(run.compare(baseline))) {
            await context.terminal.print(title);
            for (const row of rows.slice(0, top)) {
                const delta = row.delta === undefined ? "" : ` ${Trace.signed(row.delta)}`;
                await context.terminal.print(`  ${Trace.format(row.value)}${delta}  ${row.key}`);
            }
        }
    },
};

/** A run's telemetry, summed into sections of values by key. */
export class Trace {
    /** Each section's values by key, such as the statements by owner. */
    readonly sections: ReadonlyMap<string, ReadonlyMap<string, number>>;

    /** Sum a run's spans into sections. */
    constructor(spans: readonly ReadableSpan[]) {
        // count each span's own statements, owned by the spans nearest and farthest from them
        const tree = new SpanTree(spans);
        const running = spans
            .map((span) => {
                const counts = SpanPath.counted(span.attributes, STATEMENT_TABLES_ATTRIBUTE);

                return { span, count: [...counts.values()].reduce((sum, each) => sum + each, 0) };
            })
            .filter(({ count }) => count > 0);
        const counted = running.map(({ count }) => count);
        const owners = running.map(({ span }) =>
            [span, ...tree.ancestors(span)].flatMap((each) => Trace.#owner(each) ?? []),
        );
        const statements = counted.reduce((sum, count) => sum + count, 0);
        const passes = spans.filter((span) => span.name === "destack.controller.pass");
        const outermost = spans.filter(
            (span) => span.attributes[SPAN_OUTERMOST_ATTRIBUTE] === true,
        );

        // sum each section
        this.sections = new Map([
            [
                "totals",
                new Map([
                    ["spans", spans.length],
                    ["statements", statements],
                    ["passes", passes.length],
                ]),
            ],
            [
                "statements by outermost owner",
                Trace.#sum(
                    owners.map((each) => each.at(-1) ?? "(none)"),
                    counted,
                ),
            ],
            [
                "statements by owner",
                Trace.#sum(
                    owners.map((each) => each[0] ?? "(none)"),
                    counted,
                ),
            ],
            [
                "passes by controller",
                Trace.#sum(
                    passes.map((span) => String(span.attributes["destack.controller.name"])),
                ),
            ],
            [
                "listings by wake",
                Trace.#sum(
                    spans
                        .filter((span) => span.name === "destack.controller.list")
                        .map((span) => String(span.attributes["destack.wake.kind"])),
                ),
            ],
            [
                "seconds by outermost span",
                Trace.#sum(
                    outermost.map((span) => Trace.#owner(span) ?? span.name),
                    outermost.map((span) => span.duration[0] + span.duration[1] / NANOSECONDS),
                ),
            ],
        ]);
    }

    /** Read a run's telemetry from its OTLP/JSON lines, one export request a line. */
    static async read(file: string, context: CommandContext): Promise<Trace> {
        // parse each line's export
        const text = await context.environment.files.readTextFile(file);
        const exports = text
            .split("\n")
            .filter((line) => line.length > 0)
            .map((line) =>
                OtlpExport.read(
                    schema.record(schema.string(), schema.unknown()).parse(JSON.parse(line)),
                ),
            );

        // take its spans
        return new Trace(
            exports.filter((each) => each.signal === "traces").flatMap((each) => each.spans()),
        );
    }

    /** List each section's rows, the largest first, with the change since a baseline. */
    compare(
        baseline: Trace | undefined,
    ): Record<string, { readonly key: string; readonly value: number; readonly delta?: number }[]> {
        return Object.fromEntries(
            [...this.sections].map(([title, values]) => {
                // take every key of both runs, so a key the run lost shows as a drop
                const before = baseline?.sections.get(title) ?? new Map<string, number>();
                const keys = new Set([...values.keys(), ...before.keys()]);
                const rows = [...keys].map((key) => {
                    const value = values.get(key) ?? 0;

                    return baseline === undefined
                        ? { key, value }
                        : { key, value, delta: value - (before.get(key) ?? 0) };
                });

                return [title, rows.toSorted((left, right) => right.value - left.value)];
            }),
        );
    }

    /** Format a value: a count as it is, seconds to two decimals. */
    static format(value: number): string {
        return (Number.isInteger(value) ? String(value) : value.toFixed(2)).padStart(8);
    }

    /** Format a change with its sign. */
    static signed(delta: number): string {
        const formatted = Trace.format(Math.abs(delta)).trim();

        return (delta < 0 ? `-${formatted}` : `+${formatted}`).padStart(9);
    }

    /** Label the work a span does for statements under it, none for plumbing and statements. */
    static #owner(span: ReadableSpan): string | undefined {
        const { attributes } = span;
        // skip plumbing and statements
        if (PLUMBING.has(span.name) || STATEMENT.test(span.name)) {
            return undefined;
        }
        // label a pass by its controller
        else if (span.name === "destack.controller.pass") {
            return `pass ${String(attributes["destack.controller.name"])}`;
        }
        // label a call by its object and method
        else if (span.name === "destack.object.call") {
            return `call ${String(attributes["destack.object.type"])}.${String(attributes["destack.object.method"])}`;
        }
        // label any other span by its own name
        else {
            return span.name;
        }
    }

    /** Sum values by key, one each by default. */
    static #sum(keys: readonly string[], values?: readonly number[]): Map<string, number> {
        const sums = new Map<string, number>();
        for (const [index, key] of keys.entries()) {
            sums.set(key, (sums.get(key) ?? 0) + (values?.[index] ?? 1));
        }

        return sums;
    }
}
