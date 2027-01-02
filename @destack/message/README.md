# @destack/message

Send messages on a channel, email, push, webhook or a desktop.

## Overview

`@destack/message` is outbound messaging, like Standard Webhooks and Web Push.
You send messages by email, push, webhook and to desktops, and each retries until it is sent or fails.

1. **Channels**: address a `message` to a `Destination`, with its `Content`, encrypted until it is sent.
2. **Guests**: email an address in an object, with the permission `email` of `message`.
3. **Webhooks**: subscribe an `endpoint` to a scope's events, signed as Standard Webhooks.
4. **Sending**: send each message with a `MessageProvider`, recording each `attempt` and its `Outcome`.

For example, this is how you email a person.

```ts
import type messagePackage from "@destack/message/package";
import type { ObjectClient, ObjectsOf } from "@destack/object/client";
import type { Identifier } from "@destack/schema";
import type { ObjectReference } from "@destack/sync";

/** Email a person that an issue was resolved. */
export async function emailResolved(
    client: ObjectClient<ObjectsOf<typeof messagePackage>>,
    issue: ObjectReference,
    person: Identifier<"user">,
) {
    await client.message.create({
        scope: issue.scope,
        to: { channel: "email", user: person },
        source: issue,
        content: {
            channel: "email",
            subject: "Issue resolved",
            text: "Issue 42 is resolved.",
        },
    });
}
```

## Reference

### Channels

Each channel has its destination and its content.
An email goes to the address of the person whose home the scope is, read as it sends, and a push to one of their browsers.

```ts
import type messagePackage from "@destack/message/package";
import type { ObjectClient, ObjectsOf } from "@destack/object/client";
import type { Identifier } from "@destack/schema";
import type { ObjectReference } from "@destack/sync";

/** Push a new comment to a person's browser, replacing an unread one about the same issue. */
export async function pushComment(
    client: ObjectClient<ObjectsOf<typeof messagePackage>>,
    issue: ObjectReference,
    browser: { readonly client: Identifier<"client">; readonly user: Identifier<"user"> },
) {
    await client.message.create({
        scope: issue.scope,
        to: { channel: "push", ...browser },
        source: issue,
        content: {
            channel: "push",
            data: { issue: issue.id, text: "New comment" },
            urgency: "normal",
            ttl: 3600,
            topic: `issue-${issue.id.slice(-8)}`,
        },
    });
}
```

A push's `urgency` is `"very-low"`, `"low"`, `"normal"` or `"high"`, and its `topic` replaces an earlier push (RFC 8030).

| Channel     | `Destination`                                | `Content`                                                                          |
| ----------- | -------------------------------------------- | ---------------------------------------------------------------------------------- |
| `"email"`   | `{ user }`, the owner of the home            | `{ subject, text }`, or a card as `MailCard.write` writes it                       |
| `"email"`   | `{ object, field }`, an address in an object | `{ subject, preview, html, text, locale }`, as `Email.write` writes it             |
| `"push"`    | `{ client, user }`, a browser                | `{ data, urgency, ttl, topic }`, `data` at most 3993 bytes of JSON                 |
| `"webhook"` | `{}`, the endpoint of the source             | `{ type, format: "event", data }`, or `{ type, format: "json" \| "ndjson", data }` |
| `"desktop"` | `{ client }`, a signed-in native client      |                                                                                    |

### Guests

An email to somebody outside the space goes to the address in a field of one of the space's objects, read as it sends.
The sender needs the permission `email` of `message` and `read` of the object, and a space sends at most 100 such emails a day, 3 of them to one address.

```ts
import type messagePackage from "@destack/message/package";
import type { MailContent } from "@destack/email/letterhead";
import type { ObjectClient, ObjectsOf } from "@destack/object/client";
import type { ObjectReference } from "@destack/sync";

/** Email the customer of a booking. */
export async function emailCustomer(
    client: ObjectClient<ObjectsOf<typeof messagePackage>>,
    booking: ObjectReference,
    content: MailContent,
) {
    await client.message.create({
        scope: booking.scope,
        to: { channel: "email", object: booking, field: "email" },
        source: booking,
        content: { channel: "email", ...content },
    });
}
```

