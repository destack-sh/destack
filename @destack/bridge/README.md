# @destack/bridge

Follow calendars, contacts and other records of external providers.

## Overview

`@destack/bridge` keeps objects of a space equal to the records of an external provider, like Airbyte with your own object types as the destination.
A bridge knows one provider, an app declares which of its fields a record fills, and the space's server does the work between them.

1. **Records**: share the shape of an event or a calendar between every bridge and app with `defineRecord`.
2. **Collections**: list and change one kind of record at a provider with `defineCollection`.
3. **Sources**: declare which objects the records fill with `defineSource`, and follow a calendar or a list as a `source`.

For example, this is how a calendar app fills its calendars and events from any provider.

```ts
import { defineSource } from "@destack/bridge/declare";
import { CalendarRecord, EventRecord } from "@destack/bridge/record";
import type { ObjectType } from "@destack/object";

/** Fill a calendar, and the events in it. */
export const follow = (calendar: ObjectType, event: ObjectType) =>
    defineSource({
        name: "calendar",
        object: calendar,
        record: CalendarRecord,
        fields: ["name", "description", "timeZone"],
        inside: [
            {
                object: event,
                record: EventRecord,
                fields: ["title", "when", "repeat", { name: "description", format: "markdown" }],
            },
        ],
    });
```

## Reference

### Records

A record is what a bridge and an app agree on, and belongs to neither of them.

| Record           | What it is                            |
| ---------------- | ------------------------------------- |
| `CalendarRecord` | a calendar: its name and time zone    |
| `EventRecord`    | an event, after JSCalendar (RFC 8984) |

#### defineRecord

Any package declares a record of its own.
A value refers to another record by its `key`, which becomes a reference to its object.

```ts
import { defineRecord } from "@destack/bridge/record";
import { schema } from "@destack/schema";

// share the shape of an invoice
export const InvoiceRecord = defineRecord({
    name: "invoice",
    values: schema.object({ number: schema.string(), total: schema.number() }),
});
```

### Collections

#### defineCollection

A collection lists the records of one kind at a provider.
Its declaration is in `collection/holiday.ts`, and its code beside it in `collection/holiday.handler.ts`.

```ts
import { defineCollection } from "@destack/bridge/declare";
import { EventRecord } from "@destack/bridge/record";
import { schema } from "@destack/schema";

// declare the collection, and the file it reads
const holiday = defineCollection({ name: "holiday", record: EventRecord }, (method) => ({
    list: method.list(),
}));
const Holidays = schema.record(schema.string(), EventRecord.values);

export const { list } = holiday.handle({
    list: async ({ address }, { fetch }) => {
        // read the file, and describe each holiday by its key
        const { body } = await fetch(address);
        const holidays = Object.entries(Holidays.parse(JSON.parse(body)));

        return {
            root: null,
            changed: holidays.map(([key, values]) => holiday.entry(key, values)),
            gone: "unseen",
            refused: [],
            cursor: null,
            hasMore: false,
            interval: null,
        };
    },
});
```

The code runs in a sandbox, where `fetch` reaches only the host of the followed address or the API of the declared `account`.
The server adds the credential of an account, which the code does not see.

| Field      | What it is                                                            |
| ---------- | --------------------------------------------------------------------- |
| `root`     | the values of the followed thing itself, such as a calendar's name    |
| `changed`  | the new and changed entries, each with the `fields` people may change |
| `gone`     | the keys of deleted entries, or what the listing says about them      |
| `refused`  | the entries it left out, by title, with the reason                    |
| `cursor`   | where the next listing goes on, or `null` to list everything again    |
| `hasMore`  | whether another page follows now                                      |
| `interval` | the milliseconds the provider asks to wait, or `null`                 |

Providers tell of deletions in different ways, and `gone` says which one the listing has.

| `gone`      | What the provider does        | What happens to the objects of entries that it does not list |
| ----------- | ----------------------------- | ------------------------------------------------------------ |
| the keys    | lists what was deleted        | the named ones go to the trash                               |
| `"unseen"`  | lists everything it has       | they go to the trash                                         |
| `"unknown"` | does not tell of deleted ones | they stay until a person deletes them                        |

#### Writes

A collection that people can change declares what its provider takes beside `list`, and the server decides what to send and when.

| Method   | What the declaration means                        |
| -------- | ------------------------------------------------- |
| `create` | a new object in the followed one is created there |
| `update` | the values in `fields` are changed there          |
| `remove` | an object that a person deletes is removed there  |

For example, this is a collection whose title and time people change.

