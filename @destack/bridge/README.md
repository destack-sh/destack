# @destack/bridge

Follow calendars, contacts and other records of external providers.

## Overview

`@destack/bridge` synchronizes objects with the records of external providers, like Airbyte with your own object types as the destination.
A bridge connects one provider, and an app maps its records to objects.

1. **Records**: define a shared type, such as an event, with `defineRecord`.
2. **Collections**: list and change records at a provider with `defineCollection`.
3. **Sources**: map records to objects with `defineSource`, and follow a calendar with `source`.

For example, this source fills calendars and events from any provider.
Its `action` opens the dialog to follow a calendar, and is the creation of the object by default.

```ts
import { defineSource } from "@destack/bridge/declare";
import { CalendarRecord, EventRecord } from "@destack/bridge/record";
import type { ObjectType } from "@destack/object";

/** Map calendars and events. */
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

A record is one item at a provider, such as an event.
Bridges and apps share its record type.

```text
@bridge/google             @destack/bridge             your app

CollectionType  ───────►     RecordType     ◄───────  SourceType
 what it lists               the shared type           what it fills

 the calendar   ───────►       source       ◄───────  your calendar
 an event there ───────►       record       ◄───────  your event
```

The package defines these record types.

| Record           | What it is                            |
| ---------------- | ------------------------------------- |
| `CalendarRecord` | a calendar: its name and time zone    |
| `EventRecord`    | an event, after JSCalendar (RFC 8984) |
| `AttendeeRecord` | a person invited to an event          |
| `MailboxRecord`  | a mailbox: its address and its start  |
| `ThreadRecord`   | a conversation in a mailbox           |
| `EmailRecord`    | an email, after JMAP (RFC 8621)       |

#### defineRecord

Any package can define a record type.
A `key` in a value refers to another record and becomes an object reference.

```ts
import { defineRecord } from "@destack/bridge/record";
import { schema } from "@destack/schema";

// define an invoice
export const InvoiceRecord = defineRecord({
    name: "invoice",
    values: schema.object({ number: schema.string(), total: schema.number() }),
});
```

### Collections

#### defineCollection

A collection lists the records at a provider, of one type or of several that belong together.
The declaration belongs in `collection/holiday.ts`, the code in `collection/holiday.handler.ts`.

```ts
import { defineCollection } from "@destack/bridge/declare";
import { EventRecord } from "@destack/bridge/record";
import { schema } from "@destack/schema";

// declare the collection and its file format
const holiday = defineCollection(
    { name: "holiday", records: [EventRecord], cursor: schema.string() },
    (method) => ({ list: method.list() }),
);
const Holidays = schema.record(schema.string(), EventRecord.values);

