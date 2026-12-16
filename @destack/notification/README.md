# @destack/notification

Declare notifications, notify recipients, watch objects and deliver them as messages.

## Overview

`@destack/notification` is notifications for packages, like Apple's User Notifications with an inbox per person.
You declare notifications about objects, each person reads an inbox, and settings decide how each package alerts.

1. **Notifications**: declare a kind of notification with `defineNotification`, with its content and actions.
2. **Notices**: send a notice about a source object to recipients or an audience, stored as `notice` and `announcement` rows.
3. **Inboxes**: read a person's `notification`s in an `Inbox`, and mark objects read with `receipt`.
4. **Settings**: set how notifications alert, per person and per package.

For example, this is how you declare a notification, then notify the people a comment mentions.

```ts
import { argument, plural, t } from "@destack/locale";
import { defineNotification } from "@destack/notification/declare";
import type { MethodCall } from "@destack/object";
import { schema } from "@destack/schema";
import type { ObjectReference, Subject } from "@destack/sync";

// declare the mention notification
export const mention = defineNotification({
    name: "mention",
    title: t`Mentions`,
    description: t`Someone mentions you in a comment.`,
    payload: schema.object({ author: schema.string(), excerpt: schema.string().max(280) }),
    interruption: "active",
    content: { title: t`${argument("author")} mentioned you`, body: t`${argument("excerpt")}` },
    summary: t`${plural(argument("count"), { one: "# mention", other: "# mentions" })}`,
});

/** Notify the people a comment mentions, from the method that posts it. */
export async function notifyMentions(
    call: MethodCall,
    comment: ObjectReference,
    mentioned: readonly Subject[],
    excerpt: string,
) {
    await call.mutate(call.caller, [
        mention.call({
            source: comment,
            recipients: mentioned,
            reason: "mention",
            payload: { author: "Ada", excerpt },
        }),
    ]);
}
```

## Reference

### Notifications

A package declares each kind of notification it sends with `defineNotification`, and the person's settings list each kind by `title`.

```ts
import { argument, plural, t } from "@destack/locale";
import { defineNotification } from "@destack/notification/declare";
import { schema } from "@destack/schema";

// declare the notification of a new comment
export const comment = defineNotification({
    name: "comment",
    title: t`Comments`,
    description: t`Someone comments on your document.`,
    payload: schema.object({ author: schema.string(), excerpt: schema.string().max(280) }),
    interruption: "active",
    content: { title: t`${argument("author")} commented`, body: t`${argument("excerpt")}` },
    summary: t`${plural(argument("count"), { one: "# comment", other: "# comments" })}`,
});
```

Every channel shows the same `content`, and a thread collapses later notices into the first for `collapse` (15 minutes by default).

```ts excerpt src/notification/notification.ts
export interface NotificationDefinition<Payload extends schema.Schema = schema.Schema> {
    /** The name, in camel case. */
    readonly name: string;
    /** The label settings show, such as "Mentions". */
    readonly title: Message;
    /** The description settings show, such as "Someone mentions you". */
    readonly description: Message;
    /** The schema of the values the content renders, at most 2 KiB as JSON. */
    readonly payload: Payload;
    /** How the notification alerts. */
    readonly interruption: InterruptionLevel;
    /** The content every channel shows, its arguments the payload's fields. */
    readonly content: NotificationContentDefinition<PayloadField<Payload>>;
    /** The line summarizing a thread's notifications, its argument the count. */
    readonly summary: Message<"count">;
    /** The actions beside it, the first the default. */
    readonly actions?: readonly NotificationActionDefinition<schema.Infer<Payload>>[];
    /** How long after its first occurrence a notification collapses later ones of its thread. */
    readonly collapse?: Duration;
}
```

`interruption` sets how the notification alerts, from quietest to loudest.

| `interruption`    | How the notification alerts                 |
| ----------------- | ------------------------------------------- |
| `"passive"`       | in the summary only                         |
| `"active"`        | at once                                     |
| `"timeSensitive"` | at once, also in quiet hours                |
| `"critical"`      | at once, even when the person turned it off |

An action calls a mutating method of the declaring package, such as a reply with text the person types in the banner.

