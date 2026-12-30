import { TelemetryScope } from "@destack/telemetry";
import { Mail, type MailTransport } from "../transport/index.ts";
import { Mailbox } from "../mime/index.ts";
import type { SesClient } from "./client.ts";

/** Send email through Amazon SES from one sender. */
export class SesTransport implements MailTransport {
    /** The SES client. */
    readonly client: SesClient;
    /** The sender's mailbox, such as `Destack <notices@destack.app>`. */
    readonly from: string;
    /** The spans and durations of the sends. */
    readonly #scope: TelemetryScope;

    /** Send through a client from a sender's mailbox, refusing a malformed one. */
    constructor(client: SesClient, options: { readonly from: string }) {
        // refuse a malformed mailbox, and instrument on the client's telemetry
        Mailbox.parse(options.from);
        this.client = client;
        this.from = options.from;
        this.#scope = TelemetryScope.of(
            import.meta.destack.package,
            client.options.environment.telemetry,
        );
    }

    /** Compose one email under its key at its date and send it, refusing it as SES refuses it. */
    send(mail: Mail): Promise<void> {
        // send it in a client span, its duration by the transport
        const transport = { "destack.mail.transport": "ses" };

        return this.#scope.span(
            "destack.mail.send",
            transport,
            async () => {
                // compose the message and send it to its one recipient
                const { crypto } = this.client.options.environment;
                const message = await Mail.compose(mail, this.from, crypto);
                await this.client.send([mail.to], message, new Date(mail.date));
            },
            { kind: "client", duration: { attributes: transport } },
        );
    }
}
