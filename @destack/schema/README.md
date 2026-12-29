# @destack/schema

Define Destack's portable values: validation schemas, identifiers, versions, time values, digests and canonical JSON.

## Overview

`@destack/schema` describes values, like Zod 4 with the limits a value needs to travel.
You send and store schemas, and convert them to JSON Schema and back without loss.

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

```ts excerpt src/identifier/identifier.ts
export const Identifier = {
    /** Create a new identifier with a prefix at the environment's time from its randomness. */
    create<const Prefix extends string>(
        prefix: Prefix,
        environment: UuidEnvironment,
    ): Identifier<Prefix>;
    /** Hash a name in a namespace into a prefixed UUIDv8 identifier, the same everywhere. */
    async hash<const Prefix extends string>(
        prefix: Prefix,
        namespace: Uuid,
        name: string,
        crypto: DigestCrypto,
    ): Promise<Identifier<Prefix>>;
    /** Derive a request object's identifier: the request's time and bits as a UUIDv7. */
    derive<const Prefix extends string>(
        prefix: Prefix,
        requestId: string,
        position?: number,
    ): Identifier<Prefix>;
    /** Filter the values that are identifiers of a prefix, in their order. */
    filter<const Prefix extends string>(
        prefix: Prefix,
        values: readonly unknown[],
    ): Identifier<Prefix>[];
    /** Read the prefix an identifier starts with, its type's identity. */
    prefix(value: Identifier<string>): string;
    /** Read the UUID an identifier ends with. */
    uuid(value: Identifier<string>): string;
}
```

#### Version

A version is a release such as `2026.11.0`, or source on its way to one such as `2026.11.1-dev`.

```ts
import { Version } from "@destack/schema";

// the release after 2026.11.0
export const next = Version.next("2026.11.0"); // "2026.11.1"
```

`Version` orders and reads versions.

```ts excerpt src/version/version.ts
export const Version = Object.assign(versionSchema, {
    /** Order versions by release, source just before the release it is on its way to. */
    compare(left: string, right: string): number;
    /** Read the next release after a release, in its year and month. */
    next(version: string): string;
    /** Read the release after the newest one at a time: the next this month, else the first. */
    after(newest: string | undefined, now: number): string;
    /** Report whether a version is a release, not source on its way to one. */
    isRelease(version: string): boolean;
    /** Report whether a version meets a dependency spec: a range by its release, or any tag. */
    meets(version: string, spec: string): boolean;
    /** Write the version of source after a release at a time, marked as source. */
    source(release: string, now: number): string;
}
```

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
| `Retention` | the periods data is retained: `week`, `month`, `year`, `decade`  |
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

A `Format` is the version of a stored file or a live protocol: the package that declares it, its name, the number this code writes, and the oldest number it reads.

```ts
import { Format, schema } from "@destack/schema";

// declare a format, and a stored value that states it
export const NOTE_FORMAT = new Format("@example/notes", "note", { current: 2, oldest: 1 });
export const StoredNote = schema.object({ format: NOTE_FORMAT.field(), text: schema.string() });

// write the current tag, and read a note an older release stored
export const written = { format: NOTE_FORMAT.tag, text: "milk" }; // example.notes.note/2
export const read = StoredNote.parse({ format: "example.notes.note/1", text: "eggs" });
```

A format is written in one of two forms, and each transport uses one.

| Form     | Shape                               | Where it travels                                           |
| -------- | ----------------------------------- | ---------------------------------------------------------- |
| tag      | `<scope>.<package>.<name>/<number>` | a field of a stored value or of a protocol's first message |
| protocol | `<scope>.<package>.<name>.<number>` | a WebSocket subprotocol                                    |

A format writes the current number, and reads any number in the range.

```ts excerpt src/format/format.ts
export class Format {
    /** The tag this code writes, such as `destack.build.bundle/7`. */
    get tag(): FormatTag;
    /** The subprotocol of the current number, such as `destack.object.store.1`. */
    get protocol(): FormatProtocol;
    /** The subprotocols of each number in the range, newest first. */
    get protocols(): readonly FormatProtocol[];
    /** The schema of a field with a tag in the range, which refuses any other value. */
    field(): z.ZodType<FormatTag>;
    /** Select the newest offered protocol in the range, refusing an offer without one. */
    select(offered: readonly string[]): FormatProtocol;
    /** Digest a description of the shape this format covers, beside its tag and oldest number. */
    async describe(shape: unknown, crypto: DigestCrypto): Promise<FormatDescription>;
}
```

A field and a selection refuse every other value with one message, which states the range.

