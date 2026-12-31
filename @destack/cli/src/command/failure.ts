import { AccessError, PermissionReference } from "@destack/access";
import { AccountError } from "@destack/account/error";
import { DatabaseError } from "@destack/db";
import { Failure } from "@destack/error";
import { InstallationError } from "@destack/installation/error";
import { Message, t } from "@destack/locale";
import { MachineError } from "@destack/machine/error";
import { ObjectError } from "@destack/object/error";
import { schema } from "@destack/schema";
import { SyncError } from "@destack/sync/error";
import type { Terminal } from "../terminal/index.ts";
import { CliError, Remedy } from "../error/error.ts";
import { INDENT } from "../terminal/index.ts";
import type { CommandEnvironment } from "./context.ts";

/** The exit status of a command that failed other than by its usage, as POSIX utilities exit. */
const FAILURE_STATUS = 1;

/** The exit status of a command misused, as POSIX utilities and Bash's builtins exit. */
const USAGE_STATUS = 2;

/** The exit status of a command needing a person signed in. */
const SIGN_IN_STATUS = 4;

/** The exit status of a program SIGINT stopped: 128 plus the signal's number, 2. */
const INTERRUPTED_STATUS = 130;

/** The failures a person meets often, each telling what to do. */
const DESCRIBED = [
    CliError,
    ObjectError,
    DatabaseError,
    AccessError,
    AccountError,
    InstallationError,
];

/** The failures a command solves whatever caused them, by reason: the sentence and the command. */
const SOLUTIONS: Readonly<Record<string, { readonly title: Message; readonly next: string }>> = {
    SESSION_UNAUTHENTICATED: { title: t`You are signed out`, next: "destack login" },
    STORE_FORMAT_UNSUPPORTED: {
        title: t`This computer needs the latest version of Destack`,
        next: "destack self update",
    },
};

/** The sentence for a universe out of reach. */
const UNREACHABLE = t`Cannot reach Destack`;

/** What a person does about a universe out of reach. */
const RECONNECT = t`Check your internet connection.`;

/** A value an error's message quotes. */
const QUOTED = /'([^'\n]+)'/gu;

/** The interrupts of a running command: the first aborts it, a second stops its cleanup. */
export class Interrupt implements Disposable {
    /** Aborted at the first interrupt, with the cancelled command as its reason. */
    readonly signal: AbortSignal;
    /** Resolved at a second interrupt, which stops waiting for cleanup. */
    readonly again: Promise<void>;
    /** The listener of the process's interrupts. */
    readonly #listening: Disposable;

    /** Listen to a process's interrupts until disposed. */
    constructor(process: Pick<CommandEnvironment["process"], "on">) {
        // abort at the first interrupt, resolve the second
        const controller = new AbortController();
        const { promise, resolve } = Promise.withResolvers<void>();
        this.signal = controller.signal;
        this.again = promise;
        this.#listening = process.on("SIGINT", () => {
            if (controller.signal.aborted) {
                resolve();
            } else {
                controller.abort(Interrupt.#cancelled());
            }
        });
    }

    /** Stop a command the interrupt ended, which exits as interrupted. */
    require(): void {
        if (this.signal.aborted) {
            throw Interrupt.#cancelled();
        }
    }

    /** Fail a command the interrupt cancelled. */
    static #cancelled(): Error {
        return CliError.of("COMMAND_CANCELLED", "command was cancelled");
    }

    /** Stop listening. */
    [Symbol.dispose](): void {
        this.#listening[Symbol.dispose]();
    }
}

/** A failure as a sentence for a person, over the cause that a program reads. */
export class SentenceError extends Error {
    /** The sentence, such as "Could not delete Plans". */
    readonly title: Message;
    /** The command that helps, absent where none does. */
    readonly next: string | undefined;
    /** The lines about it, empty for none, absent for the reason of the cause. */
    readonly detail: string | readonly string[] | undefined;

    /** Set the sentence, the command and the detail over the cause. */
    constructor(
        title: Message,
        next: string | undefined,
        cause: unknown,
        detail?: string | readonly string[],
    ) {
        // describe the failure for a log
        super("the command failed", { cause });

        // set the sentence, the command and the detail
        this.title = title;
        this.next = next;
        this.detail = detail;
    }