export default holiday.handle({
    list: async (_input, { provider }) => {
        // read the file
        const answer = provider.require("", await provider.fetch(""));
        const holidays = Object.entries(Holidays.parse(JSON.parse(answer.body)));

        return {
            records: holidays.map(([key, values]) => EventRecord.record(key, values)),
            deleted: "unlisted",
            next: { kind: "later", cursor: answer.headers["etag"] ?? null },
        };
    },
});
```

A listing has these fields, where only the first three are required.

| Field         | What it is                                                                |
| ------------- | ------------------------------------------------------------------------- |
| `records`     | the new and changed records                                               |
| `deleted`     | the deleted records                                                       |
| `next`        | where the listing continues                                               |
| `root`        | the values of the calendar or list itself, absent for none                |
| `unreadable`  | the records that the bridge cannot describe, with a reason                |
| `isCreatable` | whether the person may create records, `false` by default                 |
| `interval`    | the milliseconds until the next listing, absent for the collection's time |

`deleted` describes the deleted records.

| `deleted`      | What the provider reports | What happens to objects                    |
| -------------- | ------------------------- | ------------------------------------------ |
| a list of keys | the deleted records       | objects of these records go to the trash   |
| `"unlisted"`   | all existing records      | objects of missing records go to the trash |
| `"unknown"`    | no deletions              | all objects stay                           |

`next` has a `cursor` in the shape that the collection declares.
The server starts a full listing for a cursor of another shape, and once for a collection with a new `format`.

| `next.kind` | When the server lists again                             |
| ----------- | ------------------------------------------------------- |
| `"page"`    | at once, for the next page                              |
| `"later"`   | at the next listing, a full one after the cursor `null` |

#### Accounts

A collection of private records needs an `account`: the sign-in server, the base URL and the `scopes`.

```ts
/** The invoices of an account at a shop, which answers 503 at a limit. */
export const invoice = defineCollection(
    {
        name: "invoice",
        records: [EventRecord],
        account: {
            issuer: "https://auth.example.org",
            resource: "https://api.example.org/v1",
            scopes: ["invoices"],
        },
        isBusy: ({ status }) => status === 503,
    },
    (method) => ({ list: method.list() }),
);
```

The code runs in a sandbox, where `provider` can only reach the provider of the collection.
The server adds the account's credential to each request.

| Method    | What it does                                                             |
| --------- | ------------------------------------------------------------------------ |
| `fetch`   | sends a request, with a `query`, a `version` and a `body` as JSON        |
| `get`     | reads a JSON object, `undefined` for a missing one                       |
| `require` | returns a response that succeeded, and throws an error for any other one |

These rules apply to the paths and the limits.

| Case                 | Result                                                     |
| -------------------- | ---------------------------------------------------------- |
| no `account`         | paths start at the address that a person follows           |
| a request at a limit | the method ends, and the server tries again after the wait |

#### Writes

Declare each change that the provider supports, and with an account the `paths` below its API that take changes, such as `["/items/*"]`.
The server sends the changes, and refuses a change of any other path before it adds the credential.

| Method    | What the declaration means                                 |
| --------- | ---------------------------------------------------------- |
| `create`  | new objects become records                                 |
| `update`  | changes of `fields` go to the record                       |
| `delete`  | deleted objects delete their records                       |
| `restore` | restored objects restore their records and the ones inside |
| `watch`   | the provider reports each change                           |

Without `restore`, a restored object becomes a new record under the same key.

For example, people can change the title and time of these events.

```ts
// declare the supported changes
export const shift = defineCollection({ name: "shift", records: [EventRecord] }, (method) => ({
    list: method.list(),
    create: method.create(),
    update: method.update({ fields: ["title", "when"] }),
    delete: method.delete(),
}));
```

Each method changes one record and returns one of these answers.
The server runs six changes at once, and running changes finish after a person removes the access.

| `kind`       | What happened                    | What the server does             |
| ------------ | -------------------------------- | -------------------------------- |
| `"written"`  | the provider stored the change   | stores the new record            |
| `"conflict"` | the provider has another version | reads the record and tries again |
| `"refused"`  | the provider refused the change  | shows the `reason` at the object |
| `"started"`  | the provider finished one step   | runs `create` again              |

The later change wins a conflict.
The history of the object shows both values.

| Later change                         | Result               |
| ------------------------------------ | -------------------- |
| in the space                         | the space's value    |
| at the provider, or at the same time | the provider's value |
| unknown, without an `updatedAt`      | the provider's value |

##### Creating in steps

A provider that sends messages can store a draft first and send it second.
Return `"started"` with the `progress` of the first step, which the next call of `create` receives.

```ts
import type { CollectionContext, CreateInput } from "@destack/bridge";

/** Store a draft, then send it. */
const create = async ({ key, progress }: CreateInput, { provider }: CollectionContext) => {
    if (progress === undefined) {
        const draft = await provider.fetch("/drafts", { method: "POST", body: { key } });

        return { kind: "started", progress: JSON.parse(draft.body) };
    }
    await provider.fetch("/drafts/send", { method: "POST", body: progress });

    return { kind: "refused", reason: "unconfirmed" };
};
```

Return `"unconfirmed"` when the provider shows neither the draft nor its record.
The server checks again for about a minute, and then a person decides.

| Method           | What it does                                                 |
| ---------------- | ------------------------------------------------------------ |
| `record.retry`   | continues with the stored progress                           |
| `record.restart` | starts with the first step, which may create a second record |

##### Records under other keys

A provider that chooses its own keys returns the received key as the `creation` of the record.
The server then finds the object, even when a listing arrives before the answer.

```ts
/** Return the record of an event with the key that `create` received. */
export const eventOf = (
    id: string,
    values: schema.Infer<typeof EventRecord.values>,
    creation: string,
) => EventRecord.record(id, values, { creation });
```

A provider can create a record together with its parent, such as a calendar with its first event.
List the types that `create` receives, and return the new calendar in the `parents` of the answer.

```ts
import { CalendarRecord } from "@destack/bridge/record";

