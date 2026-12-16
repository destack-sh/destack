# @destack/social

Attach comments, reactions, favorites, reviews and presence to any object, notifying mentioned and participating principals.

## Overview

`@destack/social` is the social layer of objects, like Liveblocks with each comment and reaction an object of the space.
You add comments, reactions, favorites, reviews and presence to any object type, with the access of its host.

1. **Attachments**: attach social types to an object type, each allowed by one of its permissions.
2. **Comments**: start threads with mentions, reply, resolve, and react with emoji.
3. **Favorites**: star an object for a person's quick access.
4. **Presence**: show what someone is doing on an object now, such as typing.
5. **Reviews**: rate any object from one to five stars.

For example, this is how you attach every social type to an article, each allowed by one of its permissions.

```ts
import { space } from "@destack/account/object";
import { argument, plural, t } from "@destack/locale";
import { defineObject, field, shareable } from "@destack/object";
import { schema } from "@destack/schema";
import { comment, favorite, presence, reaction } from "@destack/social/object";

// attach comments and reactions for commenters, the rest for readers
export const article = defineObject(
    {
        name: "article",
        plural: "articles",
        title: t`${plural(argument("count"), { one: "Article", other: "Articles" })}`,
        scope: space,
        fields: {
            title: field.string(schema.string().min(1).max(200)),
            commentCount: field.rollup("count", "comments"),
        },
        attachments: [
            comment.attach({ by: "comment" }),
            reaction.attach({ by: "comment" }),
            favorite.attach({ by: "read" }),
            presence.attach({ by: "read" }),
        ],
        traits: [shareable({})],
    },
    (method) => ({ create: method.create({ permission: "manage" }) }),
);
```

## Reference

### Attachments

A host object type lists the social types it takes in `attachments`, and `attach({ by })` sets the host's permission that allows each one.

```ts
import { comment } from "@destack/social/object";

// let holders of the host's comment permission comment
export const comments = comment.attach({ by: "comment" });
```

Reading follows the access of the host, so a person who can read an article can read its comments.

| Type       | Who may do what                                                                                        |
| ---------- | ------------------------------------------------------------------------------------------------------ |
| `comment`  | the host's readers read threads, holders of `by` comment, authors edit, and the host's writers resolve |
| `reaction` | the host's readers read reactions, and holders of `by` react, one of each emoji each                   |
| `favorite` | holders of `by` star the host, each seeing only their own                                              |
| `presence` | holders of `by` see and write presence, kept in memory                                                 |

### Comments

#### Threads

A `comment` on a host starts a thread, which takes replies and a resolution, and the host takes the `tracked` trait for their history.
The `thread` and `reply` notifications reach the people taking part, and `mentioned` the people a comment mentions.

```ts
import type { ObjectClient, ObjectsOf } from "@destack/object/client";
import type { Identifier } from "@destack/schema";
import type socialPackage from "@destack/social/package";
import type { ObjectReference, Subject } from "@destack/sync";

/** Ask a person about an article, then answer and resolve the thread as them. */
export async function askAndResolve(
    client: ObjectClient<ObjectsOf<typeof socialPackage>>,
    spaceId: Identifier<"space">,
    article: ObjectReference,
    carol: Subject,
) {
    // start a thread mentioning carol
    const thread = await client.comment.create({
        spaceId,
        parent: { packageId: article.packageId, type: article.type, id: article.id },
        body: [{ node: { type: "mention", value: carol } }, { text: ", shorten the intro" }],
    });

    // reply in the thread, and resolve it
    await client.comment.reply({ spaceId, id: thread.id, body: [{ text: "Done" }] });
    await client.comment.resolve({ spaceId, id: thread.id });
}
```

#### Reactions

A principal reacts **once per emoji** to a host or a comment, and `reactionCount` counts the reactions of a comment.

```ts
/** Give an article a thumbs up. */
export async function thumbsUp(
    client: ObjectClient<ObjectsOf<typeof socialPackage>>,
    spaceId: Identifier<"space">,
    article: ObjectReference,
) {
    const parent = { packageId: article.packageId, type: article.type, id: article.id };
    await client.reaction.create({ spaceId, parent, emoji: "👍" });
}
```

### Favorites

A `favorite` is a principal's star on a host, one per object, in their own order.
Each person sees only their own favorites.

```ts
import type { ObjectClient, ObjectsOf } from "@destack/object/client";
import type { Identifier } from "@destack/schema";
import type socialPackage from "@destack/social/package";
import type { ObjectReference } from "@destack/sync";

/** Star an article. */
export async function star(
    client: ObjectClient<ObjectsOf<typeof socialPackage>>,
    spaceId: Identifier<"space">,
    article: ObjectReference,
) {
    await client.favorite.create({ spaceId, object: article });
}
```

### Presence

A `presence` shows what a person does on a host now, such as editing its body at a cursor.
Presence lives in memory, one per client of the person, and `presence.set` replaces what the client showed before.

```ts
import type { ObjectClient, ObjectsOf } from "@destack/object/client";
import type { Identifier } from "@destack/schema";
import type socialPackage from "@destack/social/package";
import type { ObjectReference, Subject } from "@destack/sync";

/** Show that the person is editing an article's body at a position. */
export async function showEditing(
    client: ObjectClient<ObjectsOf<typeof socialPackage>>,
    spaceId: Identifier<"space">,
    article: ObjectReference,
    run: string,
    offset: number,
) {
    // place the cursor after a character of the body's text
    const at = { element: { run, offset }, side: "after" } as const;
    const selection = { field: "body", anchor: at, head: at, kind: "text" } as const;
    const parent = { packageId: article.packageId, type: article.type, id: article.id };

    return await client.presence.create({
        spaceId,
        parent,
        status: "editing",
        selection,
    });
}
```

`status` describes what the person does, and a canvas puts its cursors in `location`.

| `status`  | The person                   |
| --------- | ---------------------------- |
| `viewing` | views it                     |
| `editing` | edits it                     |
| `typing`  | edits it with keystrokes now |
| `idle`    | is inactive                  |

### Reviews

A `review` rates any object from one to five stars, once per principal, with an optional text.
A review is public while its object is, such as an app in the marketplace.

```ts
import type { ObjectClient, ObjectsOf } from "@destack/object/client";
import type { Identifier } from "@destack/schema";
import type socialPackage from "@destack/social/package";
import type { ObjectReference } from "@destack/sync";

/** Rate an app four stars. */
export async function rate(
    client: ObjectClient<ObjectsOf<typeof socialPackage>>,
    spaceId: Identifier<"space">,
    app: ObjectReference,
) {
    await client.review.create({ spaceId, object: app, rating: 4, text: "Fast and clear." });
}
```

## Comparison

### Liveblocks

Threads, replies, mentions, reactions, resolution and presence follow Liveblocks.
Each social row is an object in the space's database: it syncs, and follows its host's access.

| Liveblocks                      | `@destack/social`              | Difference                      |
| ------------------------------- | ------------------------------ | ------------------------------- |
| `createThread`, `createComment` | `comment.create`, `reply`      | on any object                   |
| `markThreadAsResolved`          | `resolve`, `reopen`            |                                 |
| `addReaction`                   | `reaction.create`              | one per emoji and principal     |
| inbox notifications             | `thread`, `reply`, `mentioned` | through `@destack/notification` |
| `useMyPresence`, `useOthers`    | `presence`                     | an object in memory             |
| none                            | `favorite`, `review`           |                                 |