    /** Report a failure as a sentence, with the command that helps. */
    static async wrap<Result>(
        title: Message,
        next: string | undefined,
        work: () => Promise<Result>,
    ): Promise<Result> {
        try {
            return await work();
        } catch (error) {
            // leave a cancelled command as it is, and say what is wrong with a file
            const cause = Failure.causes(error).find((each) => MachineError.is(each));
            if (CliError.is(error, "COMMAND_CANCELLED") || error instanceof SentenceError) {
                throw error;
            }
            throw new SentenceError(title, cause === undefined ? next : undefined, error);
        }
    }
}

/** A command's failure as the terminal reports it: its code, message and exit status. */
export class CommandFailure {
    /** The failure. */
    readonly error: unknown;
    /** The first failure with a code in the error's cause chain, absent for an uncoded one. */
    readonly cause: Error | undefined;
    /** The call failure the coded cause declares, absent for an uncoded one. */
    readonly failure: Failure | undefined;

    /** Read a failure and its first coded cause. */
    constructor(error: unknown) {
        // find the first failure with a code, which the HTTP client wraps
        this.error = error;
        this.cause = Failure.causes(error).find((cause) => Failure.find(cause) !== undefined);
        this.failure = Failure.find(this.cause);
    }

    /** Read the code the failure reports in the call error vocabulary. */
    get code(): string {
        return this.failure?.code ?? "INTERNAL_SERVER_ERROR";
    }

    /** Read the cause of another package's failure, such as @destack/object OBJECT_NOT_FOUND. */
    get reason(): string | undefined {
        const { failure } = this;

        return failure === undefined || CliError.is(this.cause)
            ? undefined
            : `${failure.domain} ${failure.reason}`;
    }

    /** Read the message of the coded failure, else of the failure itself. */
    get message(): string {
        // list what a value breaks in words, not as the issues' JSON
        const failure = this.cause ?? this.error;
        if (failure instanceof schema.Error) {
            return failure.issues.map((issue) => issue.message).join(", ");
        }

        return failure instanceof Error ? failure.message : String(failure);
    }

    /** Read the messages of the failures that caused the reported one, outermost first. */
    get causes(): string[] {
        // walk the cause chain below the reported failure
        const causes: string[] = [];
        const reported = this.cause ?? this.error;
        let cause = reported instanceof Error ? reported.cause : undefined;
        while (cause !== undefined) {
            causes.push(cause instanceof Error ? cause.message : JSON.stringify(cause));
            cause = cause instanceof Error ? cause.cause : undefined;
        }

        return causes;
    }

    /** Read the trace a service captured its internal failure in. */
    get trace(): string | undefined {
        const traced = schema
            .looseObject({ traceId: schema.string() })
            .safeParse(this.failure?.data);

        return traced.success ? traced.data.traceId : undefined;
    }

    /** Read the exit status: misuse, a missing sign-in, an interrupt, or any other failure. */
    get status(): number {
        // exit as interrupted
        if (CliError.is(this.error, "COMMAND_CANCELLED")) {
            return INTERRUPTED_STATUS;
        }
        // exit as misused, such as without a space to act in
        else if (
            CliError.is(this.cause, "USAGE_INVALID") ||
            CliError.is(this.cause, "ARGUMENT_INVALID") ||
            CliError.is(this.cause, "COMMAND_NOT_FOUND") ||
            CliError.is(this.cause, "SPACE_REQUIRED")
        ) {
            return USAGE_STATUS;
        }
        // exit as a command needing a sign-in, refused locally or by a service
        else if (
            CliError.is(this.cause, "SIGN_IN_UNAUTHENTICATED") ||
            this.failure?.code === "UNAUTHORIZED"
        ) {
            return SIGN_IN_STATUS;
        }
        // exit as any other failure
        else {
            return FAILURE_STATUS;
        }
    }

