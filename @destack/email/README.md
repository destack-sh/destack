# @destack/email

Send email over SMTP or Amazon SES, or print it on machines without a provider.

## Overview

`@destack/email` is the email of a package, like Nodemailer with the transport its installation binds.
You declare mail, and send it through SMTP, Amazon SES or a printer.

1. **Mail**: declare mail with `defineMail`, and write each email as a `Mail`.
2. **Letterheads**: put what an email says between the header and the footer of its sender with `Letterhead`.
3. **Transports**: send a `Mail` with `SmtpTransport`, `SesTransport`, `PrintTransport` or `TestMailTransport`.
4. **Senders**: open the transport of a deployment's `MailSender` setting.

For example, this is how you declare the mail, then send an email from your package's server.

```ts
import { t } from "@destack/locale";
import { defineMail } from "@destack/email";
import { defineMount, definePackage } from "@destack/object";
import { defineServer } from "@destack/object/server";

// declare the mail and a contact form's mount
const outbound = defineMail({ name: "outbound" });
const contact = defineMount({ name: "contact", path: "/contact" });
const site = definePackage({
    title: t`Site`,
    description: t`Show a site's pages.`,
    icon: "globe",
    color: "blue",
    resources: [outbound],
    mounts: [contact],
});

export default defineServer(site, (context) => {
    // read the bound transport
    const mail = context.resources.get(outbound);

    return {
        mounts: {
            contact: async (request) => {
                // send the form's text as one email
                const text = await request.text();
                const key = crypto.randomUUID();
                await mail.send({
                    to: "hello@example.com",
                    subject: "Contact",
                    text,
                    key,
                    date: Date.now(),
                });

                return new Response(null, { status: 204 });
            },
        },
    };
});
```

## Reference

### Mail

A `Mail` is one email to one address, which your server sends through the transport of its declared mail.

```ts
import type { Mail } from "@destack/email";

// a welcome email, the same message when sent again
export const welcome: Mail = {
    to: "ada@example.com",
    subject: "Welcome",
    text: "Your space is ready.",
    key: "welcome-ada",
    date: Date.UTC(2026, 11, 3),
};
```

`key` makes the `Message-ID` the same when you send an email again.

```ts excerpt src/transport/mail.ts
const mail = schema.object({
    /** The address. */
    to: schema.email(),
    /** The title of the sender, shown before the mailbox's name, absent for the mailbox alone. */
    sender: schema.string().min(1).max(SENDER_LENGTH).exactOptional(),
    /** The address where a mail program stops the sender's emails (RFC 8058), absent for none. */
    stop: schema.url().exactOptional(),
    /** The subject. */
    subject: schema.string().min(1).max(SUBJECT_LENGTH),
    /** The plain text body. */
    text: schema.string().max(BODY_LENGTH),
    /** The HTML body, absent for plain text only. */
    html: schema.string().max(BODY_LENGTH).exactOptional(),
    /** The key the Message-ID digests, so an email sent again has the same Message-ID. */
    key: schema.string().min(1).max(KEY_LENGTH),
    /** The origination time in the Date header, in milliseconds since the epoch. */
    date: schema.number().int(),
});
```

### Letterheads

A `Letterhead` writes the header and the footer of a sender around a `MailContent`, with a link to the sender's page or to the page that stops the sender's emails.
`Letterhead.wrap` refuses HTML that the parts of `@destack/ui/email` do not write with a `MailError`.

```ts
import { Letterhead, type MailContent } from "@destack/email/letterhead";

/** Put an email of a space on the space's letterhead. */
export function write(content: MailContent, stop: URL) {
    const letterhead = new Letterhead({
        title: "Weber Bikes",
        footer: { kind: "stop", url: stop },
    });

    return letterhead.wrap(content);
}
```

### Transports

The installation binds a `MailTransport` to declared mail, or you create one yourself.
`MailTransport.send` rejects with a `MailError` when the provider refuses the email.

```ts excerpt src/transport/mail.ts
export interface MailTransport {
    /** Send one email, resolving once sent and rejecting with a `MailError` on a refusal. */
    readonly send: (mail: Mail) => Promise<void>;
}
```

Each transport writes the email as a `MimeMessage` with `Mail.compose`, with the HTML as an alternative to the text.

| Transport                             | Entry                  | What it does                                                         |
| ------------------------------------- | ---------------------- | -------------------------------------------------------------------- |
| `new SmtpTransport(client, { from })` | `@destack/email/smtp`  | submits each email through an `SmtpClient`                           |
| `new SesTransport(client, { from })`  | `@destack/email/ses`   | sends each email through an `SesClient`                              |
| `new PrintTransport(print)`           | `@destack/email/print` | writes the address, subject and text of each email                   |
| `new TestMailTransport(answers)`      | `@destack/email/test`  | stores each email in `sent`, and refuses an email with a `MailError` |

#### SmtpClient

`SmtpTransport` submits through an `SmtpClient`, which opens one SMTP session per email.
`from` is a mailbox, such as `Destack <notices@destack.app>`, and a malformed mailbox throws.

```ts
import { BunEnvironment } from "@destack/environment/bun";
import { SmtpClient, SmtpTransport } from "@destack/email/smtp";

// submit to the server with STARTTLS and PLAIN
const client = new SmtpClient({
    host: "smtp.example.com",
    port: 587,
    secureTransport: "starttls",
    authentication: { kind: "plain", username: "notices", password: "secret" },
    helo: "destack.app",
    environment: BunEnvironment.system,
});

