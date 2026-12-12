# @destack/notification

Declare notifications, notify recipients, watch objects and deliver them as messages.

## Overview

`@destack/notification` is Apple's User Notifications for packages: declared notifications, per-person inboxes, and settings per package.

1. **Notifications**: declare a kind of notification with `defineNotification`, with its content and actions.
2. **Notices**: send a notice about a source object to recipients or an audience, stored as `notice` and `announcement` rows.
3. **Inboxes**: read a person's `notification`s in an `Inbox`, alerting by their settings, and mark objects read with `receipt`.
4. **Settings**: decide how notifications alert, per person and per package.
5. **Testing**: serve a space and its people's homes with `TestNotification`.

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

`defineNotification(definition)` declares a notification, and its `call(notice)` builds the call that sends it.
A notification offers a declared action calling a method of the source's type, here with text the person types in the banner.

```ts
import { argument, plural, t } from "@destack/locale";
import { defineNotification } from "@destack/notification/declare";
import { defineAction, defineObject, field, selected } from "@destack/object";
import { schema } from "@destack/schema";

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
    input: { documents: selected(document), text: schema.string().min(1) },
    call: ({ documents, text }) => documents.prepare("reply", { text }),
});

// ask for a review that breaks through quiet hours, answered with a reply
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

A notification declares these fields.

| Field                  | What it declares                                                                                                                   |
| ---------------------- | ---------------------------------------------------------------------------------------------------------------------------------- |
| `name`                 | the name within the package, in camel case                                                                                         |
| `title`, `description` | the label and description in settings                                                                                              |
| `payload`              | the schema of the values its content renders, at most 2 KiB as JSON                                                                |
| `interruption`         | how it alerts: `"passive"` in the summary, `"active"`, `"timeSensitive"` also in quiet hours, or `"critical"` even when turned off |
| `content`              | the `title`, `subtitle` and `body` messages, with payload fields as arguments                                                      |
| `summary`              | the summary line of a thread, with `count` as argument                                                                             |
| `actions`              | the buttons, with the default first                                                                                                |
| `collapse`             | how long later notices join a thread, 15 minutes by default                                                                        |

An action in `actions` has these fields.

| Field            | What it is                                                          |
| ---------------- | ------------------------------------------------------------------- |
| `name`, `title`  | the action's name in camel case, and its button's label             |
| `isDestructive`  | whether it destroys or declines                                     |
| `text`           | the text field it asks for, with its `placeholder` and `button`     |
| `type`, `method` | the package's own object type, and the mutating method it calls     |
| `target`         | the payload field naming the object it calls, the source by default |

### Notices

A notice has a `source`, a `payload`, and `recipients` with a `reason` or an `audience`, such as an object's subscribers.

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

Each recipient gets one `notice`, and an audience one `announcement`.

| Field                  | What it is                                                                                                                |
| ---------------------- | ------------------------------------------------------------------------------------------------------------------------- |
| `source`               | the object it is about, which recipients must be able to read                                                             |
| `payload`              | the values its content renders                                                                                            |
| `recipients`, `reason` | up to 100 principals, and why they hear of it: `"author"`, `"mention"`, `"assigned"`, `"participating"` or `"subscribed"` |
| `audience`, `excluded` | an audience, and the principals it skips besides the caller                                                               |
| `key`                  | the identity a later notice with the same key replaces                                                                    |
| `thread`               | the thread it groups in, the source's identifier by default                                                               |

An `audience` is one of three, and `Subscription.subscribe(source, owner, reason)` builds a subscribing call.

| Audience                                     | Who it reaches                                   |
| -------------------------------------------- | ------------------------------------------------ |
| `{ kind: "subscribers" }`                    | the source's subscribers, each with their reason |
| `{ kind: "members", reason }`                | every member of the space                        |
| `{ kind: "permission", permission, reason }` | the users with a permission on the source        |

A subscription is `subscribed` or `ignored`, and the caller sets their own with `subscription.create({ parent, state })`.

| State        | What it does                                                                     |
| ------------ | -------------------------------------------------------------------------------- |
| `subscribed` | the owner hears of the source's announcements                                    |
| `ignored`    | the owner hears nothing, and authoring or participating does not subscribe again |

`changed` tells an object's subscribers of each session of changes to it, and subscribes the editor.
A type takes it with the `tracked` trait and the notification attachments.

```ts
import { relation } from "@destack/access";
import { t } from "@destack/locale";
import { activity, defineObject, field, tracked } from "@destack/object";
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
    traits: [tracked({ by: "edit", activity, session: { minutes: 1 } })],
});
```

### Inboxes

`new Inbox(rows, receipts, now)` orders notifications latest first, and `Inbox.unread({ space, packageId })` counts unread ones.
A `notification` is a person's state of one notice, unread while the notice occurred after the `receipt` of its object.

```ts
import type { Inbox } from "@destack/notification/client";

