# @destack/notification

Declare notifications, notify recipients, watch objects and deliver them as messages.

## Overview

`@destack/notification` is notifications for packages, like Apple's User Notifications with an inbox per person.
You declare rules over the revisions of your objects, each person reads an inbox, and settings decide how each package alerts.

1. **Notifications**: declare a kind of notification with `defineNotification`, with its rule, content and actions.
2. **Notices**: the engine notifies each rule's audience of a revision, as one `notice` per person.
3. **Reminders**: remind a person before a `timed` object starts, with a `reminder` on it.
4. **Inboxes**: read a person's `notification`s in an `Inbox`, read against their `@destack/object` `receipt`s.
5. **Banners**: show a notification on a device as a `Banner`.
6. **Settings**: set how notifications alert, per person and per package.

For example, this is how you notify the person a task's assignee field names.

```ts
import { relation } from "@destack/access";
import { argument, plural, t } from "@destack/locale";
import { defineNotification } from "@destack/notification/declare";
import { defineObject, field, tracked } from "@destack/object";

// declare tracked tasks
const task = defineObject({
    name: "task",
    plural: "tasks",
    title: t`Task`,
    fields: { owner: field.subject().caller(), assignee: field.subject().optional() },
    access: { permissions: { read: relation("owner"), edit: relation("owner") } },
    traits: [tracked({ by: "edit" })],
});

// notify the assignee whenever the field names someone new
export const assigned = defineNotification({
    name: "assigned",
    title: t`Assignments`,
    description: t`Someone assigns you a task.`,
    icon: "user-plus",
    interruption: "active",
    content: { title: t`Assigned to you` },
    summary: t`${plural(argument("count"), { one: "# assignment", other: "# assignments" })}`,
    on: {
        object: task,
        when: { field: "assignee" },
        audience: { kind: "field", field: "assignee", reason: "assigned" },
    },
});
```

## Reference

### Notifications

A package declares each kind of notification with `defineNotification`, and the person's settings list each kind by `title`.
Every channel shows the object, what happened to it (`content`) and the words, and a thread collapses later notices into the first for `collapse` (15 minutes by default).

```ts excerpt src/notification/notification.ts
export interface NotificationDefinition<
    Object extends ObjectType = ObjectType,
    Rows extends ObjectType = ObjectType,
    Parent extends ObjectType = ObjectType,
> {
    /** The name, in camel case. */
    readonly name: string;
    /** The label settings show, such as "Mentions". */
    readonly title: Message;
    /** The description settings show, such as "Someone mentions you". */
    readonly description: Message;
    /** The icon of what happened, such as an at sign for a mention. */
    readonly icon: IconName;
    /** How the notification alerts. */
    readonly interruption: InterruptionLevel;
    /** The content every channel shows. */
    readonly content: NotificationContentDefinition;
    /** The line summarizing a thread's notifications, its argument the count. */
    readonly summary: Message<"count">;
    /** The actions beside it, the first the default. */
    readonly actions?: readonly NotificationActionDefinition[];
    /** How long after its first occurrence a notification collapses later ones of its thread. */
    readonly collapse?: Duration;
    /** The rule sending it once something happened, instead of a state. */
    readonly on?: NotificationRuleDefinition<Object>;
    /** The state it tells of while it lasts, instead of a rule. */
    readonly while?: NotificationStateDefinition<Object, Rows, Parent>;
}
```

`interruption` sets how the notification alerts, from quietest to loudest.

| `interruption`    | How the notification alerts                 |
| ----------------- | ------------------------------------------- |
| `"passive"`       | in the summary only                         |
| `"active"`        | at once                                     |
| `"timeSensitive"` | at once, also in quiet hours                |
| `"critical"`      | at once, even when the person turned it off |

#### Rules

A rule names the object type, the change it follows and the people it notifies.
`defineNotification` throws for a type without the `tracked` trait, or for a field the type lacks.

```ts excerpt src/notification/notification.ts
export interface NotificationRuleDefinition<Object extends ObjectType = ObjectType> {
    /** The object type, or any tracked type. */
    readonly object: Object | "any";
    /** The changes it follows. */
    readonly when:
        | "create"
        | "update"
        | "grant"
        | "change"
        | { readonly field: keyof InstanceOf<Object> & string; readonly is?: JsonValue };
    /** Who it notifies. */
    readonly audience:
        | {
              readonly kind: "subscribers";
              readonly level: "participating" | "all";
              readonly via: readonly ((keyof InstanceOf<Object> & string) | "parent")[];
          }
        | {
              readonly kind: "field";
              readonly field: keyof InstanceOf<Object> & string;
              readonly reason: Reason;
          }
        | {
              readonly kind: "permission";
              readonly permission: string;
              readonly reason: Reason;
          }
        | { readonly kind: "mentioned" }
        | { readonly kind: "shared" };
}
```

