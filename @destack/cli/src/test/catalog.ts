import type { Scenario } from "@destack/scenario";
import { TerminalSize } from "@destack/environment";
import { schema } from "@destack/schema";
import { TestCli } from "./cli.ts";
import { HOME, TestWorld } from "@destack/machine/test";
import * as scenarios from "@destack/machine/scenario";
import { DESKTOP_OBJECTS } from "@destack/desktop/server";

/** A bucket identifier for reading its methods' help. */
export const BUCKET = "bucket-01996ab0-0000-7000-8000-000000000001";

/** The origin of the owner's laptop, which a test enrolls in the owner's account. */
export const LAPTOP_ORIGIN = "https://laptop.test";

/** A printed object's identifier. */
export const Run = schema.looseObject({ id: schema.string() });

/** Open the owner's home, with fixtures its template installed. */
export async function open(from: Scenario = scenarios.home): Promise<TestCli> {
    const world = await TestWorld.open(from, { localObjects: DESKTOP_OBJECTS });

    return await TestCli.open(await world.computer(HOME), world.owner, { NO_COLOR: "1" });
}

/** Run a command line in the home, returning what it printed. */
export function line(terminal: TestCli, words: readonly string[], isTerminal = false) {
    return terminal.run(
        ["--space", "home", ...words],
        isTerminal ? { terminal: TerminalSize.VT100 } : {},
    );
}

/** Read the words of the undo a command names on a terminal. */
export function undoOf({ output }: { readonly output: string }): string[] {
    return (/destack (.+)/u.exec(output)?.[1] ?? "").trim().split(" ");
}

/** Create a card of a title through the command line, returning its identifier. */
export async function create(terminal: TestCli, title: string): Promise<string> {
    const created = await line(terminal, ["card", "create", "--title", title, "--json"]);

    return Run.parse(JSON.parse(created.output)).id;
}

/** Count the printed objects in a JSON array. */
export function counted(rows: unknown): number {
    return schema.array(Run).parse(rows).length;
}

/** Write the JSON line a failure prints on standard error, with the command that helps. */
export function failure(code: string, message: string, next?: string): string {
    const help = next === undefined ? {} : { next };

    return `${JSON.stringify({ error: { code, message, causes: [], ...help } })}\n`;
}

/** Write the JSON error of a refusal with its engine reason. */
export function refusal(code: string, reason: string, message: string): string {
    return `${JSON.stringify({ error: { code, reason, message, causes: [] } })}\n`;
}