| What it is given                       | Refusal                                                                                                       |
| -------------------------------------- | ------------------------------------------------------------------------------------------------------------- |
| a number out of the range              | `format 'example.notes.note/3' is not supported: this reads 'example.notes.note/1' to 'example.notes.note/2'` |
| another format's tag, or another text  | `format 'destack.view.frame/2' is invalid: this reads 'example.notes.note/1' to 'example.notes.note/2'`       |
| nothing                                | `format 'example.notes.note' is required: this reads 'example.notes.note/1' to 'example.notes.note/2'`        |
| an offer of protocols out of the range | `format 'example.notes.note.3' is not supported: this reads 'example.notes.note.1' to 'example.notes.note.2'` |

Each number covers one shape, and the owner's test compares `format.describe(shape)` with the digest it expects.

| Change                                                | What its author does                                                 |
| ----------------------------------------------------- | -------------------------------------------------------------------- |
| adds a field that older readers leave out             | keeps the number, and expects the new digest                         |
| changes or removes a field, or changes a meaning      | raises `current`, and `oldest` to the oldest it reads                |
| changes work derived from it, such as compiled output | raises the cache key of that work, a plain number nothing reads back |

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

`compareJsonSchemas` returns one of four values.

| Value            | Meaning                                             |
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

```ts excerpt src/json/json.ts
export const JsonValue = {
    /** Parse JSON text, absent for invalid JSON, such as an untrusted header a schema refuses. */
    parse(text: string): unknown;
    /** Read a value in its JSON form, as `JSON.stringify` writes it. */
    of(value: unknown): JsonValue;
    /** Read an unknown value as a JSON object, refusing any other value. */
    object(value: unknown): JsonObject;
    /** Report whether a JSON value is an object, neither an array nor a scalar. */
    isObject(value: JsonValue): value is JsonObject;
    /** Report whether a JSON value is an array. */
    isArray(value: JsonValue): value is readonly JsonValue[];
    /** List a JSON object's present fields with their values. */
    entries(object: JsonObject): [string, JsonValue][];
    /** List a JSON object's present values. */
    values(object: JsonObject): JsonValue[];
}
```

### Digests

A digest is a SHA-256 as lowercase hexadecimal.

```ts
import { Digest } from "@destack/schema";
import { BunEnvironment } from "@destack/environment/bun";

// address a value by its canonical JSON
export const digest = await Digest.json({ title: "Plans" }, BunEnvironment.system.crypto);
```

`Digest` hashes bytes or values.

```ts excerpt src/digest/digest.ts
export const Digest = Object.assign(digestSchema, {
    /** Hash bytes, a stream of chunks, or the UTF-8 bytes of text. */
    async of(
        content: string | Uint8Array<ArrayBuffer> | AsyncIterable<Uint8Array>,
        crypto: DigestCrypto,
    ): Promise<Digest>;
    /** Hash a JSON value's canonical form. */
    json(value: unknown, crypto: DigestCrypto): Promise<Digest>;
}
```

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

`compareJsonSchemas` reports whether stored values still parse after a field's schema changes.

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

Source has the version of the release it is on its way to, marked `-dev`.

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
export const NOTE_FORMAT = new Format("@example/notes", "note", { current: 1, oldest: 1 });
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

Schemas follow Zod 4, with the limits a schema needs to travel as JSON Schema.

| Zod                         | `@destack/schema`                   | Difference                      |
| --------------------------- | ----------------------------------- | ------------------------------- |
| `z.object`, `z.string`, …   | `schema.object`, `schema.string`, … |                                 |
| `z.toJSONSchema`            | `toJsonSchema`                      | refuses custom refinements      |
| none                        | `fromJsonSchema`                    | JSON Schema back to a schema    |
| `z.string().regex(pattern)` | `schema.string().regex(pattern)`    | runs on RE2                     |
| `.meta`, registries         | `sensitive`, `Redaction`            | marks secrets and personal data |

### Temporal

Time values follow Temporal's names, in plain JSON instead of objects.

| Temporal                 | `@destack/schema`    | Difference                     |
| ------------------------ | -------------------- | ------------------------------ |
| `Temporal.Instant`       | `Instant`            | epoch milliseconds             |
| `Temporal.Duration`      | `Duration`, `Period` | fixed and calendar units apart |
| `Temporal.PlainDate`     | `PlainDate`          | `YYYY-MM-DD`                   |
| `Temporal.PlainTime`     | `PlainTime`          | `HH:MM`, without seconds       |
| `Temporal.ZonedDateTime` | `TimeZone` verbs     | verbs over instants            |