A field rule holds when the field changes to a value, or to the value `is` names.

| Audience      | Who it notifies                                                                    |
| ------------- | ---------------------------------------------------------------------------------- |
| `subscribers` | the subscribers of the source, its `via` objects and their parents                 |
| `field`       | the person a subject field names, subscribed for `reason`                          |
| `permission`  | every user with a permission on the source, such as `read`                         |
| `mentioned`   | the people and agents the source's texts start to mention, subscribed as `mention` |
| `shared`      | the person a grant shares the source with, subscribed as `share`                   |

#### States

A notification tells either that something happened, with `on`, or that something is so now, with `while`.
The engine posts a state's notice once the state starts, updates it as the state changes and withdraws it once the state ends.

```ts excerpt src/notification/notification.ts
export interface NotificationStateDefinition<
    Object extends ObjectType = ObjectType,
    Rows extends ObjectType = ObjectType,
    Parent extends ObjectType = ObjectType,
> {
    /** The type of the objects it tells of, or any type. */
    readonly object: Object | "any";
    /** The condition an object meets, which may compare its times to `now`. */
    readonly where?: TableCondition<Object["table"]>;
    /** The one object inside a scope that has its notices, the object itself when absent. */
    readonly parent?: {
        /** The object's type. */
        readonly object: Parent;
        /** The condition the one object meets. */
        readonly where: TableCondition<Parent["table"]>;
    };
    /** The rows that make the state while any is left, the object alone when absent. */
    readonly rows?: {
        /** The rows' type. */
        readonly object: Rows;
        /** The field referring to the object, the parent by default. */
        readonly by?: keyof InstanceOf<Rows> & string;
        /** The field with an emoji to show in place of the icon, the icon when absent. */
        readonly emoji?: keyof InstanceOf<Rows> & string;
        /** The rows that count, every row when absent. */
        readonly where?: TableCondition<Rows["table"]>;
    };
    /** Who hears of it. */
    readonly audience:
        | { readonly kind: "creator" }
        | {
              readonly kind: "field";
              readonly field: keyof InstanceOf<Object> & string;
              readonly reason: Reason;
          }
        | {
              readonly kind: "permission";
              readonly permission: string;
              readonly reason: Reason;
          }
        | {
              readonly kind: "rows";
              readonly permission: string;
              readonly reason: Reason;
          }
        | {
              readonly kind: "rowField";
              readonly field: keyof InstanceOf<Rows> & string;
              readonly reason: Reason;
          };
}
```

A state's `rows` make it while any of them is left, and its notice counts the people who created them.
A condition may compare a field of the object to `now`, a date in each person's time zone, so the time alone starts or ends the state:

```ts excerpt src/test/notes.ts
export const draftOverdue = defineNotification(
    {
        name: "draftOverdue",
        title: t`Overdue drafts`,
        description: t`A draft assigned to you is overdue.`,
        icon: "clock",
        interruption: "active",
        content: { title: write`Overdue` },
        summary: write`${plural(argument("count"), { one: "# overdue draft", other: "# overdue drafts" })}`,
        while: {
            object: draft,
            where: { status: "open", dueAt: { lte: now } },
            audience: { kind: "field", field: "assignee", reason: "assigned" },
        },
    },
    { package: NOTES },
);
```

A state tells only of live objects, so archiving a draft ends it.
Each audience names people, of whom the engine tells the ones who may read the object:

| Audience     | People                                                                                       |
| ------------ | -------------------------------------------------------------------------------------------- |
| `creator`    | the person who created the object, told as its `author`                                      |
| `field`      | the person a subject field of the object names                                               |
| `permission` | every user but its creator with a permission on the object, such as `approve`                |
| `rows`       | every user with a permission on one of the rows but the one who created it, such as `decide` |
| `rowField`   | the person in a subject field of each row, except the person who created the row             |

#### Actions

An action calls a mutating method of the source's type, such as a reply with text the person types in the banner.

