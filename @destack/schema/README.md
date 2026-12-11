# @destack/schema

Define Destack's portable values: validation schemas, identifiers, versions, time values, digests and canonical JSON.

## Overview

`@destack/schema` is Zod 4 with the limits a value needs to travel: a schema that is sent or stored converts to JSON Schema and back without loss.

1. **Schemas**: describe values with `schema`, Zod 4's builders, and mark sensitive fields with `schema.sensitive`.
2. **Values**: give values a shared shape with `Identifier`, `Version`, `Format` and the time values such as `Instant`.
3. **JSON**: send a schema as JSON Schema with `toJsonSchema`, and a value as canonical JSON with `canonicalize`.
4. **Digests**: address bytes or a value by its SHA-256 with `Digest`.

For example, this is how you declare a note, create one, and send its schema and digest.

```ts
import { Digest, Identifier, type Instant, schema, toJsonSchema } from "@destack/schema";
import { BunEnvironment } from "@destack/environment/bun";

// declare a note with an identifier, a title and a time
const Note = schema.object({
    id: schema.identifier("note"),
    title: schema.string().min(1).max(200),
    createdAt: schema.number(),
});

// create a note at the environment's time
const { system } = BunEnvironment;
const createdAt: Instant = system.clock.now();
const note = Note.parse({ id: Identifier.create("note", system), title: "Plans", createdAt });

// send its schema, and address it by its canonical JSON
export const sent = toJsonSchema(Note);
export const digest = await Digest.json(note, system.crypto);
```

## Reference

### Schemas

`schema` has Zod 4's builders, such as `object`, `string`, `enum` and `union`, and the extras below.
A schema that is sent or stored allows only rules JSON Schema has, with patterns on RE2.

```ts
import { schema } from "@destack/schema";

// a contact whose address stays out of logs
export const Contact = schema.object({
    id: schema.identifier("contact"),
    address: schema.sensitive(schema.string(), "personal"),
});
```

The extras sit beside Zod's builders.

| Extra                                                 | What it does                                                |
| ----------------------------------------------------- | ----------------------------------------------------------- |
| `schema.identifier(prefix)`, `schema.anyIdentifier()` | accepts an identifier of a prefix, or of any prefix         |
| `schema.json()`, `schema.jsonObject()`                | accepts any JSON value, or any JSON object                  |
| `schema.sensitive(schema, sensitivity)`               | marks a `"secret"`, the default, or `"personal"` data       |
| `schema.Redaction.redact(value)`                      | drops a value's sensitive fields, for logs                  |
| `schema.Redaction.mask(value)`                        | shows a value's personal fields as `****`                   |
| `schema.standard()`                                   | accepts a Standard Schema, such as one from another library |

### Values

#### Identifier

An identifier is `<prefix>-<uuid>`, typed by its prefix.

```ts
import { Identifier } from "@destack/schema";
import { BunEnvironment } from "@destack/environment/bun";

// create a note's identifier, and read its prefix
const id = Identifier.create("note", BunEnvironment.system); // note-0199…
export const prefix = Identifier.prefix(id); // "note"
```

`Identifier` creates, derives and reads identifiers.

| Verb                                               | What it does                                                |
| -------------------------------------------------- | ----------------------------------------------------------- |
| `Identifier.create(prefix, environment)`           | creates a UUIDv7 identifier at the environment's time       |
| `Identifier.hash(prefix, namespace, name, crypto)` | hashes a name into a UUIDv8 identifier, the same everywhere |
| `Identifier.derive(prefix, requestId)`             | derives the identifier of an object a request creates       |
| `Identifier.filter(prefix, values)`                | keeps the values that are identifiers of a prefix           |
| `Identifier.prefix(id)`, `Identifier.uuid(id)`     | reads its prefix or its UUID                                |

#### Version

A version is a release such as `2026.11.0`, or source on its way to one such as `2026.11.1-dev`.

```ts
import { Version } from "@destack/schema";

// the release after 2026.11.0
export const next = Version.next("2026.11.0"); // "2026.11.1"
```

`Version` orders and reads versions.

| Verb                                  | What it does                                             |
| ------------------------------------- | -------------------------------------------------------- |
| `Version.compare(left, right)`        | orders versions, source between its releases             |
| `Version.next(version)`               | reads the next release in the same month                 |
| `Version.after(newest, now)`          | reads the release after the newest one at a time         |
| `Version.isRelease(version)`          | reports whether a version is a release, not source       |
| `Version.between(keyed, after, upto)` | lists entries keyed by the releases between two versions |

