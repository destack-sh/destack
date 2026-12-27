import type { Login } from "@destack/account/native";
import type { KeyPress } from "@destack/locale";
import type { ComputerDevice, SignInMethod, SignInState } from "@destack/machine/device";
import { schema } from "@destack/schema";
import type { CommandContext } from "../command/context.ts";
import { CliError } from "../error/index.ts";
import { Cell } from "../terminal/cell.ts";
import { Animation, type Picture } from "../terminal/animation.ts";
import { GAP, INDENT, MARGIN, type Terminal } from "../terminal/index.ts";
import { Planet } from "../terminal/planet.ts";

/** The digits of a mailed code. */
const CODE_LENGTH = 6;

/** The drawings the moon takes around the planet, four seconds. */
const ORBIT_TICKS = 32;

/** The least terminal that shows the planet above the longest text. */
const PLANET_TERMINAL = { columns: 44, rows: 24 };

/** The wait after which a step shows its seconds. */
const LONG_MILLISECONDS = 2_000;

/** What a person reads about a refused code. */
const PROBLEMS = {
    wrong: "This code is wrong. Type it again.",
    expired: "This code no longer works. Press r for a new one.",
} as const;

/** A step of work: what it does, then what it did. */
interface Step {
    /** The step's title while it waits or runs. */
    readonly title: string;
    /** The step's title once done. */
    readonly result: string;
}

/** The step that opens the person's space, whose result says its address. */
const OPENING: Step = { title: "Opening your space", result: "Your space is ready" };

/** The steps of one piece of work and how far it is. */
class Steps {
    /** The steps in order. */
    readonly steps: readonly Step[];
    /** The number of steps done. */
    readonly done: number;
    /** Whether the step under way failed. */
    readonly isFailed: boolean;

    /** Take the steps, how many are done and whether the next one failed. */
    constructor(steps: readonly Step[], done = 0, isFailed = false) {
        this.steps = steps;
        this.done = done;
        this.isFailed = isFailed;
    }

    /** Whether a step is under way. */
    get isRunning(): boolean {
        return !this.isFailed && this.done < this.steps.length;
    }

    /** Whether every step is done. */
    get isDone(): boolean {
        return this.done === this.steps.length;
    }

    /** Fail the step under way. */
    failed(): Steps {
        return new Steps(this.steps, this.done, true);
    }

    /** Draw a line per step, the one under way turned by ticks and with the time it took. */
    draw(
        terminal: Pick<Terminal, "style" | "mark" | "line">,
        ticks: number,
        wait: number,
    ): string[] {
        return this.steps.map(({ title, result }, index) => {
            // tick off a step that is done
            if (index < this.done) {
                return terminal.line("done", result);
            }
            // dim a step that waits
            else if (index > this.done) {
                return `${MARGIN}${terminal.mark("waiting")}${MARGIN}${terminal.style("dim", title)}`;
            }
            // cross out the step that failed
            else if (this.isFailed) {
                return terminal.line("failed", title);
            }
            // turn the step under way
            else {
                const seconds = Math.floor(wait / 1_000);
                const time =
                    wait < LONG_MILLISECONDS
                        ? ""
                        : `${GAP}${terminal.style("dim", `${seconds} s`)}`;

                return `${MARGIN}${terminal.mark("running", ticks)}${MARGIN}${title}${time}`;
            }
        });
    }
}

/** What the screen shows: a code to type, an address, a page to open, or work under way. */
type SignInView =
    | {
          readonly kind: "code";
          /** The address the code was mailed to. */
          readonly email: string;
          /** The digits typed so far. */
          readonly typed: string;
          /** Why the last code was refused, absent before one was. */
          readonly refusal?: "wrong" | "expired";
          /** What went wrong last, absent for nothing. */
          readonly problem?: string;
      }
    | {
          readonly kind: "address";
          /** The address typed so far. */
          readonly typed: string;
          /** What went wrong last, absent for nothing. */
          readonly problem?: string;
      }
    | { readonly kind: "page"; readonly url: string; readonly code?: string }
    | { readonly kind: "wait"; readonly title: string }
    | {
          readonly kind: "steps";
          /** The steps and how far they are. */
          readonly steps: Steps;
      }
    | {
          readonly kind: "welcome";
          readonly steps: Steps;
          /** The person's name. */
          readonly name: string;
      };