```ts
import { relation } from "@destack/access";
import { argument, plural, t } from "@destack/locale";
import { defineNotification } from "@destack/notification/declare";
import { defineAction, defineObject, field, selected, tracked } from "@destack/object";
import { schema } from "@destack/schema";

// declare documents people review and reply to
const document = defineObject(
    {
        name: "document",
        plural: "documents",
        title: t`Document`,
        fields: { owner: field.subject().caller(), reviewer: field.subject().optional() },
        access: { permissions: { read: relation("owner"), edit: relation("owner") } },
        traits: [tracked({ by: "edit" })],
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

// ask the reviewer for a review
export const review = defineNotification({
    name: "review",
    title: t`Review requests`,
    description: t`A document waits for your review.`,
    icon: "eye",
    interruption: "timeSensitive",
    content: { title: t`Review requested` },
    summary: t`${plural(argument("count"), { one: "# review", other: "# reviews" })}`,
    actions: [
        {
            action: reply,
            text: { placeholder: t.context("label")`Reply`, button: t.context("action")`Send` },
        },
    ],
    on: {
        object: document,
        when: { field: "reviewer" },
        audience: { kind: "field", field: "reviewer", reason: "assigned" },
    },
});
```

`defineNotification` throws for an action without a method, or for a method of another package.

```ts excerpt src/notification/content.ts
export interface NotificationActionDefinition {
    /** The declared action, which calls a mutating method of the source's type. */
    readonly action: Action;
    /** The text field it asks for, given to the method as `text`. */
    readonly text?: { readonly placeholder: Message; readonly button: Message };
}
```

### Notices

The engine reads each revision of a tracked type, and notifies the audience of each rule that holds.
A type takes notices with the `tracked` trait and the notification attachments.

```ts
import { relation } from "@destack/access";
import { t } from "@destack/locale";
import { defineObject, field, tracked } from "@destack/object";

export const draft = defineObject({
    name: "draft",
    plural: "drafts",
    title: t`Draft`,
    fields: { owner: field.subject().caller(), assignee: field.subject().optional() },
    access: { permissions: { read: relation("owner"), edit: relation("owner") } },
    traits: [tracked({ by: "edit", session: { minutes: 1 } })],
});
```

A person gets one notice per revision, from the first rule that reaches them, and only for a source they read.
Every package also takes the engine's rules, after the rules that name people.

| Rule      | Who it notifies                                                          |
| --------- | ------------------------------------------------------------------------ |
| `change`  | the subscribers at the `all` level, of each update                       |
| `mention` | the people and agents a change of a text starts to mention, with a quote |
| `share`   | the person a grant shares an object with                                 |
| `thread`  | the participants of a `comment`'s object, of a new thread                |
| `reply`   | the participants of a thread, of each reply in it                        |

The author of a revision subscribes to its object, as `author` on a creation and else as `participating`.
A later revision of the same thread within `collapse` counts up the person's notice.

| Revision                       | Notice                                |
| ------------------------------ | ------------------------------------- |
| the first of a thread          | a new notice                          |
| a later one within `collapse`  | the same notice, its `count` one more |
| one a rule no longer holds for | the rule's notices withdrawn          |
| one past a notice's expiry     | none                                  |

#### Subscriptions

A subscription sets how much of an object its owner hears, and the caller sets their own with `subscription.create`.
Its owner hears what occurred from `since` on: the change that subscribed them, their own `create`, or the end of `ignored`.

| Level           | What the owner hears                                                         |
| --------------- | ---------------------------------------------------------------------------- |
| `all`           | every rule on the object and what it holds                                   |
| `participating` | the rules for participants, on the object and the objects that name it `via` |
| `custom`        | the rules its `notifications` lists                                          |
| `ignored`       | nothing, and taking part does not subscribe again                            |

### Reminders

A `reminder` notifies its owner before an object with the `timed` trait starts.
Anyone who can read the object can add their own, on tasks, meetings and every other timed type.

```ts
import { reminder } from "@destack/notification/client";
import type { ObjectClient } from "@destack/object/client";
import type { Identifier } from "@destack/schema";
import type { ObjectReference } from "@destack/sync";

declare const client: ObjectClient<{ readonly reminder: typeof reminder }>;
declare const spaceId: Identifier<"space">;
declare const meeting: ObjectReference;

// remind the caller ten minutes before a meeting
await client.reminder.create({ spaceId, parent: meeting, before: 600_000 });
```

What happens to the object decides when its reminders notify.