### Webhooks

An endpoint receives a scope's member changes as signed events.

```ts
import type messagePackage from "@destack/message/package";
import type { ObjectClient, ObjectsOf } from "@destack/object/client";
import type { ObjectReference } from "@destack/sync";

/** Send a scope's member changes to a team's hook, signed with a vault secret. */
export async function subscribeMembers(
    client: ObjectClient<ObjectsOf<typeof messagePackage>>,
    scope: string,
    secret: ObjectReference,
) {
    await client.endpoint.create({
        scope,
        url: "https://hooks.example.com/destack",
        events: ["member.create", "member.delete"],
        format: "event",
        authentication: { kind: "signature" },
        secret,
    });
}
```

### Sending

The installation sends email through its bound mail, push with VAPID, and webhooks signed as Standard Webhooks.
`Outcome.read` reads each HTTP response, honoring `Retry-After`.

```ts
import { Outcome } from "@destack/message/provider";

/** Read a webhook endpoint's response, honoring its Retry-After header. */
export function outcomeOf(response: Response) {
    return Outcome.read(response, Date.now());
}
```

A deferred message retries eight times, from 5 seconds, doubling up to 15 minutes.

| Response                      | Outcome                                                                                      |
| ----------------------------- | -------------------------------------------------------------------------------------------- |
| a 2xx status                  | `sent`                                                                                       |
| 404 or 410                    | `failed` with `"RECIPIENT_GONE_NOT_FOUND"`                                                   |
| 408, 425, 429 or a 5xx status | `deferred` with `"PROVIDER_UNREACHABLE"`, `"PROVIDER_UNAVAILABLE"` or `"PROVIDER_EXHAUSTED"` |
| any other status              | `failed` with `"MESSAGE_INVALID"`                                                            |

## Examples

### Test an email

`TestMessage` serves a space with scripted mail, webhooks and push.

```ts
import { TestMessage } from "@destack/message/test";
import { expect, test } from "@destack/test";

test("send an email on the first try", async () => {
    // serve the space
    const kit = await TestMessage.open({ mails: ["sent"] });

    // send an email, and read how it went
    const id = await kit.send(
        { channel: "email", user: kit.space.owner.id },
        { channel: "email", subject: "Hello", text: "Hi Dana" },
    );
    const sending = await kit.sending(id);

    expect(sending.status).toBe("sent");
});
```

## Comparison

### Standard Webhooks

Endpoints sign each message like Standard Webhooks, and also send pages as JSON or NDJSON.

| Standard Webhooks                                      | `@destack/message`                                     | Difference                   |
| ------------------------------------------------------ | ------------------------------------------------------ | ---------------------------- |
| `webhook-id`, `webhook-timestamp`, `webhook-signature` | `webhook-id`, `webhook-timestamp`, `webhook-signature` |                              |
| `{ type, timestamp, data }`                            | `format: "event"`                                      | also pages as JSON or NDJSON |
| a 15 second timeout                                    | a 15 second timeout                                    |                              |
| none                                                   | `{ kind: "header", name }`                             | the secret in a header       |

### Web Push

Pushes follow Web Push: RFC 8291 encryption, VAPID, and RFC 8030's headers.

| Web Push                            | `@destack/message`           | Difference                    |
| ----------------------------------- | ---------------------------- | ----------------------------- |
| `aes128gcm` encryption (RFC 8291)   | `aes128gcm` encryption       |                               |
| VAPID (RFC 8292)                    | `serverKey`                  | derived from the installation |
| `TTL`, `Urgency`, `Topic`           | `ttl`, `urgency`, `topic`    | set in the content            |
| 404 and 410 for a gone subscription | `"RECIPIENT_GONE_NOT_FOUND"` | fails the message             |