```ts
import { defineAction, defineObject, field, selected } from "@destack/object";

// declare documents people reply to
const document = defineObject(
    {
        name: "document",
        plural: "documents",
        title: t`${plural(argument("count"), { one: "Document", other: "Documents" })}`,
        container: "scope",
        fields: { title: field.string() },
        access: { permissions: ["read"] },
    },
    (method) => ({
        reply: method.mutation({
            title: t`Reply`,
            permission: "read",
            input: schema.object({ text: schema.string().min(1) }),
        }),
    }),
);

// reply to a document
export const reply = defineAction({
    name: "document.reply",
    title: t`Reply`,
    icon: "reply",
    input: { documents: selected(document), text: schema.string().min(1) },
    call: ({ documents, text }) => documents.prepare("reply", { text }),
});

// ask for a review that breaks through quiet hours, and takes a reply
export const review = defineNotification({
    name: "review",
    title: t`Review requests`,
    description: t`A document waits for your review.`,
    payload: schema.object({ title: schema.string() }),
    interruption: "timeSensitive",
    content: { title: t`Review requested`, body: t`${argument("title")}` },
    summary: t`${plural(argument("count"), { one: "# review", other: "# reviews" })}`,
    actions: [{ action: reply, text: { placeholder: "Reply", button: "Send" } }],
});
```

`defineNotification` throws for an action without a method, or for a method of another package.

```ts excerpt src/notification/content.ts
export interface NotificationActionDefinition<Payload> {
    /** The declared action, which calls a mutating method of the declaring package. */
    readonly action: Action;
    /** The payload field identifying the object it calls, the source when absent. */
    readonly target?: StringField<Payload>;
    /** The text field it asks for, given to the method as `text`. */
    readonly text?: schema.Infer<typeof NotificationActionText>;
}
```

### Notices

A method sends a notice with the `call` of a notification: about a `source` object, to `recipients` or an `audience`.

```ts
import { argument, plural, t } from "@destack/locale";
import { defineNotification } from "@destack/notification/declare";
import { Subscription } from "@destack/notification/object";
import type { MethodCall } from "@destack/object";
import { schema } from "@destack/schema";
import type { ObjectReference, Subject } from "@destack/sync";

// declare the change notification, replacing earlier ones per document
const change = defineNotification({
    name: "change",
    title: t`Changes`,
    description: t`A document you follow changed.`,
    payload: schema.object({ summary: schema.string() }),
    interruption: "active",
    content: { title: t`Document changed`, body: t`${argument("summary")}` },
    summary: t`${plural(argument("count"), { one: "# change", other: "# changes" })}`,
});

/** Subscribe an assignee to a document, and announce a change to its subscribers. */
export async function assignAndAnnounce(
    call: MethodCall,
    document: ObjectReference,
    assignee: Subject,
) {
    await call.mutate(call.caller, [
        Subscription.subscribe(document, assignee, "assigned"),
        change.call({
            source: document,
            audience: { kind: "subscribers" },
            key: "change",
            payload: { summary: "Renamed" },
        }),
    ]);
}
```

Each recipient receives one `notice` row, and an audience one `announcement` row.

```ts excerpt src/notification/post.ts
export type Post<Payload> = {
    /** The object it is about. */
    readonly source: ObjectReference;
    /** The values the content renders. */
    readonly payload: Payload;
    /** The identity a later post with the same key replaces. */
    readonly key?: string;
    /** The thread, the source's identifier by default. */
    readonly thread?: string;
} & (
    | {
          /** The principals it notifies, at most 100. */
          readonly recipients: readonly Subject[];
          /** Why they receive it. */
          readonly reason: Reason;
      }
    | {
          /** The principals it notifies, and why. */
          readonly audience: Audience;
          /** The principals it skips besides the caller, such as those it told already. */
          readonly excluded?: readonly Subject[];
      }
);
```

An `audience` picks who receives an announcement, and `Subscription.subscribe` builds the call that subscribes a person.

| Audience                                     | Who it notifies                                  |
| -------------------------------------------- | ------------------------------------------------ |
| `{ kind: "subscribers" }`                    | the source's subscribers, each with their reason |
| `{ kind: "members", reason }`                | every member of the space                        |
| `{ kind: "permission", permission, reason }` | the users with a permission on the source        |

A subscription is `subscribed` or `ignored`, and the caller sets their own with `subscription.create({ parent, state })`.

| State        | What it does                                                                     |
| ------------ | -------------------------------------------------------------------------------- |
| `subscribed` | the owner hears of the source's announcements                                    |
| `ignored`    | the owner hears nothing, and authoring or participating does not subscribe again |

`changed` notifies an object's subscribers about each session of changes, and subscribes the editor.
A type takes `changed` with the `tracked` trait and the notification attachments.

```ts
import { relation } from "@destack/access";
import { defineObject, field, revision, tracked } from "@destack/object";
import { announcement, notice, subscription } from "@destack/notification/object";

export const draft = defineObject({
    name: "draft",
    plural: "drafts",
    title: t`Draft`,
    fields: { owner: field.subject().caller() },
    access: { permissions: { read: relation("owner"), edit: relation("owner") } },
    attachments: [
        notice.attach({ by: "read" }),
        announcement.attach({ by: "read" }),
        subscription.attach({ by: "read" }),
    ],
    traits: [tracked({ by: "edit", revision, session: { minutes: 1 } })],
});
```