#### Time values

Time values follow Temporal in plain JSON.

```ts
import type { Duration, PlainDate } from "@destack/schema";

// a 45-minute meeting on a day
export const length: Duration = { minutes: 45 };
export const day: PlainDate = "2026-12-03";
```

`Duration` has fixed-length units, and `Period` calendar ones.

| Value       | Shape                                                            |
| ----------- | ---------------------------------------------------------------- |
| `Instant`   | UTC epoch milliseconds                                           |
| `Duration`  | `{ days, hours, minutes, seconds, milliseconds }`, each optional |
| `TimeZone`  | an IANA name, such as `Europe/Zurich`                            |
| `PlainDate` | `YYYY-MM-DD` in the ISO 8601 calendar                            |
| `Week`      | `{ firstDay, weekend, minimalDays }`                             |
| `Period`    | `{ years, months, weeks, days }`, each optional                  |
| `PlainTime` | `HH:MM` on a 24-hour clock                                       |
| `Weekday`   | Monday `1` through Sunday `7` by ISO 8601                        |
| `MonthGrid` | a month in whole weeks                                           |
| `Segment`   | an event cut to a week or a day                                  |
| `TimeScale` | a window of time, `{ start, end }`                               |

#### Format

A `Format` is the version of a stored file or a live protocol: the package that declares it, its name, the newest and the oldest number this code reads, and the number it writes.

```ts
import { Format, schema } from "@destack/schema";

// declare a format whose second number adds tags, with the step from the first
export const NOTE_FORMAT = new Format("@example/notes", "note", {
    current: 2,
    oldest: 1,
    first: 1,
    steps: { 1: (note) => ({ ...note, tags: [] }) },
});
export const StoredNote = schema.object({
    format: NOTE_FORMAT.field(),
    text: schema.string(),
    tags: schema.array(schema.string()),
});

// write the current tag, and read a note an older release stored in the current shape
export const written = { format: NOTE_FORMAT.tag, text: "milk", tags: [] }; // example.notes.note/2
export const read = StoredNote.parse(
    NOTE_FORMAT.upgrade({ format: "example.notes.note/1", text: "eggs" }),
);
```

A format is written in one of two forms, and each transport uses one.

| Form  | Shape                               | Where it travels                                           |
| ----- | ----------------------------------- | ---------------------------------------------------------- |
| tag   | `<scope>.<package>.<name>/<number>` | a field of a stored value or of a protocol's first message |
| token | `<scope>.<package>.<name>.<number>` | an HTTP token, such as a WebSocket subprotocol             |

Its verbs write the current number, or read a number in the range through a step from each older number, which a format refuses to construct without.

| Verb                             | What it does                                                         |
| -------------------------------- | -------------------------------------------------------------------- |
| `format.tag`                     | writes the written number                                            |
| `format.token`                   | offers the current number                                            |
| `format.field()`                 | gives the schema of a field whose tag is in the range                |
| `format.select(offered)`         | selects the newest offered token in the range                        |
| `format.describe(shape, crypto)` | digests a shape beside the tag and the oldest number, for its test   |
| `format.upgrade(value)`          | converts a value of an older number to the current one, step by step |
| `format.write(value)`            | converts a value of the current number to the written one, step down |

A field and a selection refuse every other value with one message, which states the range.

| What it is given                      | Refusal                                                                                                       |
| ------------------------------------- | ------------------------------------------------------------------------------------------------------------- |
| a number out of the range             | `format 'example.notes.note/3' is not supported: this reads 'example.notes.note/1' to 'example.notes.note/2'` |
| another format's tag, or another text | `format 'destack.view.frame/2' is invalid: this reads 'example.notes.note/1' to 'example.notes.note/2'`       |
| nothing                               | `format 'example.notes.note' is required: this reads 'example.notes.note/1' to 'example.notes.note/2'`        |
| an offer of tokens out of the range   | `format 'example.notes.note.3' is not supported: this reads 'example.notes.note.1' to 'example.notes.note.2'` |

Readers lead writers by one release: a release that reads a new number keeps writing the previous one, and the next release writes the new number.
A stored value crosses releases, as a publish sends its builds to a store that still runs the release before, so `written` stays below `current` until every reader reads it.

```ts
import { Format, type JsonObject } from "@destack/schema";

// read the third number, renaming the text, while writing the second for readers of the release before
export const NEXT_FORMAT = new Format("@example/notes", "note", {
    current: 3,
    oldest: 1,
    first: 1,
    written: 2,
    steps: {
        1: (note: JsonObject) => ({ ...note, tags: [] }),
        2: ({ text, ...note }: JsonObject) => ({ ...note, body: text ?? null }),
    },
    downs: { 3: ({ body, ...note }: JsonObject) => ({ ...note, text: body ?? null }) },
});
```