/** The sign-in on an interactive terminal, redrawn as the person types and the machine works. */
export class SignInScreen implements AsyncDisposable {
    /** The command's context. */
    readonly #context: CommandContext;
    /** The drawing on the terminal. */
    readonly #animation: Animation;
    /** Whether the person's space opens after the sign-in. */
    readonly #isOpening: boolean;
    /** The planet. */
    readonly #planet: Planet;
    /** Stops the keys and the drawing. */
    readonly #stop = new AbortController();
    /** Rejected once the person cancels or an answer fails. */
    readonly #ended = Promise.withResolvers<never>();
    /** The loop following the keys. */
    readonly #keys: Promise<void>;
    /** What it shows. */
    #view: SignInView = { kind: "wait", title: "Signing in" };
    /** When the step under way began. */
    #since: number;
    /** What a key does in a view of the running sign-in. */
    #answer: (key: KeyPress) => Promise<void> = async () => {};

    /** Take over a command's terminal, for a sign-in that a space may open after. */
    constructor(context: CommandContext, isOpening: boolean) {
        // draw at once, then follow the keys and the time
        this.#context = context;
        this.#isOpening = isOpening;
        this.#planet = new Planet(context.terminal);
        this.#since = context.environment.clock.now();
        this.#ended.promise.catch(() => {});
        this.#animation = new Animation(
            context.terminal.live(false),
            context.environment.clock,
            (ticks) => this.#picture(ticks),
        );
        this.#keys = this.#follow();
    }

    /** Report whether a command's terminal can show the screen. */
    static isShown({ terminal, environment }: CommandContext, json: boolean): boolean {
        return !json && terminal.isTerminal && environment.process.stdin.isTerminal;
    }

    /** Sign a person in, mailing another code or taking another address when asked. */
    async signIn(client: ComputerDevice, method: SignInMethod): Promise<Login["row"]> {
        // let the last of several sign-ins end it
        const signedIn = Promise.withResolvers<Login["row"]>();
        const ending = new AbortController();
        let current: AbortController | undefined;

        // start a sign-in, which takes the place of the last one once its code is sent
        const start = (next: SignInMethod) => {
            // tell what starts
            const last = this.#view;
            const running = new AbortController();
            const signal = AbortSignal.any([running.signal, ending.signal]);
            this.#show({ kind: "wait", title: startOf(next) });

            // show each step, ending the last sign-in at the first question
            const show = async (state: SignInState, answer: (code: string) => Promise<void>) => {
                if (state.kind === "waiting" && current !== running) {
                    current?.abort();
                    current = running;
                }
                await this.#advance(state, answer, next, start);
            };

            // go back to the last question where another code was not sent
            const fail = (error: unknown) => {
                const isAgain = current !== undefined && current !== running;
                if (signal.aborted) {
                    return;
                } else if (isAgain && (last.kind === "code" || last.kind === "address")) {
                    this.#show({ ...last, problem: "No code was sent. Try again in a minute." });
                } else {
                    signedIn.reject(error);
                }
            };
            client.signIn(next, show, signal).then(signedIn.resolve, fail);
        };
        start(method);

        // end it with the command
        try {
            return await this.#work(signedIn.promise);
        } finally {
            ending.abort();
        }
    }

    /** Open the person's space as the last step, returning its address. */
    async open(space: () => Promise<string>): Promise<string> {
        // show the step under way
        const steps = this.#accounted();
        this.#show({ kind: "steps", steps: new Steps([...steps, OPENING], steps.length) });

        // keep it with the address
        const address = await this.#work(space());
        const opened = [...steps, { ...OPENING, result: `${address} is ready` }];
        this.#show({ kind: "steps", steps: new Steps(opened, opened.length) });

        return address;
    }

    /** End with a welcome and what to do next. */
    async welcome(name: string): Promise<void> {
        this.#show({ kind: "welcome", steps: this.#steps(), name });
        await this.#animation.draw();
    }

    /** Leave the last drawing on the terminal. */
    async [Symbol.asyncDispose](): Promise<void> {
        this.#stop.abort();
        await this.#keys;
        await this.#animation[Symbol.asyncDispose]();
    }

    /** Wait for work until the person cancels, marking its step when it fails. */
    async #work<Result>(work: Promise<Result>): Promise<Result> {
        try {
            return await Promise.race([work, this.#ended.promise]);
        } catch (error) {
            if (this.#view.kind === "steps") {
                this.#show({ kind: "steps", steps: this.#view.steps.failed() });
            }
            throw error;
        }
    }

    /** Show where the machine's sign-in stands. */
    async #advance(
        state: SignInState,
        answer: (code: string) => Promise<void>,
        method: SignInMethod,
        start: (method: SignInMethod) => void,
    ): Promise<void> {
        // open the page in the browser
        if (state.kind === "open") {
            this.#show({ kind: "page", url: state.url });
            await this.#context.environment.opener.openUrl(state.url);
        }
        // show the code to enter at the page
        else if (state.kind === "enter") {
            this.#show({ kind: "page", url: state.url, code: state.userCode });
        }
        // take the mailed code
        else if (state.kind === "waiting") {
            const { email, refusal } = state;
            const view = { kind: "code", email, typed: "" } as const;
            this.#show(
                refusal === undefined ? view : { ...view, refusal, problem: PROBLEMS[refusal] },
            );
            this.#answer = (key) => this.#type(key, answer, method, start);
        }
        // connect the computer once the person is signed in
        else if (state.kind === "enrolling") {
            this.#show({ kind: "steps", steps: new Steps(this.#planned(), 1) });
        }
    }

    /** Answer a key while the code or another address is typed. */
    async #type(
        { key, ctrlKey }: KeyPress,
        answer: (code: string) => Promise<void>,
        method: SignInMethod,
        start: (method: SignInMethod) => void,
    ): Promise<void> {
        const view = this.#view;

        // type the code, sent with its last digit
        if (view.kind === "code" && /^\d$/u.test(key) && view.refusal !== "expired") {
            const typed = `${view.typed}${key}`;
            if (typed.length < CODE_LENGTH) {
                this.#show({ ...view, typed });
            } else {
                this.#show({ kind: "steps", steps: new Steps(this.#planned()) });
                await answer(typed);
            }
        }
        // take the last character back
        else if ((view.kind === "code" || view.kind === "address") && key === "Backspace") {
            this.#show({ ...view, typed: view.typed.slice(0, -1) });
        }
        // mail another code
        else if (view.kind === "code" && key === "r") {
            start(method);
        }
        // ask for another address
        else if (view.kind === "code" && key === "e") {
            this.#show({ kind: "address", typed: "" });
        }
        // mail a code to the address typed
        else if (view.kind === "address" && key === "Enter") {
            const email = schema.email().safeParse(view.typed);
            if (email.success && "email" in method) {
                start({ ...method, email: email.data });
            } else {
                this.#show({ ...view, problem: "This is not an email address." });
            }
        }
        // type the address
        else if (view.kind === "address" && key.length === 1 && !ctrlKey && key !== " ") {
            this.#show({ kind: "address", typed: `${view.typed}${key}` });
        }
    }

    /** List the steps of the account and the computer. */
    #accounted(): readonly Step[] {
        const isMac = this.#context.environment.host.os === "darwin";
        const computer = isMac ? "Mac" : "computer";

        return [
            { title: "Signing in", result: "Signed in" },
            { title: `Connecting this ${computer}`, result: `This ${computer} is connected` },
        ];
    }

    /** List every step known before the person is. */
    #planned(): readonly Step[] {
        return this.#isOpening ? [...this.#accounted(), OPENING] : this.#accounted();
    }

    /** List the steps shown so far, the account's before any. */
    #steps(): Steps {
        const accounted = this.#accounted();

        return this.#view.kind === "steps" && this.#view.steps.isDone
            ? this.#view.steps
            : new Steps(accounted, accounted.length);
    }

    /** Follow the keys, cancelling on escape and on the interrupt that raw mode keeps as a key. */
    async #follow(): Promise<void> {
        for await (const key of this.#context.terminal.prompt.keys(this.#stop.signal)) {
            if (key.key === "Escape" || (key.ctrlKey && key.key === "c")) {
                this.#ended.reject(CliError.of("COMMAND_CANCELLED", "command was cancelled"));
            } else {
                await this.#answer(key).catch(this.#ended.reject);
            }
        }
    }

    /** Show another view. */
    #show(view: SignInView): void {
        // count the seconds of each step from its start
        const isSameStep =
            view.kind === "steps" &&
            this.#view.kind === "steps" &&
            view.steps.done === this.#view.steps.done;
        if (!isSameStep) {
            this.#since = this.#context.environment.clock.now();
        }

        // draw it
        this.#view = view;
        this.#animation.show();
    }

    /** Picture the view, the moon turned by ticks while something moves. */
    #picture(ticks: number): Picture {
        // read the terminal, and turn the moon while something moves
        const { terminal, environment } = this.#context;
        const { columns = 0, rows = 0 } = terminal;
        const isMoving = isWorking(this.#view);
        const moon = isMoving ? ((ticks % ORBIT_TICKS) / ORBIT_TICKS) * 2 * Math.PI : undefined;

        // put the planet above the text where both fit
        const isRoomy = columns >= PLANET_TERMINAL.columns && rows >= PLANET_TERMINAL.rows;
        const planet = isRoomy ? this.#planet.draw(moon).map((line) => `${MARGIN}${line}`) : [];
        const wait = environment.clock.now() - this.#since;
        const text = draw(this.#view, terminal, ticks, wait);
        const above = isRoomy ? ["", ...planet] : [];

        return { text: [...above, "", ...text, ""].join("\n"), isMoving };
    }
}

