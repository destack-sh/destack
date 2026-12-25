import type { Mail, MailTransport } from "../transport/index.ts";

/** Print each email instead of sending it, as a machine on a person's computer prints its mail. */
export class PrintTransport implements MailTransport {
    /** Write one printed email. */
    readonly #print: (text: string) => Promise<void> | void;

    /** Print emails through a writer, such as a process's standard output. */
    constructor(print: (text: string) => Promise<void> | void) {
        this.#print = print;
    }

    /** Print one email's address, subject and plain text body. */
    async send(mail: Mail): Promise<void> {
        await this.#print(PrintTransport.print(mail));
    }

    /** Write an email as printed: a line with its address and subject, then its plain text body. */
    static print(mail: Mail): string {
        return `email to ${mail.to}: ${mail.subject}\n\n${mail.text}\n`;
    }
}