/** Create events, and calendars only with their first event. */
export const plan = defineCollection(
    { name: "plan", records: [CalendarRecord, EventRecord] },
    (method) => ({
        list: method.list(),
        create: method.create({ records: [EventRecord] }),
    }),
);
```

#### Reports

A provider with `watch` calls a [webhook](../object#webhooks) after each change, so the space lists the source at once.
For example, this provider sends the `token` of each source's path back in a header.

```ts
import { defineWebhook, TokenSignature } from "@destack/object";

// declare the webhook, and the headers with the token and the identifier of a report
export const shifts = defineWebhook({
    name: "shifts",
    template: "/{source}",
    signature: new TokenSignature({
        header: "x-goog-channel-token",
        id: ["x-goog-channel-id", "x-goog-message-number"],
    }),
});

// watch the collection
export const watchedShift = defineCollection(
    { name: "watched-shift", records: [EventRecord] },
    (method) => ({
        list: method.list(),
        watch: method.watch({ webhook: shifts }),
    }),
);
```

Another provider reports the changes of every account to one address of the client, such as a topic.
The `webhook` of the [integration](../connection#reports-of-changes) describes these reports, and the `receiver` of a `watch` is the `target` of the integration.

```ts
// watch the collection through the client
export const sharedShift = defineCollection(
    { name: "shared-shift", records: [EventRecord] },
    (method) => ({
        list: method.list(),
        watch: method.watch({ by: "client" }),
    }),
);
```

A lost report is found by the next listing, and a provider without watches is listed as before.

| What the server does   | By a webhook                                                | By the client                                    |
| ---------------------- | ----------------------------------------------------------- | ------------------------------------------------ |
| lists the source       | after a report, up to 20 at once and one every five minutes | after a report                                   |
| lists without a report | every six hours                                             | every 30 minutes                                 |
| renews the watch       | in the last day                                             | each day                                         |
| requests a watch again | a day after a refusal                                       | a day after a refusal, an hour without an answer |

These answers of `watch` are for a provider that opens none.

| Answer                                | When the server requests a watch again        |
| ------------------------------------- | --------------------------------------------- |
| `{ kind: "unsupported" }`             | after an update of the app or the bridge      |
| `{ kind: "refused", status, reason }` | after a day too, and the log has the `reason` |

### Sources

#### defineSource

A source lists the fields that records fill, by their common name.
Other fields belong to the space.

| Format       | What the record has            |
| ------------ | ------------------------------ |
| a name       | the same value as the field    |
| `"markdown"` | Markdown for a rich text field |

With `createAt`, the server sends a new object at the time in that field.

| Time             | What the server does                        |
| ---------------- | ------------------------------------------- |
| absent           | leaves the object in the space, as a draft  |
| later            | waits for that time                         |
| now              | creates the record once                     |
| over 5 min. past | checks for the record, and a person decides |

#### source

A `source` connects an address with an object, such as a calendar.
Its records stay after `unfollow`, so a later `follow` or `add` of the same account creates no duplicates.

| Method      | What it does                                                                                 |
| ----------- | -------------------------------------------------------------------------------------------- |
| `provider`  | reads the title and icon of the installed bridge                                             |
| `providers` | lists the installed bridges and the person's accounts                                        |
| `preview`   | reads an address without storing it                                                          |
| `add`       | follows an address in its earlier object, or a new one                                       |
| `follow`    | starts or continues a source                                                                 |
| `refresh`   | synchronizes now                                                                             |
| `poll`      | synchronizes within 30 seconds, for an open view, or within five minutes while it is watched |
| `wake`      | synchronizes now, for the provider                                                           |
| `prune`     | accepts the deletion of most records                                                         |
| `connect`   | continues with the caller's access                                                           |
| `suspend`   | pauses the source until `resume`                                                             |
| `unfollow`  | stops the source, and its objects stay                                                       |

An app uses the sources that it declares without any declared permission.
`providers` and `preview` decide by their input.

| Input            | What the caller needs                              |
| ---------------- | -------------------------------------------------- |
| with a parent    | write access to the parent                         |
| without a parent | the create permission of the type the source fills |

#### Status

The condition `synced` has one of these reasons.
Objects stay unchanged during a problem, and the server waits longer after each failure.

| Reason         | What happened                                | Who can solve it |
| -------------- | -------------------------------------------- | ---------------- |
| "Synced"       | the source is up to date                     |                  |
| "Loading"      | the first listing is running                 | the server       |
| "Busy"         | the provider reached a limit                 | the server       |
| "Unreachable"  | the provider does not answer                 | the server       |
| "Invalid"      | the provider sent an invalid answer          | the bridge       |
| "Unauthorized" | the account needs a new sign-in              | a person         |
| "Forbidden"    | the person cannot change the object any more | a person         |
| "Missing"      | the address no longer exists                 | a person         |
| "Emptied"      | most records are missing                     | a person         |
| "Uninstalled"  | the bridge or the app is not installed       | a person         |

## Conventions

### Packages

Name a bridge after its provider or format in the scope `@bridge`.
Use one package for each sign-in.

| Write         | Avoid                                  |
| ------------- | -------------------------------------- |
| `@bridge/ics` | `@bridge/ics-parser`, `@bridge/webcal` |

### Files

Give each collection its own files.

| File                           | What it contains                                           |
| ------------------------------ | ---------------------------------------------------------- |
| `package.ts`                   | the package                                                |
| `collection/<name>.ts`         | a collection                                               |
| `collection/<name>.handler.ts` | the code of the collection, as its default export          |
| `collection/<name>.test.ts`    | the tests with recorded answers                            |
| `record/<name>.ts`             | an item of the provider, read as a record and written back |
| `error/error.ts`               | the error that the provider answers with                   |
| `file/`                        | the parser of a file format                                |

### Tests

Answer the requests of a collection's code with a `TestProvider`.

```ts
import type { CollectionExport } from "@destack/bridge/declare";
import { TestProvider } from "@destack/bridge/test";