### Inboxes

A person reads notifications in an `Inbox`, latest first, and `Inbox.unread` counts the unread ones per space or package.

```ts
import type { Inbox } from "@destack/notification/client";

/** List the entries neither archived nor snoozed. */
export function active(inbox: Inbox) {
    return inbox.active();
}
```

A `notification` is unread while its notice occurred after the `receipt` of its object.
`receipt.create` marks an object read in the person's home, and deleting the receipt makes the object unread again.

```ts
import type { ObjectClient, ObjectsOf } from "@destack/object/client";
import type notificationPackage from "@destack/notification/package";
import type { ObjectReference } from "@destack/sync";

/** Mark a task read in the person's home. */
export async function read(
    home: ObjectClient<ObjectsOf<typeof notificationPackage>>,
    task: ObjectReference,
) {
    await home.receipt.create({ object: task });
}
```

### Settings

A person's settings decide which notifications go to the inbox and how they alert; a value for one package overrides the person's own.

| Setting            | What it decides                                        | Per package |
| ------------------ | ------------------------------------------------------ | ----------- |
| `allowed`          | whether notifications go to the inbox and alert at all | yes         |
| `delivery`         | `"immediate"`, or `"summary"` in the scheduled summary | yes         |
| `timeSensitive`    | whether time-sensitive ones alert during quiet hours   | yes         |
| `quiet.allowed`    | whether they alert during quiet hours                  | yes         |
| `off`              | the kinds of notification turned off                   | no          |
| `quiet.hours`      | the hours when notifications wait in the inbox         | no          |
| `summary.times`    | the times of day the summary goes out                  | no          |
| `summary.channels` | the other channels the summary goes out on             | no          |
| `email`            | when to email an unread notification                   | no          |
| `banners`          | whether this device shows banners                      | no          |

`delivery.write` sends a package's notifications to the summary.

```ts
import { delivery } from "@destack/notification/setting";
import type { PackageId } from "@destack/package";

/** Send a package's notifications to the summary. */
export function summarize(packageId: PackageId) {
    return delivery.write("summary", { package: packageId });
}
```

## Examples

### Test an empty inbox

`TestNotification` serves a space and its people's homes.

```ts
import { TestNotification } from "@destack/notification/test";
import { expect, test } from "@destack/test";

test("start bob with an empty inbox", async () => {
    // serve the space, and make bob a member
    await using notifications = await TestNotification.open();
    await notifications.join("bob");

    // read bob's inbox
    const inbox = await notifications.inbox("bob");

    expect(inbox.unread()).toBe(0);
});
```

## Conventions

### Copy

Notifications follow the copy conventions of [`@destack/locale`](../locale#copy).
A notification's texts list it in settings, and its content describes what happened.

| Text             | Shape                      | Write                            |
| ---------------- | -------------------------- | -------------------------------- |
| title            | the kind, as a plural noun | "Mentions"                       |
| description      | when it comes              | "Someone mentions you."          |
| summary          | the count first            | "3 mentions"                     |
| content title    | what happened              | "Ada mentioned you in Groceries" |
| content subtitle | where it happened          | "Tasks"                          |
| content body     | the detail                 | "Can you add oat milk?"          |

## Comparison

### Apple's User Notifications

Interruption levels, focus, scheduled summaries, threads and actions follow Apple's User Notifications.
A notification goes only to people who may read its source, and its actions call methods of the declaring package.

| Apple                             | `@destack/notification` | Difference                                |
| --------------------------------- | ----------------------- | ----------------------------------------- |
| `UNNotificationInterruptionLevel` | `interruption`          |                                           |
| `UNNotificationCategory`          | `actions`               |                                           |
| `threadIdentifier`                | `thread`                | collapses later notices within `collapse` |
| Focus                             | `quiet`                 |                                           |
| scheduled summary                 | `summary`               |                                           |
| notification settings per app     | settings per package    | each kind turns off on its own            |
| Notification Center               | `Inbox`                 | one per person, across spaces and devices |

### GitHub notifications

Reasons and subscriptions follow GitHub's notifications.
A person subscribes to any object, not only to a repository or a thread.

| GitHub                          | `@destack/notification`     | Difference                                                       |
| ------------------------------- | --------------------------- | ---------------------------------------------------------------- |
| `reason`                        | `reason`                    | `author`, `mention`, `assigned`, `participating` or `subscribed` |
| watching                        | `subscription`              |                                                                  |
| mark as read, done, unsubscribe | `read`, `archive`, `delete` |                                                                  |
| none                            | `snooze`                    |                                                                  |