    /** Report the failure, quietly for an interrupt, and return its exit status. */
    async report(json: boolean, terminal: Terminal): Promise<number> {
        if (!CliError.is(this.error, "COMMAND_CANCELLED")) {
            const { reason, trace, failure } = this;
            const unreadable =
                failure === undefined ? undefined : PermissionReference.unreadable(failure);
            const reported = {
                code: this.code,
                ...(reason === undefined ? {} : { reason }),
                message: this.message,
                causes: this.causes,
            };
            const ask =
                unreadable === undefined
                    ? undefined
                    : `destack access-request new --object ${unreadable.id}`;
            const { next = ask } = this;

            // write each value under its word for a program
            const words = [
                `error  ${reported.message}`,
                ...(reason === undefined ? [] : [`reason  ${reason}`]),
                ...reported.causes.map((cause) => `cause  ${cause}`),
                ...(trace === undefined ? [] : [`trace  ${trace}`]),
                ...(next === undefined ? [] : [`next  ${next}`]),
            ];
            const lines = terminal.isTerminal ? this.draw(terminal, next) : words;
            const answered = next === undefined ? reported : { ...reported, next };
            await terminal.printDiagnostic(
                json ? JSON.stringify({ error: answered }) : lines.join("\n"),
            );
        }

        return this.status;
    }

    /** Read the command the failure asks a person to run next. */
    get next(): string | undefined {
        const { data } = schema.looseObject(Remedy.shape).safeParse(this.failure?.data);

        return data?.next ?? this.solution?.next;
    }

    /** The sentence and the command that solve it whatever caused it, absent for most failures. */
    get solution(): { readonly title: Message; readonly next: string } | undefined {
        return SOLUTIONS[this.failure?.reason ?? ""];
    }

    /** Whether a connection failed or took too long, and no service answered. */
    get isUnreachable(): boolean {
        return Failure.causes(this.error).some(
            (cause) =>
                Failure.isUnavailable(cause) ||
                SyncError.is(cause, "CONNECTION_UNAVAILABLE") ||
                (cause instanceof DOMException && cause.name === "TimeoutError"),
        );
    }

    /** Read what a person can do about the failure in words, as its family declares. */
    get description(): Message | undefined {
        // read the description
        const { failure } = this;
        const declared =
            failure === undefined
                ? undefined
                : DESCRIBED.map((family) => family.description(failure)).find(
                      (description) => description !== undefined,
                  );

        // fill in the failure's data
        const data = schema.jsonObject().safeParse(failure?.data).data ?? {};

        return declared === undefined ? undefined : { ...Message.parse(declared), values: data };
    }

    /** Draw the failure as a sentence, over what a person can do about it. */
    draw(terminal: Terminal, next: string | undefined = this.next): string[] {
        // tell what to do in words only without a command that does it
        const { trace, description, error } = this;
        const { isUnreachable } = this;
        const own = error instanceof SentenceError ? error : undefined;
        const isOwn = CliError.is(this.cause) && description !== undefined;
        const hasReason = !isOwn && next === undefined && description !== undefined;
        const reason =
            description === undefined || isOwn
                ? sentenceOf(this.message, terminal)
                : terminal.sentence(description);

        // tell a person offline what it is, not which address failed
        const step = own?.next ?? next;
        if (isUnreachable && (own !== undefined || !isOwn)) {
            const sentences = [own === undefined ? [] : [UNREACHABLE], [RECONNECT]].flat();

            return [
                terminal.line("failed", own?.title ?? UNREACHABLE),
                `${INDENT}${sentences.map((each) => terminal.sentence(each)).join(". ")}`,
            ];
        }

        // tell only the solution where a command solves it
        const { solution } = this;
        if (solution !== undefined && own === undefined) {
            return [terminal.line("failed", solution.title), terminal.next(solution.next)];
        }

        // write the reason and its other causes below the sentence
        const lines = [
            ...(hasReason || own !== undefined ? [own?.detail ?? reason].flat() : []),
            ...(isOwn ? [] : this.causes)
                .filter((cause) => cause !== this.message)
                .map((cause) => sentenceOf(cause, terminal)),
            ...(trace === undefined ? [] : [terminal.style("dim", `Trace ${trace}`)]),
        ];

        return [
            terminal.line(
                "failed",
                own?.title ?? (isOwn ? description : sentenceOf(this.message, terminal)),
            ),
            ...lines.filter((line) => line !== "").map((line) => `${INDENT}${line}`),
            ...(step === undefined ? [] : [terminal.next(step)]),
        ];
    }
}

/** Write an error's message as a sentence, its quoted values bold where bold shows. */
function sentenceOf(message: string, { localization, isBold, style }: Terminal): string {
    const quoted = message.replaceAll(QUOTED, (_, value: string) =>
        isBold ? style("bold", value) : `\u201c${value}\u201d`,
    );

    return localization.capitalize(quoted);
}