/** Report whether a view shows something under way. */
function isWorking(view: SignInView): boolean {
    return (
        view.kind === "wait" ||
        view.kind === "page" ||
        (view.kind === "steps" && view.steps.isRunning)
    );
}

/** Write what a sign-in does before the person has anything to do. */
function startOf(method: SignInMethod): string {
    return "email" in method ? `Sending a code to ${method.email}` : "Starting the sign-in";
}

/** Draw a view's lines, the step under way turned by ticks and with the time it took. */
function draw(view: SignInView, terminal: Terminal, ticks: number, wait: number): string[] {
    // prepare what several views write
    const fit = (text: string) =>
        Cell.cut(text, Math.max(0, (terminal.columns ?? 0) - 2 * INDENT.length));
    const problem = (sentence: string | undefined) =>
        sentence === undefined ? [] : ["", terminal.line("failed", sentence)];
    const running = (text: string) => `${MARGIN}${terminal.mark("running", ticks)}${MARGIN}${text}`;
    const keys = (...hints: readonly (readonly [string, string])[]) => {
        const all = [...hints, ["esc", "Cancel"] as const];
        const width = Math.max(...all.map(([, title]) => title.length));

        return [
            "",
            ...under(
                ...all.map(
                    ([key, title]) => `${title.padEnd(width)}${GAP}${terminal.style("dim", key)}`,
                ),
            ),
        ];
    };

    // ask for the mailed code
    if (view.kind === "code") {
        const { email, typed, refusal } = view;

        return [
            terminal.line("question", "Check your email"),
            ...under(terminal.style("dim", fit(`We sent a code to ${email}.`)), ""),
            ...under(...boxes(typed, refusal !== undefined && typed === "", terminal)),
            ...problem(view.problem),
            ...keys(["r", "Send again"], ["e", "Change address"]),
        ];
    }
    // ask for another address
    else if (view.kind === "address") {
        return [
            terminal.line("question", "Email address"),
            "",
            `${MARGIN}❯${MARGIN}${fit(view.typed)}${terminal.tone("accent", "▏")}`,
            ...problem(view.problem),
            ...keys(["enter", "Send a code"]),
        ];
    }
    // point to the page, with the code to enter there
    else if (view.kind === "page") {
        return [
            running(view.code === undefined ? "Continue in your browser" : "Enter this code"),
            ...under(terminal.style("dim", view.url)),
            ...(view.code === undefined ? [] : under("", terminal.style("bold", view.code))),
            ...keys(),
        ];
    }
    // show what starts
    else if (view.kind === "wait") {
        return [running(fit(view.title)), ...keys()];
    }
    // greet the person below the steps, with what to do next
    else if (view.kind === "welcome") {
        return [
            ...view.steps.draw(terminal, ticks, wait),
            "",
            ...under(`Welcome, ${terminal.style("bold", view.name)}`),
            "",
            terminal.next("destack open      Open your apps"),
            terminal.next("destack install   Add an app"),
        ];
    }
    // tick each step off
    else {
        return view.steps.draw(terminal, ticks, wait);
    }
}

