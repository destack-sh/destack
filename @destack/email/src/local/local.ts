import type { Clock, FileSystem } from "@destack/environment";
import { PrintTransport } from "../print/index.ts";
import type { Mail, MailTransport } from "../transport/index.ts";

/** How long a sign-in waits for its code: one sign-in mail's send through a slow provider. */
const CODE_TIMEOUT = 30_000;

/** How often a sign-in looks for its code again. */
const CODE_INTERVAL = 100;

/** The first line of a printed email, as `PrintTransport.print` writes it. */
const PRINTED_HEADER = /^email to (\S+): /u;

/** The line of a one-use code, as the account's mail writes it. */
const CODE_LINE = /Your Destack (.+) code is (\S+)\./u;

/** A link in a printed email. */
const LINK = /https?:\/\/\S+/u;

/** Mail printed instead of sent, kept in memory or a file, which sign-ins read their codes from. */
export class LocalTransport implements MailTransport {
    /** Keep printed text after the text before it. */
    readonly #append: (text: string) => Promise<void>;
    /** Read all printed text, empty before the first. */
    readonly #read: () => Promise<string>;
    /** The last write, which the next one follows, keeping the text in order. */
    #written: Promise<void> = Promise.resolve();

    /** Create a transport that keeps its text through two functions. */
    private constructor(append: (text: string) => Promise<void>, read: () => Promise<string>) {
        this.#append = append;
        this.#read = read;
    }

    /** Keep printed mail in memory, as a test's universe does. */
    static memory(): LocalTransport {
        let printed = "";

        return new LocalTransport(
            async (text) => {
                printed += text;
            },
            async () => printed,
        );
    }

    /** Keep printed mail in a file, as a local universe does. */
    static file(path: string, files: FileSystem): LocalTransport {
        return new LocalTransport(
            async (text) => files.writeTextFile(path, text, { append: true }),
            async () => ((await files.exists(path)) ? await files.readTextFile(path) : ""),
        );
    }

    /** Print an email and keep it. */
    async send(mail: Mail): Promise<void> {
        await this.push(PrintTransport.print(mail));
    }

    /** Keep a printed line, such as one a universe's process prints, after the lines before it. */
    push(line: string): Promise<void> {
        // end the line, then write it after the last write
        const text = line.endsWith("\n") ? line : `${line}\n`;
        const written = this.#written.then(async () => this.#append(text));
        this.#written = written;

        return written;
    }

    /** Read the one-use codes mailed so far with what each is for, oldest first. */
    async codes(): Promise<
        { readonly email: string; readonly otp: string; readonly purpose: string }[]
    > {
        return (await this.#mails()).flatMap(({ email, lines }) =>
            lines.flatMap((line) => {
                const [, purpose, otp] = CODE_LINE.exec(line) ?? [];

                return purpose === undefined || otp === undefined ? [] : [{ email, otp, purpose }];
            }),
        );
    }

    /** Read the links mailed so far, oldest first. */
    async links(): Promise<{ readonly email: string; readonly url: string }[]> {
        return (await this.#mails()).flatMap(({ email, lines }) =>
            lines.flatMap((line) => {
                const [url] = LINK.exec(line) ?? [];

                return url === undefined ? [] : [{ email, url }];
            }),
        );
    }

    /** Wait for the next code mailed to an address after some codes it got before. */
    async code(email: string, after: number, clock: Pick<Clock, "now" | "sleep">): Promise<string> {
        // look again until the address got another code, or the time is up
        const deadline = clock.now() + CODE_TIMEOUT;
        for (;;) {
            // take the first code after those it got before
            const codes = (await this.codes()).filter((code) => code.email === email);
            const next = codes[after];
            if (next !== undefined) {
                return next.otp;
            }
            // refuse once the time is up, else look again
            else if (clock.now() >= deadline) {
                throw new Error(`code for '${email}' did not arrive before deadline`);
            } else {
                await clock.sleep(CODE_INTERVAL);
            }
        }
    }

    /** Read the emails printed so far by their address, dropping lines before the first. */
    async #mails(): Promise<{ readonly email: string; readonly lines: string[] }[]> {
        const mails: { readonly email: string; readonly lines: string[] }[] = [];
        for (const line of (await this.#read()).split("\n")) {
            // start an email at its header, else add the line to the last one
            const [, email] = PRINTED_HEADER.exec(line) ?? [];
            if (email !== undefined) {
                mails.push({ email, lines: [] });
            } else {
                mails.at(-1)?.lines.push(line);
            }
        }

        return mails;
    }
}
