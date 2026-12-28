import type { Environment } from "@destack/environment";
import type { MailTransport } from "@destack/email/transport";
import type { AccountMail, SecurityNotice, SignInCode } from "../authentication/index.ts";

/** The emails of an account in a test, in few words. */
export class TestAccountMail implements AccountMail {
    /** The transport the test reads. */
    readonly #transport: MailTransport;
    /** The clock of the emails. */
    readonly #environment: Pick<Environment, "clock">;

    /** Mail over a transport. */
    constructor(transport: MailTransport, environment: Pick<Environment, "clock">) {
        this.#transport = transport;
        this.#environment = environment;
    }

    /** Mail a sign-in code with its link. */
    async signIn({ address, code, link }: SignInCode): Promise<void> {
        await this.#send(address, "Sign in", `${code}\n${link.href}`, code);
    }

    /** Mail a change to how a person signs in. */
    async security({ address, id, kind, title, link }: SecurityNotice): Promise<void> {
        await this.#send(
            address,
            kind,
            [kind, title, link.href].filter((line) => line !== null).join("\n"),
            id,
        );
    }

    /** Send an email under its key. */
    async #send(to: string, subject: string, text: string, key: string): Promise<void> {
        const date = this.#environment.clock.now();
        await this.#transport.send({ to, subject, text, key, date });
    }
}