```ts
// declare what people can change
export const shift = defineCollection({ name: "shift", record: EventRecord }, (method) => ({
    list: method.list(),
    create: method.create(),
    update: method.update({ fields: ["title", "when"] }),
    remove: method.remove(),
}));
```

Each write has the `version` that the entry had when it was listed, and answers one of these.
Where both sides changed a value, the server sends the one of the space, and the other stays in the history.

| `kind`      | What happened                                     | What the server does          |
| ----------- | ------------------------------------------------- | ----------------------------- |
| `"written"` | the provider has `entry` now, or removed it       | notes it                      |
| `"changed"` | it has another version, or an entry of that `key` | reads first, then sends again |
| `"refused"` | it does not take the values, and says why         | keeps the value, notes why    |
| `"busy"`    | it takes no more requests now                     | sends it later                |

### Sources

#### defineSource

A source declares each field that a record fills, by the name that both have.
The object type does not change, and a field that is not listed stays the space's own.

| Format       | What the record has               |
| ------------ | --------------------------------- |
| a name       | the value as the field takes it   |
| `"markdown"` | Markdown, which fills a rich text |

#### source

A `source` is one followed thing, below the object that it fills.
After `unfollow`, a `source-record` still knows which record each object was, so following again adds no doubles.

| Method     | What it does                                                       |
| ---------- | ------------------------------------------------------------------ |
| `preview`  | lists an address, and stores nothing                               |
| `follow`   | follows an address, or goes on with a source that ended            |
| `refresh`  | reads it now                                                       |
| `accept`   | removes what the provider no longer has, though that is most of it |
| `connect`  | follows with the caller's access in place of the person's before   |
| `suspend`  | pauses it until `resume`                                           |
| `unfollow` | ends it, which leaves the objects to the space                     |

#### Status

A source that is not up to date keeps its objects as they are, and waits as long again as it has failed for the same reason.
The condition `synced` says why, with one of these reasons.

| Reason         | What happened                                       | Who ends it |
| -------------- | --------------------------------------------------- | ----------- |
| "Synced"       | the objects are up to date                          |             |
| "Loading"      | the first records are on their way                  | the server  |
| "Unreachable"  | the provider does not answer                        | the server  |
| "Invalid"      | the provider sends something else, or too much      | the bridge  |
| "Unauthorized" | the provider asks for a sign-in                     | a person    |
| "Forbidden"    | the person it follows for may not change the parent | a person    |
| "Missing"      | the provider no longer has the followed thing       | a person    |
| "Emptied"      | the provider no longer has most of the records      | a person    |
| "Uninstalled"  | the space no longer has the bridge or the app       | a person    |

## Conventions

### Packages

Name a bridge after its provider or format in the scope `@bridge`, with one package for each sign-in.

| Write         | Avoid                                  |
| ------------- | -------------------------------------- |
| `@bridge/ics` | `@bridge/ics-parser`, `@bridge/webcal` |

### Files

Give each collection its own files.

| File                           | What it contains                            |
| ------------------------------ | ------------------------------------------- |
| `package.ts`                   | the package                                 |
| `collection/<name>.ts`         | one collection                              |
| `collection/<name>.handler.ts` | its code, whose name the server calls it by |
| `collection/<name>.test.ts`    | its tests with recorded answers             |

### Listings

Describe what the provider has, and leave the comparison to the server.

| Rule                                                      | Why                                                                          |
| --------------------------------------------------------- | ---------------------------------------------------------------------------- |
| Use the provider's own identifier as the `key`            | a renamed record stays the same object                                       |
| List an entry with the one that it is in or refers to     | it waits for that one, and is refused where a listing of everything lacks it |
| Return `"unseen"` only after a complete listing           | what a page or a period lacks may still exist                                |
| Return `"unknown"` where the provider does not say        | an empty list says that nothing was deleted                                  |
| Create an entry under the given `key`                     | a creation whose answer was lost is not repeated                             |
| Throw for an answer of another shape                      | an empty listing would look like a deletion                                  |
| Ask for changes since the `cursor` where the provider can | a whole listing costs the provider and space                                 |

## Comparison

### Airbyte

Airbyte copies records into a warehouse, and a source fills objects that people work with.

| Airbyte     | `@destack/bridge` | Difference                                    |
| ----------- | ----------------- | --------------------------------------------- |
| connector   | bridge            | a package of your own                         |
| stream      | collection        |                                               |
| record      | record            | one shape for all providers of a kind         |
| state       | `cursor`          |                                               |
| destination | your object types | with access, history and a person who follows |