/** List the entries neither archived nor snoozed. */
export function active(inbox: Inbox) {
    return inbox.active();
}
```

A `receipt` marks an object read for a person, in their home, and creating it again moves its `readAt` to now.
Deleting the receipt makes the object unread again.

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

A person's settings decide which notifications reach the inbox and how they alert.
A value for one package overrides the person's own.

| Setting            | What it decides                                        | Per package |
| ------------------ | ------------------------------------------------------ | ----------- |
| `allowed`          | whether notifications reach the inbox and alert at all | yes         |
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

### Testing

`TestNotification` serves a space and its people's homes.

```ts
import { TestNotification } from "@destack/notification/test";
import { expect, test } from "@destack/test";

test("start bob with an empty inbox", async () => {
    // serve the space, and make bob a member
    await using notifications = await TestNotification.open();
    await notifications.join("bob");

    // read his inbox
    const inbox = await notifications.inbox("bob");

    expect(inbox.unread()).toBe(0);
});
```

## Conventions

### Copy

Notifications follow the copy conventions of [`@destack/locale`](../locale#copy).
A notification's own texts list it in settings, and its content tells what happened.

| Text             | Shape                      | Write                            |
| ---------------- | -------------------------- | -------------------------------- |
| title            | the kind, as a plural noun | "Mentions"                       |
| description      | when it comes              | "When someone mentions you."     |
| summary          | the count first            | "3 mentions"                     |
| content title    | what happened              | "Ada mentioned you in Groceries" |
| content subtitle | where it happened          | "Tasks"                          |
| content body     | the detail                 | "Can you add oat milk?"          |

## Comparison

### Apple's User Notifications

Interruption levels, focus, scheduled summaries, threads and actions follow Apple's User Notifications.
Only people who may read a notification's source receive it.

| Apple                             | `@destack/notification` | Difference                                                 |
| --------------------------------- | ----------------------- | ---------------------------------------------------------- |
| `UNNotificationInterruptionLevel` | `interruption`          | The same four levels.                                      |
| `UNNotificationCategory`, actions | `actions`               | Each calls a mutating method of the declaring package.     |
| `threadIdentifier`                | `thread`                | Later notices within `collapse` join the first, counted.   |
| Focus, scheduled summary          | `quiet`, `summary`      | Settings of the person, on every channel.                  |
| notification settings per app     | settings per package    | Each kind of notification turns off on its own.            |
| Notification Center               | `Inbox`                 | Lives in the person's home, across every space and device. |

### GitHub notifications

Reasons and subscriptions follow GitHub's notifications.

| GitHub                                                   | `@destack/notification`     | Difference                                               |
| -------------------------------------------------------- | --------------------------- | -------------------------------------------------------- |
| `reason`: `author`, `mention`, `assign`, `subscribed`, … | `reason`                    | Five reasons, `assigned` and `participating` among them. |
| watching a repository or thread                          | `subscription`              | Any object, with its reason.                             |
| mark as read, done, unsubscribe                          | `read`, `archive`, `delete` | Plus `snooze`.                                           |