Past `first`, the number the format was first released at, a format refuses to construct unless it reads `written - 1`, which the release before writes.

Each number covers one shape, and the owner's test compares `format.describe(shape)` with the digest it expects.

| Change                                                     | What its author does                                                 |
| ---------------------------------------------------------- | -------------------------------------------------------------------- |
| adds a field to a loose shape, which older readers drop    | keeps the number, and expects the new digest                         |
| adds a field to a strict shape, which older readers refuse | raises `current`, and keeps `written` for the release before         |
| changes or removes a field, or changes a meaning           | raises `current`, and `oldest` to the oldest it reads                |
| raised `current` in a release every reader now runs        | raises `written` to `current`, and removes the steps down            |
| changes work derived from it, such as compiled output      | raises the cache key of that work, a plain number nothing reads back |

### JSON

#### JSON Schema

`toJsonSchema` turns a schema into JSON Schema, and `fromJsonSchema` turns JSON Schema back into a schema that validates the same values.
`compareJsonSchemas(before, after)` compares the values two schemas accept, and `toJsonShape` describes any schema's shape without its custom checks.

```ts
import { compareJsonSchemas, schema, toJsonSchema } from "@destack/schema";

// let a title grow longer
const before = toJsonSchema(schema.string().max(100));
const after = toJsonSchema(schema.string().max(200));
export const change = compareJsonSchemas(before, after); // "wider"
```

`compareJsonSchemas` answers one of four values.

| Answer           | Meaning                                             |
| ---------------- | --------------------------------------------------- |
| `"same"`         | both accept the same values                         |
| `"wider"`        | `after` accepts every value `before` does, and more |
| `"narrower"`     | `before` accepts every value `after` does, and more |
| `"incompatible"` | each accepts values the other refuses               |

#### Canonical JSON

`canonicalize` writes RFC 8785 canonical JSON.

```ts
import { canonicalize } from "@destack/schema";

// sort the keys
export const text = canonicalize({ b: 1, a: 2 }); // {"a":2,"b":1}
```

`JsonValue` reads and checks JSON values.

| Verb                                             | What it does                                |
| ------------------------------------------------ | ------------------------------------------- |
| `canonicalize(value)`                            | writes a value's canonical JSON             |
| `JsonValue.parse(text)`                          | parses JSON text                            |
| `JsonValue.of(value)`, `JsonValue.object(value)` | checks a value is JSON, or a JSON object    |
| `JsonValue.isObject`, `JsonValue.isArray`        | tells objects and arrays apart              |
| `JsonValue.entries`, `JsonValue.values`          | lists an object's present entries or values |

### Digests

A digest is a SHA-256 as lowercase hexadecimal.

```ts
import { Digest } from "@destack/schema";
import { BunEnvironment } from "@destack/environment/bun";

// address a value by its canonical JSON
export const digest = await Digest.json({ title: "Plans" }, BunEnvironment.system.crypto);
```

`Digest` hashes bytes or values.

| Verb                         | What it does                              |
| ---------------------------- | ----------------------------------------- |
| `Digest.of(bytes, crypto)`   | hashes bytes, a stream of chunks, or text |
| `Digest.json(value, crypto)` | hashes a value's canonical JSON           |

## Examples

### Mark sensitive fields

A sensitive field stays out of logs, and events encrypt a personal one under its person's key.

```ts
import { schema } from "@destack/schema";

// declare a call with a personal address and a secret token
const Call = schema.object({
    address: schema.sensitive(schema.string(), "personal"),
    token: schema.sensitive(schema.string()),
});

// find the call's sensitive fields once
const CallRedaction = new schema.Redaction(Call);

/** Write a call to the log without its sensitive fields. */
export function logCall(call: schema.Infer<typeof Call>) {
    console.log(CallRedaction.redact(call));
}
```

### Check a schema change

`compareJsonSchemas` tells whether stored values still parse after a field's schema changes.

```ts
import { compareJsonSchemas, type JsonSchema } from "@destack/schema";

/** Report whether every value the old schema accepted still parses with the new one. */
export function isCompatible(before: JsonSchema, after: JsonSchema): boolean {
    const comparison = compareJsonSchemas(before, after);

    return comparison === "same" || comparison === "wider";
}
```

### Derive a stable identifier

