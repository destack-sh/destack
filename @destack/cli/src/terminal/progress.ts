import type { Environment } from "@destack/environment";
import type { Message } from "@destack/locale";
import { FileSize } from "@destack/object";
import { Animation } from "./animation.ts";
import type { Terminal } from "./terminal.ts";

/** The line of work that has steps, moving in place until the work ends. */
export class Progress implements AsyncDisposable {
    /** The terminal. */
    readonly #terminal: Terminal;
    /** The drawing, absent for a program. */
    readonly #animation: Animation | undefined;
    /** What stands beside the sentence: the step, or the bytes so far. */
    #detail = "";

    /** Draw the work for a person. */
    constructor(
        sentence: Message,
        {
            terminal,
            environment,
        }: { readonly terminal: Terminal; readonly environment: Pick<Environment, "clock"> },
        isQuiet: boolean,
    ) {
        this.#terminal = terminal;
        this.#animation =
            isQuiet || !terminal.isTerminal
                ? undefined
                : new Animation(terminal.live(false), environment.clock, (ticks) => ({
                      text: terminal.line("running", sentence, this.#detail, ticks),
                      isMoving: true,
                  }));
        this.#animation?.show();
    }

    /** Show the step the work is at. */
    step(step: Message): void {
        this.#detail = this.#terminal.localization.render(step);
        this.#animation?.show();
    }

    /** Show how many bytes moved, of all where their number is known, from the next tick. */
    move(loaded: number, total?: number): void {
        const { number } = this.#terminal.localization;
        const sizes = total === undefined ? [loaded] : [loaded, total];
        this.#detail = sizes.map((each) => FileSize.write(each, number)).join(" / ");
    }

    /** Draw the line again, as after a question. */
    show(): void {
        this.#animation?.show();
    }

    /** Erase the line, as before a question or the result. */
    async clear(): Promise<void> {
        await this.#animation?.clear();
    }

    /** Erase the line for good. */
    async [Symbol.asyncDispose](): Promise<void> {
        await this.#animation?.clear();
        await this.#animation?.[Symbol.asyncDispose]();
    }
}