/** List an empty file at an address, then reach a limit. */
export const read = async (code: CollectionExport, address: string) => {
    const provider = new TestProvider(code, address, [[200, {}], [429]]);
    const input = { cursor: null, values: {} };

    return [await provider.list(input), await provider.list(input)];
};
```

### Listings

Return the provider's records, and let the server compare them.

| Rule                                              | Why                                     |
| ------------------------------------------------- | --------------------------------------- |
| Use the provider's stable identifier as the `key` | a renamed record stays the same object  |
| Include parents and referenced records            | a record waits for these records        |
| Refer only to records of the same source          | the server refuses other references     |
| Return `"unlisted"` only for a full listing       | missing records go to the trash         |
| Return `"unknown"` without deletion reports       | an empty list means no deletions        |
| Create a record under the given `key`             | a repeated request creates no duplicate |
| Return another key with its `creation`            | the server finds the object             |
| Throw for an invalid answer                       | an empty listing would delete objects   |
| Use a `cursor` if the provider supports one       | a full listing is expensive             |
| Sort several pages in a stable order              | the server lists unstable pages twice   |
| Return `{ kind: "expired" }` for an old cursor    | the server starts a full listing        |
| Leave out a record whose answer `isTooLarge`      | the other records still arrive          |
| Declare the `limit` of requests a minute          | the server sends fewer requests         |

## Comparison

### Airbyte

Airbyte copies records into a warehouse.
A source fills objects that people can change.

| Airbyte     | `@destack/bridge` | Difference              |
| ----------- | ----------------- | ----------------------- |
| connector   | bridge            | a package of your own   |
| stream      | collection        |                         |
| record      | record            | of a shared type        |
| state       | `cursor`          |                         |
| destination | your object types | with access and history |