`Identifier.hash` gives the same identifier for a name everywhere, such as a predefined row's.

```ts
import { Identifier, type Uuid } from "@destack/schema";
import { BunEnvironment } from "@destack/environment/bun";

/** The namespace of this package's predefined roles. */
const ROLES: Uuid = "6f9d1c2e-8a4b-4c3d-9e5f-1a2b3c4d5e6f";

/** Derive the owner role's identifier, the same in every database. */
export async function ownerRoleId() {
    return await Identifier.hash("role", ROLES, "owner", BunEnvironment.system.crypto);
}
```

### Schedule in a time zone

`TimeZone.next` finds the next of some times of day in a zone, across summer time changes.

```ts
import { TimeZone } from "@destack/schema";

/** Find when the next digest goes out in Zurich, at nine or at five. */
export function nextDigest(now: number): number {
    return TimeZone.next("Europe/Zurich", ["09:00", "17:00"], now);
}
```

### Order source between releases

Source carries the version of the release it is on its way to, marked `-dev`.

```ts
import { Version } from "@destack/schema";

// order source after 2026.11.0 in November before the release it becomes
const source = Version.source("2026.11.0", Date.UTC(2026, 10, 20));
export const order = Version.compare(source, "2026.11.1");
```

### Lay a month out

`Segment.stack` puts the events of a week on levels.

```ts
import { type DateSpan, MonthGrid, Segment, type Week } from "@destack/schema";

// stack the events of the first week of November 2026
export function firstWeek(week: Week, events: readonly DateSpan[]) {
    const grid = MonthGrid.of("2026-11-21", week, "fit");
    const [days = []] = grid.weeks;

    return Segment.stack(events, days);
}
```

## Conventions

### Formats

Declare each format in the module of the shape it covers, with its package and as an exported constant named after it, and describe the shape in that module's test.
The lint rule `destack/format-declaration` checks the name.

```ts
import { Format, schema, toJsonShape } from "@destack/schema";
import { expect, test } from "@destack/test";
import { testSimulation } from "@destack/test/world";

// note.ts: the format beside its shape
export const NOTE_FORMAT = new Format("@example/notes", "note", {
    current: 1,
    oldest: 1,
    first: 1,
    steps: {},
});
export const StoredNote = schema.object({ format: NOTE_FORMAT.field(), text: schema.string() });

// note.test.ts: the digest of the shape beside the format
test("digest the note beside its format", async () => {
    const { crypto } = testSimulation().environment("test");
    expect(await NOTE_FORMAT.describe(toJsonShape(StoredNote), crypto)).toEqual({
        format: "example.notes.note/1",
        oldest: 1,
        digest: "<the digest the test reports>",
    });
});
```

Name a cache key after the work it marks, and declare it as a number beside the code that derives that work.

| Constant  | Example           | Where it lives                   |
| --------- | ----------------- | -------------------------------- |
| format    | `MANIFEST_FORMAT` | the module of the shape          |
| cache key | `TREE_CACHE_KEY`  | the module that derives the work |

## Comparison

### Zod

Schemas are Zod 4's, with the limits a schema needs to travel as JSON Schema.

| Zod                         | `@destack/schema`                   | Difference                                                       |
| --------------------------- | ----------------------------------- | ---------------------------------------------------------------- |
| `z.object`, `z.string`, …   | `schema.object`, `schema.string`, … | The same.                                                        |
| `z.toJSONSchema`            | `toJsonSchema`                      | Refuses custom refinements, which Zod leaves out of JSON Schema. |
| none                        | `fromJsonSchema`                    | Turns JSON Schema back into a schema.                            |
| `z.string().regex(pattern)` | the same                            | Runs on RE2.                                                     |
| `.meta`, registries         | `sensitive`, `Redaction`            | Marks secrets and personal data.                                 |

### Temporal

Time values follow Temporal's names in plain JSON instead of objects.

| Temporal                 | `@destack/schema`    | Difference                                                      |
| ------------------------ | -------------------- | --------------------------------------------------------------- |
| `Temporal.Instant`       | `Instant`            | A number of epoch milliseconds.                                 |
| `Temporal.Duration`      | `Duration`, `Period` | `Duration` has fixed-length units, `Period` has calendar units. |
| `Temporal.PlainDate`     | `PlainDate`          | `YYYY-MM-DD` in the ISO calendar.                               |
| `Temporal.PlainTime`     | `PlainTime`          | `HH:MM`, without seconds.                                       |
| `Temporal.ZonedDateTime` | `TimeZone` verbs     | Converts instants to and from a zone's dates and times.         |