/** Draw a box for each digit of a code, the next one marked. */
function boxes(
    typed: string,
    isRefused: boolean,
    terminal: Pick<Terminal, "style" | "tone">,
): string[] {
    // draw each box over three lines
    const cells = Array.from({ length: CODE_LENGTH }, (_, index) => {
        // mark the next one
        const isNext = index === typed.length;
        const paint = (text: string) =>
            isRefused
                ? terminal.tone("failed", text)
                : isNext
                  ? terminal.tone("accent", text)
                  : terminal.style("dim", text);

        // write the digit in its box, with a wider gap in the middle
        const digit = isNext
            ? terminal.tone("accent", "▏")
            : terminal.style("bold", typed[index] ?? " ");
        const gap = index === 0 ? "" : index === CODE_LENGTH / 2 ? "   " : " ";

        return [
            `${gap}${paint("╭───╮")}`,
            `${gap}${paint("│")} ${digit} ${paint("│")}`,
            `${gap}${paint("╰───╯")}`,
        ];
    });

    return [0, 1, 2].map((line) => cells.map((cell) => cell[line] ?? "").join(""));
}

/** Indent lines below a sentence, empty ones left empty. */
function under(...lines: readonly string[]): string[] {
    return lines.map((line) => (line === "" ? "" : `${INDENT}${line}`));
}