// send one email from the notices mailbox
const smtp = new SmtpTransport(client, { from: "Destack <notices@destack.app>" });
await smtp.send({
    to: "ada@example.com",
    subject: "Welcome",
    text: "Hello Ada",
    key: "welcome-ada",
    date: Date.UTC(2026, 10, 12),
});
```

`SmtpClient` waits for each step as long as RFC 5321 allows, such as 10 minutes for the reply to the final dot.

```ts excerpt src/smtp/client.ts
export interface SmtpOptions {
    /** The server's host name or IP address. */
    readonly host: string;
    /** The server's port, such as 465 for implicit TLS or 587 for STARTTLS. */
    readonly port: number;
    /** How the session protects its bytes: TLS at once, STARTTLS, or plain text on loopback. */
    readonly secureTransport: SecureTransport;
    /** How the session authenticates. */
    readonly authentication: Authentication;
    /** The client's host name or address literal, which EHLO sends. */
    readonly helo: string;
    /** The network the client dials and the clock its timeouts run on. */
    readonly environment: Environment;
}
```

`authentication` sets how the session signs in, and `secureTransport: "off"` works **only on loopback**.

| `authentication`                        | What it sends                                                      |
| --------------------------------------- | ------------------------------------------------------------------ |
| `{ kind: "plain", username, password }` | RFC 4616 PLAIN                                                     |
| `{ kind: "xoauth2", username, token }`  | XOAUTH2, with the bearer token of `token`, called once per session |
| `{ kind: "none" }`                      | nothing                                                            |

#### SesClient

`SesTransport` sends through an `SesClient`, which signs each request with AWS Signature Version 4.
A send stops after 15 seconds.

```ts
import type { AwsCredentials } from "@destack/identity/aws";
import { SesClient, SesTransport } from "@destack/email/ses";

declare const credentials: () => Promise<AwsCredentials>;

// send from the notices mailbox through SES in Frankfurt
export const ses = new SesTransport(
    new SesClient({
        region: "eu-central-1",
        endpoint: SesClient.endpoint("eu-central-1"),
        credentials,
        environment: BunEnvironment.system,
    }),
    { from: "Destack <notices@destack.app>" },
);
```

`SesClient` calls `credentials` once per send, so temporary credentials stay current.

```ts excerpt src/ses/client.ts
export interface SesOptions {
    /** The AWS region requests are signed for, such as eu-central-1. */
    readonly region: string;
    /** The SESv2 origin: the region's (`SesClient.endpoint`), or a local inbox in development. */
    readonly endpoint: string;
    /** The signing credentials, asked once per send so temporary ones refresh. */
    readonly credentials: () => Promise<AwsCredentials>;
    /** The configuration set whose event destinations and suppression apply. */
    readonly configurationSet?: string;
    /** The network sends go through, the clock their timeouts run on, and the signing WebCrypto. */
    readonly environment: Pick<Environment, "clock" | "crypto" | "network" | "telemetry">;
}
```

### Senders

A deployment sets where the mail goes with a `MailSender`, and `MailSender.transport` opens the transport of that sender.

```ts
import { BunEnvironment } from "@destack/environment/bun";
import type { AwsCredentials } from "@destack/identity/aws";
import type { MailTransport } from "@destack/email";
import { MailSender } from "@destack/email/sender";

/** Open the transport a deployment's mail setting describes. */
export function openTransport(
    setting: string,
    credentials: () => Promise<AwsCredentials>,
): MailTransport {
    // read the sender from the setting's JSON
    const sender = MailSender.parse(JSON.parse(setting));

    // open SES with the credentials, or print to the log
    return MailSender.transport(sender, {
        credentials,
        print: (text) => console.log(text),
        environment: BunEnvironment.system,
    });
}
```

`MailSender.transport` opens one transport for each kind, and `mailConnector` binds declared mail to the transport.

| `MailSender`                    | Transport                                               |
| ------------------------------- | ------------------------------------------------------- |
| `{ kind: "ses", region, from }` | an `SesTransport`, signed with the `credentials` option |
| `{ kind: "print" }`             | a `PrintTransport`, writing to the `print` option       |

## Examples

### Test a refused email

`TestMailTransport` refuses an email when its scripted answer is a `MailError`, and sends the rest.

```ts
import { MailError } from "@destack/email";
import { TestMailTransport } from "@destack/email/test";
import { expect, test } from "@destack/test";

test("send the welcome email once the provider accepts it again", async () => {
    // refuse the first email, and send the second
    const unreachable = MailError.of("PROVIDER_UNREACHABLE", "provider is unreachable");
    const transport = new TestMailTransport([unreachable, "sent"]);
    const mail = { to: "ada@example.com", subject: "Hi", text: "Hi", key: "1", date: 0 };

    // send twice, the first send failing
    await expect(transport.send(mail)).rejects.toBe(unreachable);
    await transport.send(mail);

    expect(transport.sent).toEqual([mail, mail]);
});
```

## Comparison

### Nodemailer

Transports follow Nodemailer's: one `send` over SMTP, SES or a printer.
A `Mail` goes to one address, and its `key` sets the `Message-ID`, so a retry sends the same `Message-ID`.

| Nodemailer                         | `@destack/email`                      | Difference                  |
| ---------------------------------- | ------------------------------------- | --------------------------- |
| `createTransport(options)`         | `new SmtpTransport(client, { from })` | one sender per transport    |
| `transporter.sendMail(message)`    | `transport.send(mail)`                |                             |
| `messageId`                        | `key`                                 |                             |
| `auth`                             | `authentication`                      |                             |
| `secure`, `requireTLS`             | `secureTransport`                     | plain text only to loopback |
| SES transport                      | `SesTransport`                        | without the AWS SDK         |
| `jsonTransport`, `streamTransport` | `PrintTransport`                      |                             |