| Object                         | When it reminds                                                    |
| ------------------------------ | ------------------------------------------------------------------ |
| starts at a time               | `before` ahead of the start                                        |
| takes whole days               | `before` ahead of 09:00 on the first day, in the owner's time zone |
| repeats                        | before each start                                                  |
| moves                          | before the new start, also when it already reminded of the old one |
| is in a final state or trashed | never                                                              |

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
`@destack/object`'s `receipt.create` marks an object read in the person's home, and deleting the receipt makes the object unread again.

```ts
import type { ObjectClient, ObjectsOf } from "@destack/object/client";
import type objectPackage from "@destack/object/package";
import type { ObjectReference } from "@destack/sync";

/** Mark a task read in the person's home. */
export async function read(
    home: ObjectClient<ObjectsOf<typeof objectPackage>>,
    task: ObjectReference,
) {
    await home.receipt.create({ object: task });
}
```

### Banners

`Banner.of` writes the `Banner` of a notification, which the desktop shows, and a push sends the same banner to a browser.
You press a banner to open its `object`, and the desktop marks the object read.

```ts excerpt src/notification/banner.ts
const bannerSchema = schema.object({
    /** The notification. */
    id: schema.identifier("notification"),
    /** The home of the person. */
    scope: schema.identifier("space"),
    /** The notice. */
    notice: schema.object({
        /** The space of the notice. */
        scope: schema.string(),
        /** The notice's identifier. */
        id: schema.identifier("notice"),
    }),

    /** The object to open. */
    object: ObjectReference,

    /** What happened. */
    title: schema.string(),
    /** The object's title, absent for several objects. */
    subtitle: schema.string().exactOptional(),
    /** The words, empty for none. */
    body: schema.string(),
    /** The interruption level. */
    interruption: schema.enum(INTERRUPTION_LEVELS),
    /** The buttons. */
    actions: schema.array(NotificationAction),
});
```

A later banner of the same notification replaces the earlier one.
`title` is what happened, `subtitle` is the object and `body` is the detail.

| Field      | Example                  |
| ---------- | ------------------------ |
| `title`    | Ada mentioned you        |
| `subtitle` | Launch plan              |
| `body`     | can you check the intro? |

The device you use shows a banner first, and your other devices 30 seconds later unless you read the notification by then.
A device you use shows your presence on Home, with the device in its place.

| Notification               | Device in use | Other devices    |
| -------------------------- | ------------- | ---------------- |
| `"critical"`               | at once       | at once          |
| any other level            | at once       | after 30 seconds |
| any, with no device in use |               | at once          |

### Settings

A person's settings decide how they receive each kind of notification, and when and where it alerts them.

| Setting         | What it decides                                         | Per package |
| --------------- | ------------------------------------------------------- | ----------- |
| `deliveries`    | how the person receives a kind, its own way when absent | no          |
| `quiet.hours`   | the hours when notifications wait in the inbox          | no          |
| `quiet.allowed` | whether a package's notifications alert in quiet hours  | yes         |
| `timeSensitive` | whether time-sensitive ones alert during quiet hours    | no          |
| `summary.times` | the times of day the summary goes out by email          | no          |
| `email`         | when to email an unread notification                    | no          |
| `banners`       | whether this device shows banners                       | no          |

A person receives a kind in one of these modes.

| Mode          | Where it goes                         | Default of the levels                    |
| ------------- | ------------------------------------- | ---------------------------------------- |
| `"immediate"` | to the inbox, and it alerts           | `active`, `timeSensitive` and `critical` |
| `"summary"`   | to the inbox, and the emailed summary | `passive`                                |
| `"inbox"`     | to the inbox alone                    | `silent`                                 |
| `"off"`       | nowhere                               |                                          |

`Delivery.choose` writes the mode of one kind among the person's choices.

```ts
import { deliveries, Delivery } from "@destack/notification/setting";
import type { DeclarationReference } from "@destack/package/declare";

/** Send a kind of notification to the summary. */
export function summarize(chosen: readonly Delivery[], kind: DeclarationReference) {
    return deliveries.write(Delivery.choose(chosen, kind, "summary"), {});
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

| Text          | Shape                             | Write                   |
| ------------- | --------------------------------- | ----------------------- |
| title         | the kind, as a plural noun        | "Mentions"              |
| description   | when it comes                     | "Someone mentions you." |
| summary       | the count first                   | "3 mentions"            |
| content title | what happened, without the object | "Ada mentioned you"     |

## Comparison

### Apple's User Notifications

Interruption levels, focus, scheduled summaries, threads and actions follow Apple's User Notifications.
A notification goes only to people who may read its source, and its actions call methods of the source's type.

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
