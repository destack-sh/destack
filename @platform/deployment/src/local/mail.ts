import { join } from "node:path";
import type { Clock, FileSystem } from "@destack/environment";

/** How long a sign-in waits for the universe to print its code: a sign-in mail's send. */
const PRINT_MILLISECONDS = 30_000;

/** How often a sign-in looks for the printed code. */
const POLL_MILLISECONDS = 100;

/** The line of a printed sign-in mail with its code, as `AccountMail.code` writes it. */
const CODE_LINE = /Your Destack sign-in code is (\w+)\./u;

/** The file below a local universe's directory its printed mail is kept in, as a local outbox. */
const MAIL_FILE = "mail.txt";

/** The mail a local universe prints, kept in its outbox, which sign-ins read codes from. */
export class PrintedMail {
    /** The outbox file. */
    readonly path: string;
    /** The files the outbox is written and read through. */
    readonly #files: FileSystem;
    /** The last line's write, which the next one follows, keeping the lines in order. */
    #written: Promise<void> = Promise.resolve();

    /** Keep a local universe's mail in the outbox below its directory. */
    constructor(directory: string, files: FileSystem) {
        this.path = join(directory, MAIL_FILE);
        this.#files = files;
    }

    /** Keep a printed line after the lines before it. */
    push(line: string): Promise<void> {
        const written = this.#written.then(() =>
            this.#files.writeTextFile(this.path, `${line}\n`, { append: true }),
        );
        this.#written = written;

        return written;
    }

    /** Read the lines printed so far, none before the first. */
    async lines(): Promise<readonly string[]> {
        const isKept = await this.#files.exists(this.path);

        return isKept ? (await this.#files.readTextFile(this.path)).split("\n") : [];
    }

    /** Read the sign-in code printed after a line, waiting until the universe prints one. */
    async code(after: number, clock: Pick<Clock, "now" | "sleep">): Promise<string> {
        // read each line printed since, until the code's line or the deadline
        const deadline = clock.now() + PRINT_MILLISECONDS;
        let read = after;
        for (;;) {
            // take the code of a printed line
            const lines = await this.lines();
            const code = lines
                .slice(read)
                .map((line) => CODE_LINE.exec(line)?.[1])
                .find((found) => found !== undefined);
            read = lines.length;
            if (code !== undefined) {
                return code;
            }
            // refuse once the deadline passed, else look again
            else if (clock.now() >= deadline) {
                throw new Error("the universe printed no sign-in code");
            } else {
                await clock.sleep(POLL_MILLISECONDS);
            }
        }
    }
}
