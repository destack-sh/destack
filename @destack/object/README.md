# @destack/object

Declare object types with access, methods and sync, and call them from anywhere.

## Overview

`@destack/object` is the data model of every Destack app, like Rails models with access, typed methods and offline sync.
You declare each object type once, and every server, device and agent calls the same methods on it.

1. **Objects**: declare a type with `defineObject`.
2. **Fields**: give a type fields with `field`, such as `field.string()`, and modifiers such as `optional`.
3. **Traits**: add behavior to a type with a trait, such as `trashable`.
4. **Constraints**: check the columns of a type with `constraints`, and make keys unique across databases with `indexes`.
5. **Composition**: put objects in other objects with `nested`, such as comments on a task.
6. **Methods**: call `create`, `update` and the other methods of a type, or add your own.
7. **Controllers**: act on each change of a `controlled` type, and report it as conditions.
8. **Clients**: read and write objects with a `DeviceReplica`, live and offline.
9. **Actions**: declare actions with `defineAction`, and people run them from menus and keys.
10. **Packages**: ship your object types together with `definePackage`.
11. **Webhooks**: take the deliveries of other services with `defineWebhook`.

For example, this is how you declare projects and tasks, and then create, finish and list tasks.

```ts
import { argument, plural, t } from "@destack/locale";
import { defineObject, definePackage, field, shareable } from "@destack/object";
import type { ObjectClient, ObjectsOf } from "@destack/object/client";
import { schema } from "@destack/schema";

// declare projects, each a scope
const project = defineObject({
    name: "project",
    plural: "projects",
    title: t`${plural(argument("count"), { one: "Project", other: "Projects" })}`,
    container: "scope",
    fields: { name: field.string() },
});

// declare shareable tasks inside projects
const task = defineObject(
    {
        name: "task",
        plural: "tasks",
        title: t`${plural(argument("count"), { one: "Task", other: "Tasks" })}`,
        scope: project,
        fields: {
            title: field.string(schema.string().max(200)),
            isDone: field.boolean().default(false),
        },
        traits: [shareable({})],
    },
    (method) => ({ create: method.create(), update: method.update() }),
);

// declare the package
const tasks = definePackage({
    title: t`Tasks`,
    description: t`Track tasks in projects.`,
    icon: "square-check",
    color: "blue",
    objects: [project, task],
});

/** Create a task, finish it, and find the open ones. */
export async function finishTask(client: ObjectClient<ObjectsOf<typeof tasks>>, projectId: string) {
    const created = await client.task.create({ projectId, title: "Write the README" });
    await client.task.update({ projectId, id: created.id, isDone: true });

    return await client.task.findMany({ scope: projectId, where: { isDone: false } });
}
```

## Reference

### Objects

`defineObject` declares an object type with its names, scope, fields and traits; every server, device and agent then calls the same methods on it.

```ts
import { argument, plural, t } from "@destack/locale";
import { defineObject, field, type ObjectType, shareable } from "@destack/object";

declare const project: ObjectType;

const task = defineObject({
    name: "task",
    plural: "tasks",
    title: t`${plural(argument("count"), { one: "Task", other: "Tasks" })}`,
    scope: project,
    fields: { title: field.string(), isDone: field.boolean().default(false) },
    traits: [shareable({})],
});
```

Only `name`, `plural` and `title` are required; `container`, `access` and `traits` expand into the rest of the definition.

```ts excerpt src/object/object.ts
/** The options an object type declares. */
export type ObjectOptions = Pick<ObjectDefinition, ObjectOptionKeys> & {
    /** Whether objects are scopes, or partitions (scopes with a database of their own). */
    readonly container?: "scope" | "partition";
    /** Who may do what with the objects. */
    readonly access?: ObjectAccess;
    /** The traits the objects take, each called with its options. */
    readonly traits?: readonly Trait[];
};

export interface ObjectDefinition {
    /** The singular name, unique within the declaring package. */
    readonly name: string;
    /** The plural name. */
    readonly plural: string;
    /** The type's name as people read it, plural by the objects' count. */
    readonly title: Message<"count">;
    /** The icon beside the type's name, such as in a sidebar or a picker. */
    readonly icon?: IconName;
    /** One sentence on what the objects are, such as when creating one. */
    readonly description?: Message;
    /** The scope types the objects live in, any scope when absent. */
    readonly scope?: Scope;
    /** The fields each object has, for objects declared by fields. */
    readonly fields?: Readonly<Record<string, Field>>;
    /** The attachments the objects take. */
    readonly attachments?: readonly Attachment[];
    /** Checks, indexes, unique constraints and foreign keys over the columns, by name. */
    readonly constraints?: Readonly<Record<string, ObjectConstraint>>;
    /** Unique indexes the key index has across databases, by name. */
    readonly indexes?: Readonly<Record<string, ObjectIndex>>;
    /** Where the objects live: a kind, or the event log with its settings. */
    readonly storage?: Exclude<ObjectStorage, "events"> | EventStorage;
    /** The fields each release computes from stored rows and earlier inputs, by release. */
    readonly convert?: Readonly<Record<number, Readonly<Record<string, Expression>>>>;
    /** The rows every database has identical, which no call writes. */
    readonly predefined?: readonly Row[];
    /** Where the objects live in another package's table, absent to derive the type's table. */
    readonly mapping?: Omit<TableMapping, "policy">;
}
```

### Fields

Each field has a kind, such as a string, a date or a text, and each kind is a function on `field`.

```ts
import { t } from "@destack/locale";
import { defineObject, field, RICH_TEXT } from "@destack/object";
import { schema } from "@destack/schema";

export const issue = defineObject({
    name: "issue",
    plural: "issues",
    title: t`Issues`,
    fields: {
        title: field.string(schema.string().max(200)),
        due: field.date().optional(),
        owner: field.subject(),
        body: field.text(RICH_TEXT),
    },
});
```

The kind sets the column and the schema of the value.

| Kind              | What it stores                                               |
| ----------------- | ------------------------------------------------------------ |
| `string`          | a text, checked by a string schema                           |
| `integer`         | a whole number within the exact range of a double            |
| `bigint`          | a whole number of 64 bits                                    |
| `number`          | a double                                                     |
| `boolean`         | true or false                                                |
| `time`            | an instant in UTC epoch milliseconds                         |
| `date`            | a calendar date without a time zone                          |
| `enum`            | one of a fixed set of strings                                |
| `state`           | the state of a state machine                                 |
| `json`            | a structured value, checked by a schema                      |
| `message`         | a translatable message                                       |
| `text`            | a collaborative text with marks and nodes                    |
| `file`            | a sent file                                                  |
| `binary`          | bytes                                                        |
| `blob`            | the digest of a blob                                         |
| `blobs`           | the digests of several blobs                                 |
| `blobMap`         | the digests of blobs by key                                  |
| `subject`         | a principal                                                  |
| `reference`       | an object in the same space, or a principal of a global kind |
| `type`            | an object type                                               |
| `rollup`          | a count, sum, average or extreme of related objects          |
| `fractionalIndex` | a position among siblings                                    |
| `struct`          | named members, each in its own column                        |
| `variant`         | one of several kinds of members, its kind in its own column  |

Structs and variants store each member in its own column:

- **Columns:** a column joins the field, kind and member, so `geo` of the box kind of `form` lands in `formBoxGeo`.
- **Kinds:** a variant's kind is a choice in its own column, with a title and optionally an icon, description and color, like an enum's values.
- **Values:** each member stores its JSON form, so a member does not take bytes or 64-bit numbers.
- **Keys:** kinds and members take camelCase keys, since their columns' names join them.

A shape stores its position as a struct and its form as a variant:

```ts
const point = field.struct({ x: field.number(), y: field.number() });

export const shape = defineObject({
    name: "shape",
    plural: "shapes",
    title: t`Shapes`,
    fields: {
        position: point,
        form: field.variant({
            box: {
                title: t`Box`,
                icon: "square",
                members: { geo: field.enum(["rectangle", "ellipse"]) },
            },
            arrow: {
                title: t`Arrow`,
                icon: "move-up-right",
                members: { end: point, target: field.reference().optional() },
            },
            group: { title: t`Group`, icon: "group", members: {} },
        }),
    },
});
```

Modifiers change how a field is written, read or stored, such as a salary only managers read.

```ts
export const employee = defineObject({
    name: "employee",
    plural: "employees",
    title: t`Employees`,
    fields: {
        createdBy: field.subject().caller(),
        salary: field.number().sensitive().guard({ read: "manage" }),
        email: field.string().personal(),
    },
});
```

Each modifier returns a new field, so modifiers chain.

```ts excerpt src/field/field.ts
export class Field {
    /** Allow the field to be absent. */
    optional(): Field<Override<Configuration, { readonly required: false }>>;
    /** Supply a value when creation omits the field. */
    default(
        value: DefaultOf<Configuration>,
    ): Field<Override<Configuration, { readonly default: true }>>;
    /**
     * Encrypt the value at rest, out of logs, audit details, sync and fingerprints.
     *
     * A space's file lacks the value unless the field restores "all".
     */
    sensitive(
        encryption: Encryption = "randomized",
        { restore = "none" }: { readonly restore?: ColumnRestore } = {},
    ): Field<Override<Configuration, { readonly sensitive: true }>>;
    /** Mark the value as personal data, exported and erased with its subject. */
    personal(): Field<Configuration>;
    /** Write the value only at creation, leaving it out of updates. */
    immutable(): Field<Override<Configuration, { readonly written: "create" }>>;
    /** Fill the field with the principal creating the object. */
    caller(): Field<
        Override<
            Configuration,
            { readonly default: true; readonly written: false; readonly fill: "caller" }
        >
    >;
    /** Require a permission to read the value, and optionally another to write it. */
    guard(access: {
        readonly read: string;
        readonly write?: string;
    }): Field<Override<Configuration, { readonly guarded: true }>>;
    /** Require a permission to write the value, leaving reads to the object's permissions. */
    guardWrite(permission: string): Field<Configuration>;
    /** Write the field's numbers as people read them, such as a share or an amount. */
    formatted(format: NumberFormat): Field<Configuration>;
    /** Label the field as people read it, such as Due at, with an icon beside the label. */
    labeled(label: Message, icon?: IconName): Field<Configuration>;
    /** Describe in one sentence what the field stores and when to change it. */
    described(description: Message): Field<Configuration>;
    /** Accept what other types contribute: subjects and subject sets, or an enum's values. */
    open(): Field<Override<Configuration, { readonly open: true }>>;
}
```

A reference to one type stores its scope and identifier, which a foreign key checks unless deletion leaves the row.
A reference to several types, or to any type, stores its package and type too.

```ts
const project = defineObject({ name: "project", plural: "projects", title: t`Projects` });
const page = defineObject({ name: "page", plural: "pages", title: t`Pages` });

export const task = defineObject({
    name: "task",
    plural: "tasks",
    title: t`Tasks`,
    fields: {
        project: field.reference(project, { delete: "cascade" }),
        template: field.reference(project, { delete: "keep" }).optional(),
        source: field.reference([page, project]).optional(),
        pinned: field.reference().optional(),
    },
});
```

`field.integer` and `field.number` take their limits from their schema, and `formatted` sets how people read them.

```ts
/** The fields of a booking. */
export const fields = {
    guests: field.integer(schema.number().int().min(1).max(8)),
    discount: field
        .number(schema.number().min(0).max(1).multipleOf(0.05))
        .formatted({ style: "percent" }),
    price: field.number().formatted({ style: "currency", currency: "EUR" }),
};
```

`field.choices` lists the values of an enum or a state with how each looks, and people, pickers, boards and filters all read them.

```ts
const priority = field.enum({
    low: { title: t`Low`, icon: "arrow-down", color: "gray" },
    high: { title: t`High`, icon: "arrow-up", color: "red" },
});
```

The values of a choice come from code or from people.

| Values                        | Declared as                                                                                      |
| ----------------------------- | ------------------------------------------------------------------------------------------------ |
| fixed in code                 | ``field.enum({ low: { title: t`Low`, icon: "arrow-down", color: "gray" } })``                    |
| fixed in code as states       | ``field.state({ initial, final, transitions, states: { open: { title: t`Open` } } })``           |
| in another state at the start | `field.state({ initial, starts: { todo: { dueOn: { isNotNull: true } } }, final, transitions })` |
| chosen by people              | an object type with `presentable` and `orderable`, and `field.reference` to it                   |
| never shown                   | `field.enum(["current", "staged"])`                                                              |

### Traits

A trait adds fields, methods and rules to a type, such as a trash, and a type adopts it with its options.

```ts
import { t } from "@destack/locale";
import {
    customizable,
    defineObject,
    field,
    searchable,
    shareable,
    trashable,
} from "@destack/object";

export const task = defineObject({
    name: "task",
    plural: "tasks",
    title: t`Tasks`,
    container: "scope",
    fields: { title: field.string() },
    access: { permissions: ["read", "write", "delete"] },
    traits: [shareable({}), searchable({ text: ["title"] }), trashable({ by: "delete" })],
});
```

`traits` lists each trait with its options.

| Trait          | What it does                                                                | Example                                                           |
| -------------- | --------------------------------------------------------------------------- | ----------------------------------------------------------------- |
| `shareable`    | shares objects through roles, starting open to those above or private       | `shareable({ access: "private" })`                                |
| `nested`       | nests objects under a parent, or in a tree of their type                    | `nested({ in: notebook, delete: "cascade", add: "write" })`       |
| `searchable`   | finds objects by text, and filters and sorts them                           | `searchable({ text: ["title"], sort: ["title"] })`                |
| `orderable`    | orders objects among their siblings                                         | `orderable({ within: "state", move: "write" })`                   |
| `presentable`  | shows objects with an icon, a cover, a color and layouts                    | `presentable({ subtitle: "summary" })`                            |
| `numbered`     | numbers objects, each number issued once                                    | `numbered({ within: "team", identifier: "live" })`                |
| `addressable`  | lets others find objects by an address, or their parents                    | `addressable({ key: "email" })`                                   |
| `trashable`    | deletes objects to a restorable trash                                       | `trashable({ by: "delete" })`                                     |
| `mergeable`    | merges duplicates into one object, undone by restoring the duplicate        | `mergeable({ by: "write" })`                                      |
| `archivable`   | archives objects out of lists until they are unarchived                     | `archivable({ by: "manage" })`                                    |
| `expiring`     | removes objects once a window passes                                        | `expiring([{ after: Retention.week, from: "expiresAt" }])`        |
| `tracked`      | records the history of objects as revisions                                 | `tracked({ by: "update" })`                                       |
| `authored`     | makes objects people author: tracked, trashable, presentable and searchable | `authored({ by: "write" })`                                       |
| `controlled`   | reconciles records, one condition per controller                            | `controlled({ conditions: { deployed: { controller, title } } })` |
| `bindable`     | lets installations and machines bind to objects                             | `bindable({ by: "manage" })`                                      |
| `suspendable`  | lets people suspend objects                                                 | `suspendable({ by: "manage", read: "act" })`                      |
| `templated`    | lets people save objects as templates                                       | `templated({ by: "write" })`                                      |
| `fencing`      | fences a scope while it moves between machines                              | `fencing({ by: "cancel" })`                                       |
| `provisioned`  | provisions objects as resources of a kind                                   | `provisioned({ kind: ConnectionKind })`                           |
| `propagated`   | copies objects into the scopes inside their own                             | `propagated({})`                                                  |
| `published`    | publishes some fields to a scope further up                                 | `published({ to: "universe", fields: ["title"] })`                |
| `audited`      | records reads in the audit, beside writes                                   | `audited({ reads: true })`                                        |
| `declarable`   | lets stacks declare objects                                                 | `declarable(["release"])`                                         |
| `customizable` | lets people add their own fields to the type                                | `customizable()`                                                  |
| `verifiable`   | marks objects verified until a time, or flagged as outdated                 | `verifiable({ by: "manage", flag: "read" })`                      |
| `snoozable`    | takes objects out of a list until a time or their next news                 | `snoozable({ by: "write", since: "activeAt" })`                   |

Each object is in one phase, which its traits give it.
An object is in the first phase whose mark it has, in this order.

| Phase       | Trait         | Mark          | What it allows                                        |
| ----------- | ------------- | ------------- | ----------------------------------------------------- |
| `deleting`  | `controlled`  | `deletedAt`   | every method but `delete`, until its finalizers end   |
| `trashed`   | `trashable`   | `deletedAt`   | `get`, `relationships`, `restore` and `purge`         |
| `expired`   | `expiring`    | its window    | nothing; the store removes it at once                 |
| `suspended` | `suspendable` | `suspendedAt` | every method                                          |
| `archived`  | `archivable`  | `archivedAt`  | `unarchive`, `delete`, `grant` and `revoke`           |
| `template`  | `templated`   | `templateId`  | `update`, `move`, `edit`, `delete`, `grant`, `revoke` |
| `live`      |               |               | every method                                          |

The other phases allow every read, and the trash and the archive no new children.
Lists show live and suspended objects, and the trash, the archive and the templates on request.

```ts
import { archivable } from "@destack/object";
import type { DeviceClient } from "@destack/object/device";

const project = defineObject({
    name: "project",
    plural: "projects",
    title: t`Projects`,
    fields: { title: field.string() },
    access: { permissions: ["read", "write"] },
    traits: [archivable({ by: "write" })],
});
declare const work: DeviceClient<{ readonly project: typeof project }>;
declare const space: string;

// list a space's projects, then its archived projects alone
await work.project.findMany({ scope: space });
await work.project.findMany({ scope: space, archived: "only" });
```

`customizable()` lets people add their own fields to a type in their space, and queries read them like any other field.

```ts
import { definePackage, property } from "@destack/object";
import type { ObjectClient, ObjectsOf } from "@destack/object/client";

const deal = defineObject({
    name: "deal",
    plural: "deals",
    title: t`Deals`,
    fields: { title: field.string() },
    traits: [customizable()],
});
const sales = definePackage({
    title: t`Sales`,
    description: t`Track deals.`,
    icon: "handshake",
    color: "green",
    objects: [deal, property],
});
declare const client: ObjectClient<ObjectsOf<typeof sales>>;
declare const scope: string;

// add a renewal date to deals
await client.property.create({
    scope,
    of: deal.typeReference,
    key: "renews",
    name: "Renews",
    field: [{ builder: "date", arguments: [] }],
});

// find the deals that renew before 2027
await client.deal.findMany({ scope, where: { "properties.renews": { lt: "2027-01-01" } } });
```

Lists, pickers, mentions and the command line show the title of each object.
A type takes its title from the first available source.

| Source                             | Example                           |
| ---------------------------------- | --------------------------------- |
| the `presentable({ title })` field | `presentable({ title: "label" })` |
| the `title` field                  | the title of a page               |
| the `name` field                   | the name of an installation       |
| the identifier                     | the `id` of a session             |

Each object also shows an icon, a color and a card: the values beside its title in rows and pickers.

| Piece  | Declared as                                  | Example                                                              |
| ------ | -------------------------------------------- | -------------------------------------------------------------------- |
| icon   | one icon of the set                          | `presentable({ icon: "folder" })`                                    |
| icon   | chosen per object                            | `presentable({ icon: true })`                                        |
| icon   | the icon of an enum or state field's choice  | `presentable({ icon: { choice: "status" } })`                        |
| color  | stored per object                            | `presentable({ color: true })`                                       |
| color  | the color of an enum or state field's choice | `presentable({ color: { choice: "status" } })`                       |
| shape  | the outline of each avatar, else round       | `presentable({ shape: "square" })`                                   |
| card   | the fields beside the title                  | `presentable({ card: ["priority", "dueOn"] })`                       |
| unread | unread for everyone, until a page opens it   | `presentable({ unread: { when: { isRead: false }, read: "read" } })` |

### Constraints

`constraints` are rules for the columns of a type, checked in each database.

```ts
import { universe } from "@destack/access";
import { t } from "@destack/locale";
import { defineObject, field } from "@destack/object";

export const tag = defineObject({
    name: "tag",
    plural: "tags",
    title: t`Tags`,
    fields: { handle: field.string() },
    constraints: { handle: { kind: "check", condition: { handle: { characters: "a-z0-9-" } } } },
});
```

Each constraint has a `kind` and the options of that kind.

| Constraint   | What it checks                                 | Example                                                                                    |
| ------------ | ---------------------------------------------- | ------------------------------------------------------------------------------------------ |
| `check`      | a condition for every object                   | `{ kind: "check", condition: { name: { characters: "a-z0-9.*-" } } }`                      |
| `index`      | an ordered index, optionally unique or partial | `{ kind: "index", on: ["scope"], unique: true, where: { kind: "personal" } }`              |
| `unique`     | a set of columns with distinct values together | `{ kind: "unique", on: ["clientId"] }`                                                     |
| `foreignKey` | a reference to the columns of another type     | `{ kind: "foreignKey", on: ["scope"], references: { object: () => account, on: ["id"] } }` |

`indexes` are keys unique across databases, such as the handles of accounts.

```ts
export const team = defineObject({
    name: "team",
    plural: "teams",
    title: t`Teams`,
    fields: { handle: field.string() },
    indexes: { handle: { on: ["handle"], across: () => universe, fold: "hyphens" } },
});
```

Only `on` and `across` are required; `fold: "hyphens"` makes `a-b` and `ab` claim one name.

```ts excerpt src/object/object.ts
/** A unique index the key index has across databases. */
export interface ObjectIndex {
    /** The indexed fields, in key order. */
    readonly on: readonly string[];
    /** The scope type of the keys' uniqueness: the universe or an enclosing type, read lazily. */
    readonly across: () => ObjectType | typeof universe;
    /** The namespace shared with other types' same-named indexes, the type's name if absent. */
    readonly namespace?: string;
    /** The characters keys leave out, so values differing only in them claim one name. */
    readonly fold?: "hyphens";
    /** What a rename does to the old name: keep it resolving as former, or release it. */
    readonly renamed?: "former" | "released";
}
```

### Composition

An object can nest in, attach to, extend or link to any other object.

```ts
import { t } from "@destack/locale";
import { authored, defineObject, field, nested } from "@destack/object";

// a notebook contains notes
export const notebook = defineObject({
    name: "notebook",
    plural: "notebooks",
    title: t`Notebooks`,
    container: "scope",
    access: { permissions: ["write"] },
});

// a note nests in a notebook
export const note = defineObject({
    name: "note",
    plural: "notes",
    title: t`Notes`,
    fields: { title: field.string() },
    access: { permissions: ["write"] },
    traits: [nested({ in: notebook, add: "write" })],
});

// a comment attaches to every authored object
export const comment = defineObject({
    name: "comment",
    plural: "comments",
    title: t`Comments`,
    fields: { text: field.string() },
    on: [{ trait: "authored", by: "read" }],
    traits: [nested({ in: "any", add: "comment" })],
});

// a task is authored, so it takes comments
export const task = defineObject({
    name: "task",
    plural: "tasks",
    title: t`Tasks`,
    access: { permissions: ["read", "write"] },
    traits: [authored({ by: "write" })],
});
```

Each way differs in how many children a parent has, and in what each side declares.
`on` lists an attachment's hosts by trait or type, and a host lists the attachment only to refer to it, such as in a `commentCount` rollup.

| Way    | Per parent | Child declares                           | Parent declares                      | Example                  |
| ------ | ---------- | ---------------------------------------- | ------------------------------------ | ------------------------ |
| nest   | many       | `nested({ in: notebook, add })`          | nothing                              | notes in a notebook      |
| attach | many       | `on` and `nested({ in: "any", add })`    | its trait, or nothing                | comments on a task       |
| extend | one        | `nested({ in: "any", once: true, add })` | `attachments: [task.extend({ by })]` | an email that is a task  |
| link   | many       | the `link` type                          | `attachments: [link.attach({ by })]` | a page related to a task |

Set `types` to limit the objects an attachment's field refers to, with `"self"` for the host's type.
Pickers offer only those objects, and the store refuses others.

```ts
import { link } from "@destack/object";

// a story links only to other stories
export const story = defineObject({
    name: "story",
    plural: "stories",
    title: t`Stories`,
    access: { permissions: ["write"] },
    attachments: [link.attach({ by: "write", types: { target: ["self"] } })],
});
```

Set `kinds` to add kinds of link with a meaning, each with a title and, where it reads differently from the other end, an `inverse`.
A kind may limit its own `types`.

```ts
// a person links to anything, and to other people as their manager or partner
export const person = defineObject({
    name: "person",
    plural: "people",
    title: t`People`,
    access: { permissions: ["write"] },
    attachments: [
        link.attach({
            by: "write",
            kinds: {
                manager: { title: t`Manager`, inverse: t`Manages`, types: { target: ["self"] } },
                partner: { title: t`Partner`, types: { target: ["self"] } },
            },
        }),
    ],
});
```

`move` puts an object after a sibling, first for `null`, or last when you leave `after` out.
The same call can change its parent and any field callers update, a state only along its transitions.

```ts
import { argument, plural } from "@destack/locale";
import { orderable } from "@destack/object";
import type { DeviceReplica } from "@destack/object/device";

/** A card on a board, ordered within its state. */
export const card = defineObject({
    name: "card",
    plural: "cards",
    title: t`${plural(argument("count"), { one: "Card", other: "Cards" })}`,
    container: "scope",
    fields: { title: field.string(), state: field.enum(["todo", "started"]) },
    access: { permissions: ["read", "write"] },
    traits: [orderable({ within: "state", move: "write" })],
});

/** Start a card after the one another person started last. */
export async function start(client: DeviceReplica, id: string, last: string): Promise<void> {
    await client.$collection(card).move({ id, state: "started", after: last });
}
```

### Methods

Types declare the standard methods of AIP-131 to AIP-135.
Every type reads through `get` and `list`, and changes only through the methods it declares.

```ts
import { t } from "@destack/locale";
import { defineHandler, defineObject, field } from "@destack/object";

export const task = defineObject(
    {
        name: "task",
        plural: "tasks",
        title: t`Tasks`,
        fields: { title: field.string() },
        access: { permissions: ["read", "write", "manage"] },
    },
    (method) => ({
        create: method.create({ fields: ["title"] }),
        update: method.update({ permission: "manage" }),
    }),
);
```

A `list` reads every scope the caller can read with the scope `-`, such as `POST /accounts/-/spaces/query`.

Each standard method requires its standard verb, unless its options give another `permission`.

| Method        | What it does                                               | Permission |
| ------------- | ---------------------------------------------------------- | ---------- |
| `get`         | reads one object                                           | `read`     |
| `list`        | reads a page of objects                                    | `list`     |
| `create`      | creates one object                                         | `create`   |
| `createMany`  | creates one object per item                                | `create`   |
| `update`      | changes one object                                         | `write`    |
| `updateMany`  | changes every matching object                              | `write`    |
| `updateItems` | changes the listed objects at their revisions, all or none | `write`    |
| `delete`      | deletes one object                                         | `delete`   |
| `deleteMany`  | deletes every matching object                              | `delete`   |
| `copy`        | copies one object with its children                        | `read`     |

Declare permissions as a list to give each one these holders.
The enclosing object is the parent of a nested type, else the scope.

| Permission           | Holders                                         |
| -------------------- | ----------------------------------------------- |
| listed standard verb | the holders of the verb on the enclosing object |
| listed own verb      | the type's roles                                |
| undeclared `create`  | the holders of `write`                          |
| undeclared `delete`  | the holders of `write`                          |

`method.query` and `method.mutation` declare methods of a type's own.

```ts
export const report = defineObject(
    {
        name: "report",
        plural: "reports",
        title: t`Reports`,
        fields: { archivedAt: field.time().optional() },
        access: { permissions: ["write"] },
    },
    (method) => ({ archive: method.mutation({ title: t`Archive`, permission: "write" }) }),
);
```

A `where` takes a `Condition` of `@destack/db`, and so do `check` constraints, partial indexes, rollups and `propagated`.

```ts
import type { DeviceClient } from "@destack/object/device";

const chore = defineObject({
    name: "chore",
    plural: "chores",
    title: t`Chores`,
    fields: { isDone: field.boolean(), due: field.date() },
});
declare const client: DeviceClient<{ readonly chore: typeof chore }>;
declare const scope: string;

await client.chore.findMany({ scope, where: { isDone: false, due: { lt: "2027-01-01" } } });
```

`defineHandler` implements a type's own methods, and each method receives its `MethodCall`.

```ts
export const ticket = defineObject(
    {
        name: "ticket",
        plural: "tickets",
        title: t`Tickets`,
        fields: { archivedAt: field.time().optional() },
        access: { permissions: ["write"] },
    },
    (method) => ({ archive: method.mutation({ title: t`Archive`, permission: "write" }) }),
);

export default defineHandler(ticket, {
    archive: async (call) => call.update({ archivedAt: call.now }),
});
```

A handler reads the call from its fields, and reads, writes and checks permissions inside the transaction of the call.
`MethodCall.mutate` runs other calls in the same transaction, so a method that creates two objects commits both or neither.

```ts excerpt src/method/call.ts
export class MethodCall {
    /** The method's input, as its schema reads it. */
    readonly input: InputValueOf<Configuration>;
    /** The target's or created object's identifier, absent for a method on its scope. */
    readonly id: Id;
    /** The target at the start of the call, loaded for targeted methods. */
    readonly target: Target;
    /** The caller: who the call is for, who acts, and what it presented, at the call's time. */
    readonly caller: AccessContext;
    /** The scope containing the object. */
    readonly scope: string;
    /** The value the prepare phase produced. */
    readonly prepared: Prepared;
    /** The idempotency key of the call's external work. */
    readonly idempotencyKey?: string;
    /** The time of the call in UTC epoch milliseconds: its caller's. */
    get now(): number;
    /** Read through a method at another home as this store itself, before the call writes. */
    async queryRemote<Result>(call: sync.Call<Result>, home: QueryHome): Promise<Result>;
    /** Read through a method in this call's transaction as a caller. */
    async query<Result>(caller: AccessContext, call: sync.Call<Result>): Promise<Result>;
    /** Run calls in this call's transaction as a caller, returning each result in order. */
    async mutate<const Calls extends readonly sync.Call[]>(
        caller: AccessContext,
        calls: Calls,
    ): Promise<ResultsOf<Calls>>;
    /** Insert an object of the package's own type as its create method does, with its texts. */
    async insert<Inserted extends Table>(
        type: ObjectType & { readonly table: Inserted },
        values: Readonly<Partial<InsertRecord<Inserted>>>,
        texts: Readonly<Record<string, readonly TextSpan[]>> = {},
    ): Promise<SelectRecord<Inserted>>;
    /** Update the target's desired state at its revision, advancing a controlled generation. */
    async update<Recorded extends Table>(
        this: MethodCall<{ readonly table: Recorded }, unknown>,
        changes: Readonly<Partial<InsertRecord<Recorded>>>,
    ): Promise<SelectRecord<Recorded>>;
    /** Delete the target at the loaded revision. */
    async remove(this: MethodCall<{ readonly table: Table }, unknown>): Promise<void>;
    /** Decide whether the caller has a permission on an object, refusing a prediction. */
    check(permission: PermissionReference, target: ObjectReference): Promise<Decision>;
    /** Require the caller to have a permission on an object, refusing a prediction. */
    require(permission: PermissionReference, target: ObjectReference): Promise<void>;
    /** Decide whether another subject has a permission on an object now. */
    async permits(
        subject: Subject,
        permission: PermissionReference,
        target: ObjectReference,
    ): Promise<boolean>;
}
```

A method implementation gives one handler, or these phases in order.

| Phase       | Where it runs                                      | What it does                                                        |
| ----------- | -------------------------------------------------- | ------------------------------------------------------------------- |
| `authorize` | the server or a sandbox                            | refuses the call before any outside work                            |
| `relate`    | the server or a sandbox                            | sets the owner of a new object and its first relations              |
| `expand`    | the server or a sandbox                            | lists the calls to run first                                        |
| `prepare`   | the server or a sandbox                            | does outside work under the idempotency key, and is never predicted |
| `handle`    | the server, a sandbox, or a client as a prediction | writes the rows, with `next()` for the standard behaviour           |
| `confirm`   | the server                                         | finishes the outside work after the transaction, at least once      |
| `cancel`    | the server                                         | undoes the outside work after the transaction, at least once        |

`method.copy()` copies an object with its declared fields, texts and fresh numbers, the given fields over them.
Children come along when their type declares `copy`, and references inside the copied tree point at the copies.

```ts
import { nested, template, templated } from "@destack/object";

const issue = defineObject(
    {
        name: "issue",
        plural: "issues",
        title: t`Issues`,
        fields: { title: field.string(), assignee: field.reference().optional() },
        access: { permissions: ["read", "write"] },
        traits: [nested({ in: "self", optional: true, add: "write" }), templated({ by: "write" })],
    },
    (method) => ({ create: method.create(), copy: method.copy() }),
);
declare const issues: DeviceClient<{
    readonly issue: typeof issue;
    readonly template: typeof template;
}>;
declare const launch: { readonly id: string };

// duplicate an issue with its sub-issues, under a new title
await issues.issue.copy({ scope, id: launch.id, title: "Launch v2" });
```

`saveTemplate` on a `templated` type copies an object and its children into a template, out of lists and numbers.
`create` with a `template` copies them back as live objects, over the template's `values` with each `{ variable }` bound and the given fields over both.

```ts
// save an issue as a template each use assigns to its creator, then create from it
const plan = await issues.issue.saveTemplate({
    scope,
    id: launch.id,
    title: "Launch plan",
    values: { assignee: { placeholder: "me" } },
});
await issues.issue.create({ scope, template: plan, title: "Launch v3" });
```

### Controllers

A `controlled` type has controllers that act on each change, like Kubernetes controllers.
Each change raises the record's `generation`, and each controller decides its own condition at that generation.

```json
{
    "generation": 3,
    "conditions": {
        "deployed": {
            "status": "unknown",
            "reason": "Certifying",
            "message": "waiting for the certificate",
            "observedGeneration": 3,
            "changedAt": 1764921600000
        }
    },
    "released": []
}
```

A condition describes a state that is true when good, such as `deployed`, and a controller describes its work, such as `deploy`.
The trait's `conditions` maps each condition to its controller, and a package exports each as a constant, such as `PROVISIONED_CONDITION`.

| Condition                    | Counts toward progress                                    |
| ---------------------------- | --------------------------------------------------------- |
| listed in `conditions`       | at every generation, as `waiting` while missing or behind |
| any other, such as `claimed` | only at the generation it was decided at                  |

A controller writes its condition with `observe`, and a pass that writes none reports `true` with the reason `SYNCED`.
(A failed pass reports `false` with the error's reason.)

| Call                                              | What it does                                         |
| ------------------------------------------------- | ---------------------------------------------------- |
| `reconciliation.observe(type, row, { decision })` | writes the controller's condition                    |
| `reconciliation.observe(type, row, { fields })`   | writes fields only the controller writes, like `url` |
| `type.call("finalize", { ...target, finalizer })` | releases a deleted record as one finalizer           |

`ObjectType.progress` reads how far a record is, and `ObjectType.cause` returns the condition that blocks it from `current`.
The first row that matches a counted condition decides the overall condition.

| Condition                               | Progress   |
| --------------------------------------- | ---------- |
| missing, or `observedGeneration` behind | `waiting`  |
| `status: "false"`                       | `failed`   |
| `reason: "AwaitingApproval"`            | `approval` |
| `status: "unknown"`                     | `waiting`  |
| `status: "true"`                        | `current`  |

A deleted record stays until each of its finalizers, controllers that decide a condition, calls `finalize`.
The record's `released` lists the ones that did, and a type without finalizers deletes its records at once.

```ts
import { t } from "@destack/locale";
import { controlled } from "@destack/object";

// keep a deleted site until the deploy controller removes its deployment
controlled({
    conditions: { deployed: { controller: "deploy", title: t.context("label")`Setup` } },
    finalizers: ["deploy"],
});
```

### Clients

A client calls the same methods on a device, over HTTP and on a server.
The client follows reads live, and resolves each write twice: once predicted locally, and once from the home.

| Call                                        | What it gives                                          |
| ------------------------------------------- | ------------------------------------------------------ |
| `await client.task.findMany(query)`         | the matching objects, once                             |
| `client.task.findMany(query).watch(signal)` | the matching objects, after each change                |
| `client.task.findMany(query).subscribe()`   | the matching objects and their log position, each time |
| `await client.task.update(input)`           | the result from the home                               |
| `await client.task.update(input).predicted` | the predicted result, once its reads show it           |

`field.text(types)` declares a collaborative text, and `client.$text` opens it as a `TextDocument`.
The document shows each change at once, and sends it through the `edit` method of the object.

```ts
import { argument, plural, t } from "@destack/locale";
import { defineObject, field, RICH_TEXT, TextType } from "@destack/object";
import type { DeviceClient } from "@destack/object/device";

// declare pages with a rich body
const page = defineObject(
    {
        name: "page",
        plural: "pages",
        title: t`${plural(argument("count"), { one: "Page", other: "Pages" })}`,
        container: "scope",
        fields: { title: field.string(), body: field.text(RICH_TEXT) },
        access: { permissions: ["read", "write"] },
    },
    (method) => ({ get: method.get(), update: method.update() }),
);

/** Type a line into a page's body and bold its first word. */
export async function write(client: DeviceClient<{ readonly page: typeof page }>, id: string) {
    // type the line and bold "Ship" in one transaction, then wait for the store
    const body = client.$text(page, id, "body");
    await body.ready;
    await body.edit((transaction) => {
        transaction.change({ from: 0, to: 0, insert: "Ship the release" });
        transaction.mark(0, 4, TextType.bold, true);
    });
    await body.close();
}
// body: [{ text: "Ship", marks: { bold: true } }, { text: " the release" }]
```

`field.file(limits)` stores a sent file as an `ObjectFile`.
The bytes stay in the store's blobs as long as a row, its history or an undo still has the file.

```ts
const photo = field.file({ accept: ["image/*"], size: 20_000_000 });
```

A reader learns the size, name, type and image size of a file without reading its parts, and the signature proves the store took the parts.

```ts excerpt src/file/file.ts
/** A file a field has: its parts in order, and what its reader learns without reading them. */
const objectFile = schema.object({
    /** The blobs of its parts, each `PART_BYTES` long but the last. */
    parts: schema.array(Digest),
    /** Its size in bytes. */
    size: schema.number().int().nonnegative(),
    /** Its name, such as `lisbon.jpg`. */
    name: schema.string().max(MAX_NAME_LENGTH).regex(NAME),
    /** Its media type, such as `image/jpeg`. */
    type: schema.string().max(MAX_TYPE_LENGTH).regex(MEDIA_TYPE),
    /** Its size in pixels, null for another file than an image. */
    image: ImageSize.nullable(),
    /** The signature of the store whose bytes it has, over everything else. */
    signature: schema.base64(),
});
```

You send a file in parts below the mount of the package, and a field takes only files that the store signed.
Any signed-in caller can send parts within a rate, and a write to the field takes its own permission.

| Request                                       | What it does                                    |
| --------------------------------------------- | ----------------------------------------------- |
| `PUT /store/file/<digest>`                    | takes one part and returns it signed            |
| `POST /store/file`                            | makes a file from its parts                     |
| `GET /store/file/<scope>/<type>/<id>/<field>` | returns the file of an object, whole or a range |

`client.$undoStack` undoes and redoes the changes of the client, each against the object as it is now.
A change joins the open group when it follows the previous one within 500 ms and composes with it.

```ts
import type { ObjectType } from "@destack/object";

declare const client: DeviceClient<{ readonly task: ObjectType }>;

await client.$undoStack.undo();
```

Every verb acts on the changes of this client only, and leaves the changes of others in place.

```ts excerpt src/client/undo.ts
export class UndoStack {
    /** Undo the client's latest group, predicting false when none is left. */
    undo(): Submission<boolean>;
    /** Redo the client's latest undone group, predicting false when none is left. */
    redo(): Submission<boolean>;
    /** Close the open group, so the next mutation starts a new one. */
    close(): Promise<void>;
}
```

Each method decides when a change composes with the previous one.

| Method                  | Composes when                                       |
| ----------------------- | --------------------------------------------------- |
| `update`                | it changes the same object                          |
| `move`                  | it moves the same object                            |
| text `edit`             | it types or deletes next to the previous characters |
| `mutation({ compose })` | its `compose` returns one step for both             |
| any other method        | never                                               |

#### Formats

A connection offers the [format](../schema#format) of the store as a WebSocket subprotocol, and the server selects it at the upgrade or refuses the socket.

| Format                 | Declared as    | What it covers                                                     | What another number does                            |
| ---------------------- | -------------- | ------------------------------------------------------------------ | --------------------------------------------------- |
| `destack.object.store` | `STORE_FORMAT` | the store's procedures, the liveness frames and the refusal socket | the server refuses with `connection is unavailable` |

#### Call headers

A call states what its caller was built against in two headers, and the handler converts the input or refuses the call.

| Header            | What it states                       | What the handler does                                                                  |
| ----------------- | ------------------------------------ | -------------------------------------------------------------------------------------- |
| `Destack-Version` | the release of the called package    | refuses a missing one, one that is not a version, and one before the package's `since` |
| `Destack-Edition` | the edition of the procedure's input | converts an older input through each later edition, and refuses a later edition        |

### Actions

`defineAction(definition)` declares an operation for people, like a VS Code command.
With a `call` it calls a method of any package, and without one a view handles it.

```ts
import { t } from "@destack/locale";
import { defineAction, type ObjectType, Place, selected } from "@destack/object";

declare const list: ObjectType;

export const archive = defineAction({
    name: "list.archive",
    title: t`Archive`,
    icon: "archive",
    keybinding: "mod+shift+a",
    input: { lists: selected(list) },
    call: ({ lists }) => lists.prepare("archive", {}),
});
```

Only `name`, `title` and `icon` are required; menus, the palette and the command line read the rest.

A menu also lists what a type's own methods and fields offer:

| What a type declares                                    | A menu shows it                                       |
| ------------------------------------------------------- | ----------------------------------------------------- |
| a built-in method, such as `delete`                     | with its `title` and `icon`, else those of its kind   |
| a `mutation` or `query` with a `title`                  | with the `icon` it needs, unless it is `isHidden`     |
| a state, person, object, date, time or duration field   | as a pick of the value                                |
| a `boolean` field                                       | as a pick of the value                                |
| an `enum` field, or a `boolean` one with titled choices | as a pick of the value, with an icon in its `labeled` |
| a text, number or JSON field                            | never: a person edits it in place                     |

Each action is one value of this type:

```ts excerpt src/declare/action.ts
/** An action as its package defines it: an operation calling a method, or one a view handles. */
export interface ActionDefinition<
    Inputs extends ActionInputs = ActionInputs,
    Keys extends string = Shortcut,
    Mac extends string = Keys,
> {
    /** The name, unique among the package's actions. */
    readonly name: string;
    /** The title in menus, the command palette and the command line. */
    readonly title: Message;
    /** The icon beside the title in menus, toolbars and the command palette. */
    readonly icon: IconName;
    /** One sentence on what the action does, which tooltips and the command palette show. */
    readonly description?: Message;
    /** The sentence for an action with its inputs, such as a confirmation, its title by default. */
    readonly summary?: Message<keyof Inputs & string>;
    /** The group the command palette shows the title under, such as `Git` in `Git: Commit`. */
    readonly category?: Message;
    /** The further words a search finds the action by. */
    readonly keywords?: Message;
    /** The key combinations that run it until a person chooses others, with any input values. */
    readonly keybinding?: ActionKeybindingDefinition<Keys, Mac, Partial<ValuesOf<Inputs>>>;
    /** Where focus may be for the keys to run it, outside form fields by default. */
    readonly focus?: ActionFocus;
    /** Whether undo cannot take it back, which menus mark, a method's own by default. */
    readonly isDestructive?: boolean;
    /** Whether it takes what it runs on out of view, as its call or a destructive one does. */
    readonly isRemoval?: boolean;
    /** Whether a person runs it for several choices in a row, its list staying open. */
    readonly isRepeated?: boolean;
    /** The inputs, by name, none by default. */
    readonly input?: Inputs;
    /** The method it calls, reading its inputs, absent for an action the open view handles. */
    readonly call?: (variables: VariablesOf<Inputs>) => ActionTemplate;
}
```

`keybinding` is one key combination or several, and it can differ on Macs.
Menus show the first combination, and the choice of a person replaces them all.

| Keybinding                                        | Runs the action on                                 |
| ------------------------------------------------- | -------------------------------------------------- |
| `"mod+shift+g"`                                   | Command+Shift+G on Macs, Control+Shift+G elsewhere |
| `["plus", "="]`                                   | Plus or Equals                                     |
| `"g m"`                                           | G, then M                                          |
| `{ key: "delete", mac: ["backspace", "delete"] }` | Delete, and on Macs Backspace or Delete            |

An action takes each input from the place the person is in, else from what the caller gives, else from the person.
`.optional()` makes any of these inputs optional.

| Input                                    | What it takes                              |
| ---------------------------------------- | ------------------------------------------ |
| `selected(type)`                         | the selected objects, else the current one |
| `current(type)`                          | the object the person is at                |
| `picked(type)`                           | a picked object                            |
| `field.…`, `schema.…`                    | a value from the person                    |
| `defineVariable({ name, label, value })` | a value from a place                       |

`me`, `space` and `now` are always known, and an action takes them without asking.

| Input   | What it is |
| ------- | ---------- |
| `me`    | the person |
| `space` | the space  |
| `now`   | the time   |

A `Place` gives the actions inside a part of a page where the person is, like the target of a context menu.
For example, a task row gives its task as the current one with `place` of `@destack/view`, and `setStatus` on that row then runs on that task.

```ts
declare const task: ObjectType;
declare const scope: string;
declare const id: string;

const place = Place.current(task.reference(scope, id));
```

An input reads the nearest place around the focus that has a value for it.

```ts excerpt src/declare/place.ts
export class Place {
    /** Create a place with current objects, the last one of each type. */
    static current(...references: readonly ObjectReference[]): Place;
    /** Create a place with objects: a single one is current, several are selected. */
    static objects(references: readonly ObjectReference[]): Place;
    /** Create a place with selected objects, each with those of its type. */
    static selected(references: readonly ObjectReference[]): Place;
    /** Give a key too, with a value that may still load. */
    with<const Value>(key: PlaceValue<Value>, value: () => Readonly<Value> & JsonValue): Place;
}
```

### Packages

`definePackage(definition)` declares a package and how people recognize it, and `defineServer(handle, definition)` declares what its server runs.

```ts
import { t } from "@destack/locale";
import { definePackage, type ObjectDeclaration } from "@destack/object";

declare const project: ObjectDeclaration;
declare const task: ObjectDeclaration;

const tasks = definePackage({
    title: t`Tasks`,
    description: t`Track tasks in projects.`,
    icon: "square-check",
    color: "blue",
    objects: [project, task],
});
```

The code of a method runs on the person's device and a server, or on a server alone.

| Place                      | Declared with   | What runs it                      | What it contains                            |
| -------------------------- | --------------- | --------------------------------- | ------------------------------------------- |
| `object/<type>.handler.ts` | `defineHandler` | the person's device, and a server | what a device predicts                      |
| `server/`                  | `defineServer`  | a server                          | work with keys, networks and jobs over time |

A build refuses a page that imports a handler.

Only `title`, `description` and `icon` are required: the `PackageIdentity` that people recognize a package by.

```ts excerpt src/declare/package.ts
/** How people recognise a package: its title, description and icon. */
export interface PackageIdentity {
    /** The package's name as people read it, such as on its app's tile and in a launcher. */
    readonly title: Message;
    /** What the package does, in one sentence, such as under its title when installing it. */
    readonly description: Message;
    /** The icon its app's tile draws, such as `calendar`. */
    readonly icon: IconName;
}

/** What a package declares: its objects, views and mounts, and what its installations bind. */
export interface PackageOptions {
    /** The object types the package serves, each routed by its name. */
    readonly objects?: readonly ObjectDeclaration[];
    /** The tables the package stores below its objects, such as protocol records. */
    readonly tables?: readonly Table[];
    /** The other packages whose objects and mounts the package serves, such as a registry. */
    readonly protocols?: readonly Package[];
    /** The views the package offers. */
    readonly views?: readonly PackageView[];
    /** The actions the package declares: its objects' method calls, and its views' operations. */
    readonly actions?: readonly Action[];
    /** The mounts serving protocols others define below the package. */
    readonly mounts?: readonly MountDeclaration[];
    /** The resources the package uses and the secrets it reads. */
    readonly resources?: readonly (ResourceRequirement | Declaration)[];
    /** What its installations can do, each with its name and what it needs. */
    readonly capabilities?: readonly (Capability & { readonly name: string })[];
    /** The reasons the package fails with, which its manifest lists. */
    readonly errors?: PackageErrors;
    /** The oldest caller release the package serves, every release when absent. */
    readonly since?: Version;
}
```

`type.displays` lists the displays of a type, and layouts show objects through them.
A layout with `children: "tree"` nests a list's or a table's objects under their parents by `type.nesting`, an `ObjectNesting`.

| Display                 | What it shows                 | Which types support it                             |
| ----------------------- | ----------------------------- | -------------------------------------------------- |
| `ObjectTableDisplay`    | a row per object              | every type                                         |
| `ObjectBoardDisplay`    | a column of objects per value | a type with an enum, a state or ordered references |
| `ObjectCalendarDisplay` | objects on their days         | a type with a time field                           |
| `ObjectTimelineDisplay` | objects along a time axis     | a type that declares a timeline                    |
| `ObjectGalleryDisplay`  | a card per object             | a type with a cover                                |

#### Workload protocol

A host and the runner of a sandbox speak one protocol, and both the host's start and the runner's reply state its [format](../schema#format).
A runner that does not read the format of a start replies with a `WorkloadRefusal` in place of its `WorkloadReady`, and does not run the workload.

| Format                    | Declared as       | What it covers                                                             | What another number does                                       |
| ------------------------- | ----------------- | -------------------------------------------------------------------------- | -------------------------------------------------------------- |
| `destack.object.workload` | `WORKLOAD_FORMAT` | every request of `WORKLOAD_METHODS` and every header of `WORKLOAD_HEADERS` | the runner refuses the start, and the host reports the refusal |

`WORKLOAD_METHODS` lists the requests, each with the side that sends it.

| Request   | From   | What it does                                                 |
| --------- | ------ | ------------------------------------------------------------ |
| `start`   | host   | starts the workload, its reply stating its format or refusal |
| `stop`    | host   | drains the workload and forgets its start                    |
| `alarm`   | host   | rings the instance's alarm                                   |
| `handler` | host   | runs one handler of a call                                   |
| `view`    | host   | renders a view as its visitor                                |
| `socket`  | host   | hands an open socket's message or close to its instance      |
| `build`   | runner | reads a file of the build through the host                   |
| `egress`  | runner | calls an address through the host as the installation        |

### Webhooks

`defineWebhook(definition)` declares a mount at `/webhooks/<name>` that other services deliver to, and `WebhookServer` verifies each delivery before your code takes it.

```ts
import { defineWebhook, StandardSignature, type WebhookReceive } from "@destack/object";
import { WebhookServer } from "@destack/object/server";
import type { ServerContext } from "@destack/object/workload";
import type { ResourceHandle, Secret } from "@destack/resource";

declare const secret: ResourceHandle<Secret>;
declare const context: ServerContext;
declare const receive: WebhookReceive;

// declare the webhook, one URL per account
const payments = defineWebhook({
    name: "payments",
    template: "/{account}",
    signature: new StandardSignature(),
    secret,
});

// serve it for an installation
const server = new WebhookServer(payments, receive, context);
```

The signature scheme says how a sender proves itself.
Without a `secret`, `WebhookServer.secret(path)` derives one for each path, which you give to the sender.

| Scheme              | What the sender sends                        | What gives the identifier of a delivery |
| ------------------- | -------------------------------------------- | --------------------------------------- |
| `StandardSignature` | an HMAC of the identifier, time and body     | the `webhook-id` header                 |
| `TokenSignature`    | the secret itself, for senders without HMACs | the headers of `id`                     |

## Examples

### Address a board by its name

`key` lets calls address an object by a field.
The value is unique among the live objects of its scope, and deleting the object frees it.

```ts
import { argument, plural, t } from "@destack/locale";
import { defineObject, field, trashable, shareable } from "@destack/object";
import type { DeviceClient } from "@destack/object/device";

// declare projects, each a scope
const project = defineObject({
    name: "project",
    plural: "projects",
    title: t`${plural(argument("count"), { one: "Project", other: "Projects" })}`,
    container: "scope",
    fields: { name: field.string() },
});

// declare shareable boards named uniquely within their project, restorable for 30 days
const board = defineObject(
    {
        name: "board",
        plural: "boards",
        title: t`${plural(argument("count"), { one: "Board", other: "Boards" })}`,
        scope: project,
        key: "name",
        fields: { name: field.string() },
        traits: [shareable({}), trashable({ by: "write" })],
    },
    (method) => ({
        get: method.get(),
        create: method.create({ fields: ["name"] }),
    }),
);

/** Get the roadmap board by its name, delete it, and create a new one under the same name. */
export async function replaceRoadmap(
    client: DeviceClient<{ readonly board: typeof board }>,
    projectId: string,
) {
    const roadmap = await client.board.get({ scope: projectId, id: "roadmap" });
    await client.board.delete({ projectId, id: roadmap.id });

    return await client.board.create({ projectId, name: "roadmap" });
}
```

### Guard a field

A guarded field needs its own permission to read, beyond the object's.

```ts
import { argument, plural, t } from "@destack/locale";
import { defineObject, field } from "@destack/object";

// show cards' titles to readers, and their notes only to managers
export const card = defineObject({
    name: "card",
    plural: "cards",
    title: t`${plural(argument("count"), { one: "Card", other: "Cards" })}`,
    container: "scope",
    fields: {
        title: field.string(),
        note: field.string().optional().guard({ read: "manage" }),
    },
    access: { permissions: ["read", "manage"] },
});
```

### Number issues per team

`numbered` issues each number once in the store, and gives objects identifiers such as `TRK-214`.

```ts
import { argument, plural, t } from "@destack/locale";
import { defineObject, field, numbered, Numbered } from "@destack/object";
import type { DeviceClient } from "@destack/object/device";
import type { Snapshot } from "@destack/db/database";
import type { Identifier } from "@destack/schema";
import type { ObjectReference } from "@destack/sync";

// address teams by their key, such as TRK
const team = defineObject({
    name: "team",
    plural: "teams",
    title: t`${plural(argument("count"), { one: "Team", other: "Teams" })}`,
    container: "scope",
    key: "key",
    fields: { key: field.string() },
});

// number issues across the scope, as TRK-214 from the team's current key
const issue = defineObject(
    {
        name: "issue",
        plural: "issues",
        title: t`${plural(argument("count"), { one: "Issue", other: "Issues" })}`,
        container: "scope",
        fields: { team: field.reference(team, { delete: "restrict" }), title: field.string() },
        access: { permissions: ["read", "write"] },
        traits: [numbered({ key: "team", identifier: "live" })],
    },
    (method) => ({ create: method.create() }),
);

// number invoices once finalized, their identifier printed as INV-ACME-1 for good
const invoice = defineObject({
    name: "invoice",
    plural: "invoices",
    title: t`${plural(argument("count"), { one: "Invoice", other: "Invoices" })}`,
    container: "scope",
    fields: {
        team: field.reference(team, { delete: "restrict" }),
        status: field.state({
            initial: "draft",
            final: [],
            transitions: { finalize: { from: ["draft"], to: "open", permission: "write" } },
        }),
    },
    access: { permissions: ["read", "write"] },
    traits: [numbered({ within: "team", at: "finalize", identifier: "frozen", prefix: "INV-" })],
});

/** File an issue, and read its identifier. */
export async function file(
    client: DeviceClient<{ readonly issue: typeof issue }>,
    scope: string,
    team: ObjectReference & { readonly id: Identifier<"team"> },
) {
    const filed = await client.issue.create({ scope, team, title: "Usage" });

    return filed.identifier;
}

/** Open an issue by its identifier, also one it had before it moved. */
export async function open(scope: string, named: string, reader: Pick<Snapshot, "read">) {
    return await Numbered.find(issue, scope, named, reader);
}
```

### Share an object

`shareable` gives a type its share roles, and the `relationship` type's `create`, `update` and `delete` grant, change and revoke access.
A relationship lives in the object's scope, or in the object itself for a partition.

```ts
import { argument, plural, t } from "@destack/locale";
import { principal } from "@destack/access";
import { defineObject, field, shareable } from "@destack/object";
import type { ObjectClient, ObjectsOf } from "@destack/object/client";
import type objectPackage from "@destack/object/package";

// declare shareable notebooks
const notebook = defineObject({
    name: "notebook",
    plural: "notebooks",
    title: t`${plural(argument("count"), { one: "Notebook", other: "Notebooks" })}`,
    container: "scope",
    fields: { name: field.string() },
    traits: [shareable({})],
});

/** Let Bob edit a notebook. */
export async function shareWithBob(
    client: ObjectClient<ObjectsOf<typeof objectPackage>>,
    scope: string,
    notebookId: string,
    bob: string,
) {
    await client.relationship.create({
        object: notebook.reference(scope, notebookId),
        relation: "editor",
        subject: principal.user.reference("universe", bob),
    });
}
```

### Ask for access

A person who opens a shareable object by its identifier without access learns that it exists, and asks for a role below owner with `accessRequest`.
Whoever shares the object answers with `approve`, which shares it, or `reject`.

```ts
import { Role } from "@destack/access";
import { accessRequest } from "@destack/object";
import type { ObjectReference } from "@destack/sync";

/** Ask to view an object. */
export function ask({ scope, ...object }: ObjectReference) {
    return accessRequest.call("create", { ...accessRequest.in(scope), object, role: Role.VIEWER });
}
```

### Convert stored rows

`convert` reads the rows and inputs of an earlier edition into the current fields, a change only into those whose sources it gives.
Editions only go forward, and the outputs of a type only gain fields.

```ts
import { Expression } from "@destack/db";
import { argument, plural, t } from "@destack/locale";
import { defineObject, field } from "@destack/object";

// read the old name column as the new field, and derive the label from the kind the edition removes
export const contact = defineObject({
    name: "contact",
    plural: "contacts",
    title: t`${plural(argument("count"), { one: "Contact", other: "Contacts" })}`,
    container: "scope",
    fields: { fullName: field.string(), label: field.string() },
    convert: {
        2: {
            fullName: Expression.column("name"),
            label: Expression.case(
                Expression.column("kind"),
                [{ when: "lead", then: Expression.literal("Lead") }],
                Expression.literal("Other"),
            ),
        },
    },
});
```

### Nest notes with a count and a trash

`nested` puts notes inside a notebook, `field.rollup` counts them, and `trashable` retains deleted notes for 30 days.

```ts
import { argument, plural, t } from "@destack/locale";
import { defineObject, field, nested, trashable } from "@destack/object";

// declare notebooks with a count of their live notes
const notebook = defineObject({
    name: "notebook",
    plural: "notebooks",
    title: t`${plural(argument("count"), { one: "Notebook", other: "Notebooks" })}`,
    container: "scope",
    access: { permissions: ["write"] },
    fields: {
        name: field.string(),
        noteCount: field.rollup("count", "notes", { where: { deletedAt: { isNull: true } } }),
    },
});

// declare notes in notebooks, restorable for 30 days
export const note = defineObject({
    name: "note",
    plural: "notes",
    title: t`${plural(argument("count"), { one: "Note", other: "Notes" })}`,
    scope: notebook,
    fields: { title: field.string().default("") },
    traits: [nested({ in: notebook, delete: "cascade", add: "write" }), trashable({ by: "write" })],
});
```

### Make an email a task

`extend` makes an email a task.

```ts
import { principal, through, union } from "@destack/access";
import { argument, plural, t } from "@destack/locale";
import { defineObject, field, nested } from "@destack/object";
import type { DeviceClient } from "@destack/object/device";

/** A task, on its own or extending another object. */
export const task = defineObject(
    {
        name: "task",
        plural: "tasks",
        title: t`${plural(argument("count"), { one: "Task", other: "Tasks" })}`,
        scope: [principal.space],
        fields: { title: field.string(), isDone: field.boolean().default(false) },
        access: {
            permissions: {
                read: union(through("parent", "read"), through("scope", "read")),
                write: union(through("parent", "write"), through("scope", "write")),
            },
        },
        traits: [nested({ in: "any", once: true, optional: true, add: "write" })],
    },
    (method) => ({ create: method.create() }),
);

/** An email, which can be a task. */
export const email = defineObject(
    {
        name: "email",
        plural: "emails",
        title: t`${plural(argument("count"), { one: "Email", other: "Emails" })}`,
        scope: [principal.space],
        fields: { subject: field.string() },
        access: { permissions: ["read", "write"] },
        attachments: [task.extend({ by: "write" })],
    },
    (method) => ({ create: method.create() }),
);

/** Make an email a task, and list the emails whose task is open. */
export async function payInvoice(
    client: DeviceClient<{ readonly email: typeof email; readonly task: typeof task }>,
    scope: string,
) {
    const invoice = await client.email.create({ scope, subject: "Invoice" });
    await client.task.create({ scope, parent: email.reference(scope, invoice.id), title: "Pay" });

    return await client.email.findMany({ scope, where: { task: { isDone: false } } });
}
```

### Link tasks

`link` relates any two objects, as its `kind` states: directly, by a mention or embed in the parent's text, or by a kind the parent's type adds.
A relation with fields or rules of its own, such as a blocker that must finish first, is its own type instead.

```ts
import { principal } from "@destack/access";
import { argument, plural, t } from "@destack/locale";
import { defineObject, field, link } from "@destack/object";
import type { DeviceClient } from "@destack/object/device";
import type { Identifier } from "@destack/schema";

/** A task in a space. */
export const task = defineObject(
    {
        name: "task",
        plural: "tasks",
        title: t`${plural(argument("count"), { one: "Task", other: "Tasks" })}`,
        scope: [principal.space],
        fields: { title: field.string() },
        access: { permissions: ["read", "write", "link"] },
    },
    (method) => ({ create: method.create() }),
);

/** Link one task to another, then read the other with its backlinks. */
export async function relate(
    client: DeviceClient<{ readonly link: typeof link; readonly task: typeof task }>,
    scope: string,
    release: Identifier<"task">,
    launch: Identifier<"task">,
) {
    await client.link.create({
        scope,
        parent: task.reference(scope, release),
        target: task.reference(scope, launch),
    });

    return await client.task.findMany({ scope, where: { id: launch }, with: { backlinks: true } });
}
```

### Add a method

A type declares its own method for changes beyond `update`.
A `where` condition limits the method to the objects that meet it: people see the method offered only there, and a call on another object fails.

```ts
import { argument, plural, t } from "@destack/locale";
import { defineHandler, defineObject, field, shareable } from "@destack/object";

// declare lists, archived by their own method
export const list = defineObject(
    {
        name: "list",
        plural: "lists",
        title: t`${plural(argument("count"), { one: "List", other: "Lists" })}`,
        container: "scope",
        fields: { name: field.string(), archivedAt: field.time().optional() },
        traits: [shareable({})],
    },
    (method) => ({
        archive: method.mutation({
            title: t`Archive`,
            permission: "write",
            where: { archivedAt: { isNull: true } },
        }),
    }),
);

// archive a list, on the person's device at once and then in the space
export default defineHandler(list, {
    archive: async (call) => call.update({ archivedAt: call.now }),
});
```

### Deploy sites with a controller

A controller deploys each site, waits on its certificate, and removes the deployment of a deleted site.

```ts
import { argument, plural, t } from "@destack/locale";
import { controlled, defineObject, field, type ObjectServer } from "@destack/object";

declare function deploy(domain: string): Promise<string>;
declare function undeploy(domain: string): Promise<void>;
declare function isCertified(domain: string): Promise<boolean>;

// declare sites, deployed by the deploy controller, which also releases deleted sites
export const site = defineObject(
    {
        name: "site",
        plural: "sites",
        title: t`${plural(argument("count"), { one: "Site", other: "Sites" })}`,
        container: "scope",
        fields: { domain: field.string(), url: field.string().optional() },
        access: { permissions: ["write", "control"] },
        traits: [
            controlled({
                conditions: {
                    deployed: { controller: "deploy", title: t.context("label")`Setup` },
                },
                finalizers: ["deploy"],
            }),
        ],
    },
    (method) => ({
        create: method.create(),
        update: method.update({ fields: ["domain"] }),
        delete: method.delete(),
    }),
);

export const siteServer: ObjectServer<typeof site> = {
    controllers: [
        {
            name: "deploy",
            reconcile: async (reconciliation) => {
                for (const row of reconciliation.rows) {
                    // release a deleted site once its deployment is gone
                    if (row.deletedAt !== null) {
                        await undeploy(row.domain);
                        await reconciliation.mutate([
                            site.call("finalize", { ...site.target(row), finalizer: "deploy" }),
                        ]);
                    }
                    // wait on the certificate
                    else if (!(await isCertified(row.domain))) {
                        const decision = {
                            status: "unknown",
                            reason: "Certifying",
                            message: "",
                        } as const;
                        await reconciliation.observe(site, row, { decision });
                    }
                    // deploy, and record the URL
                    else {
                        const url = await deploy(row.domain);
                        await reconciliation.observe(site, row, { fields: { url } });
                    }
                }
            },
        },
    ],
};
```

### Create or update by a unique key

`onConflict` finds the existing object with the same `key` and changes the fields in `update`.

```ts
import { argument, plural, t } from "@destack/locale";
import { defineObject, field } from "@destack/object";

const badge = defineObject(
    {
        name: "badge",
        plural: "badges",
        title: t`${plural(argument("count"), { one: "Badge", other: "Badges" })}`,
        container: "scope",
        fields: { label: field.string(), color: field.string() },
        constraints: { label: { kind: "unique", on: ["scope", "label"] } },
        access: { permissions: ["write"] },
    },
    // update the color when the label exists, like onConflictDoUpdate in Drizzle
    (method) => ({
        create: method.create({
            onConflict: { key: "label", update: ["color"] },
        }),
    }),
);
```

### Run outside work in a method

A method reserves outside work in `prepare`, records it in `handle`, and confirms or cancels it once its transaction ends.

```ts
import { argument, plural, t } from "@destack/locale";
import { defineObject, field, type ObjectServer, shareable } from "@destack/object";
import { schema } from "@destack/schema";

/** A print service that reserves, confirms and cancels prints by key. */
interface Printer {
    /** Reserve a print once per key, returning its identifier. */
    readonly reserve: (key: string, text: string) => Promise<string>;
    /** Print a reserved print. */
    readonly confirm: (id: string) => Promise<void>;
    /** Drop a reservation by its key. */
    readonly cancel: (key: string) => Promise<void>;
}

export const label = defineObject(
    {
        name: "label",
        plural: "labels",
        title: t`${plural(argument("count"), { one: "Label", other: "Labels" })}`,
        container: "scope",
        fields: { text: field.string(), printId: field.string().optional() },
        traits: [shareable({})],
    },
    (method) => ({
        print: method.mutation({
            title: t`Print`,
            permission: "write",
            prepared: schema.string(),
        }),
    }),
);

/** Print labels through a print service, which only the server reaches. */
export function labelServer(printer: Printer): ObjectServer<typeof label> {
    return {
        methods: {
            print: {
                // reserve the print outside the transaction, once per call
                prepare: async (call) =>
                    await printer.reserve(call.idempotencyKey, call.target.text),
                // record the reserved print inside the transaction
                handle: async (call) => await call.update({ printId: call.prepared }),
                // print it once the transaction committed
                confirm: async (_call, printId) => await printer.confirm(printId),
                // drop the reservation by its key once the transaction failed
                cancel: async (call) => await printer.cancel(call.idempotencyKey),
            },
        },
    };
}
```

### Search, filter and order

`searchable` indexes text, and `list` combines a `SEARCH` with other conditions.

```ts
import { argument, plural, t } from "@destack/locale";
import { defineObject, field, searchable } from "@destack/object";
import type { DeviceClient } from "@destack/object/device";

// declare articles searched by title
const article = defineObject({
    name: "article",
    plural: "articles",
    title: t`${plural(argument("count"), { one: "Article", other: "Articles" })}`,
    container: "scope",
    fields: { title: field.string(), status: field.enum(["draft", "published"]) },
    traits: [searchable({ text: ["title"], sort: ["title"] })],
});

/** Find the published articles about Ada, by title. */
export async function findAboutAda(
    client: DeviceClient<{ readonly article: typeof article }>,
    scope: string,
) {
    return await client.article.findMany({
        scope,
        where: { AND: [{ SEARCH: "ada" }, { status: "published" }] },
        orderBy: { title: "asc" },
    });
}
```

### Follow a query and write offline

A `DeviceReplica` copies a scope into a local database, so you follow queries live and write offline.

```ts
import { argument, plural, t } from "@destack/locale";
import { defineObject, field } from "@destack/object";
import type { DeviceClient } from "@destack/object/device";

// declare notes that can be starred
const note = defineObject(
    {
        name: "note",
        plural: "notes",
        title: t`${plural(argument("count"), { one: "Note", other: "Notes" })}`,
        container: "scope",
        fields: { title: field.string(), starred: field.boolean().default(false) },
        access: { permissions: ["read", "write"] },
    },
    (method) => ({ list: method.list(), update: method.update() }),
);

/** Print the note titles as they change, star a note, and undo it. */
export async function starAndUndo(
    client: DeviceClient<{ readonly note: typeof note }>,
    id: string,
    signal: AbortSignal,
) {
    // follow the notes in title order
    void (async () => {
        for await (const notes of client.note
            .findMany({ orderBy: { title: "asc" } })
            .watch(signal)) {
            console.log(notes.map((item) => item.title));
        }
    })();

    // star a note, shown at once, then undo it
    await client.note.update({ id, starred: true }).predicted;
    console.log(client.$sync.value);
    await client.$undoStack.undo();
}
```

### Read and write Markdown

`Markdown` reads and writes the blocks of a text, and a `MarkdownParser` reads them as the text comes in.
What Markdown has no writing for is a tag with the name of its type and the fields of its value, so a text reads back as it was:

```md
> [!TIP]
> Book the hall early

<callout icon="rocket" color="blue">Launch on Friday</callout>

Due <date>2027-01-15</date>, <span color="red">late</span> and <u>open</u>

<columns>

<column>

- Left

</column>

<column>

- Right

</column>

</columns>
```

HTML's own tags stand for underlined text, toggles and tables with a look, and an unknown tag stays as text.

```ts
import { Markdown, MarkdownParser } from "@destack/object/markdown";

/** Read an answer piece by piece, and write what it came to. */
export async function readAnswer(pieces: AsyncIterable<string>) {
    const parser = new MarkdownParser();
    for await (const piece of pieces) {
        parser.append(piece);
        console.log(parser.blocks(true));
    }

    return Markdown.stringify(parser.blocks(false));
}
```

### Search a node's objects

`node.$search` finds objects of some types by text, most relevant and newest first, and follows them live.
With `typos: "correct"`, an empty search runs again with the likely intended text, and the result marks the correction.

```ts
import type { ObjectType } from "@destack/object";
import { type ObjectReplica, Subscription } from "@destack/object/client";

/** Print the ten best matches as they change. */
export async function printMatches(
    node: ObjectReplica,
    types: readonly ObjectType[],
    text: string,
    signal: AbortSignal,
) {
    const live = node.$search(text, { types, limit: 10, typos: "correct" });
    for await (const { text: found, isCorrected, hits } of Subscription.values(live, signal)) {
        console.log(isCorrected ? `results for ${found}` : "results");
        console.log(hits.map(({ reference, row }) => [reference.id, row["title"]]));
    }
    await live.close();
}
```

### Send and show a file

A page's collection sends a file to the store of its objects, in parts, each again until it arrives.
A write then stores the file in its field, and `ObjectFile.address` writes where the page reads it.

```ts
import { argument, plural, t } from "@destack/locale";
import { defineObject, field, ObjectFile } from "@destack/object";
import type { ObjectClient } from "@destack/object/client";
import type { ObjectReference } from "@destack/sync";

// declare photos of at most 20 MB
export const photo = defineObject(
    {
        name: "photo",
        plural: "photos",
        title: t`${plural(argument("count"), { one: "Photo", other: "Photos" })}`,
        container: "scope",
        fields: { image: field.file({ accept: ["image/*"], size: 20_000_000 }) },
        access: { permissions: ["read", "write"] },
    },
    (method) => ({ get: method.get(), create: method.create() }),
);

/** Send a chosen file, printing how far it is, and create a photo of it. */
export async function add(client: ObjectClient<{ readonly photo: typeof photo }>, chosen: File) {
    // send the file
    const upload = client.photo.upload(chosen, { name: chosen.name, type: chosen.type });
    upload.watch(() => console.log(upload.status, upload.loaded / upload.size));
    const image = await upload.done;

    return await client.photo.create({ image }).predicted;
}

/** Show a photo from the store mounted at a URL, streamed and by range as the browser asks. */
export function show(store: string, shown: ObjectReference, image: HTMLImageElement) {
    image.src = ObjectFile.address(store, shown, "image");
}
```

### Declare an action

`setStatus` sets the status of the selected tasks, from its key, menus or the palette.

```ts
import { argument, plural, t } from "@destack/locale";
import { defineAction, defineObject, field, selected, shareable } from "@destack/object";

// declare a task
const task = defineObject(
    {
        name: "task",
        plural: "tasks",
        title: t`${plural(argument("count"), { one: "Task", other: "Tasks" })}`,
        container: "scope",
        fields: { status: field.enum(["open", "done"]) },
        traits: [shareable({})],
    },
    (method) => ({ update: method.update() }),
);

// set the status of the selected tasks
export const setStatus = defineAction({
    name: "task.setStatus",
    title: t`Change status`,
    icon: "circle-check",
    keybinding: "s",
    input: { tasks: selected(task), status: field.enum(["open", "done"]) },
    call: ({ tasks, status }) => tasks.prepare("update", { status }),
});
```

## Conventions

### Object types

Put each object type in `object/<type>.ts`, the code of its methods beside it, and the package value in `package.ts`.

| File                       | Order                                                                |
| -------------------------- | -------------------------------------------------------------------- |
| `object/<type>.ts`         | constants, then the type with its fields, derived fields and methods |
| `object/<type>.handler.ts` | the code of its methods, exported by default with `defineHandler`    |
| `server/<type>.ts`         | the code only a server runs, an `ObjectServer` named `<type>Server`  |
| `package.ts`               | `definePackage` with its object types, actions, views and resources  |

Give a type that people refer to a `name`, and a type that people write a `title`.
Point `presentable({ title })` at that field, so every part reads the object's title from it.

| Field   | What it is                          | Types                                         |
| ------- | ----------------------------------- | --------------------------------------------- |
| `name`  | a short label people refer to it by | project, campaign, milestone, workspace, file |
| `title` | the headline of what people write   | task, page, document                          |

### Copy

Every text a package declares follows the copy conventions of [`@destack/locale`](../locale#copy).

| Text                    | Shape                                               | Write                                        |
| ----------------------- | --------------------------------------------------- | -------------------------------------------- |
| package title           | the name of the app, the service or the file format | "Tasks", "Google", "iCalendar"               |
| app description         | its main objects                                    | "Tasks, projects and campaigns."             |
| integration description | its name, then its objects                          | "Google integration for events and email."   |
| type title              | a noun, plural by the count                         | "Task", "Tasks"                              |
| type description        | what the objects are                                | "A piece of work with a state and an owner." |
| field label             | the field's name                                    | "Due date"                                   |
| field description       | what it stores, where the label needs it            | "When the task is due."                      |
| choice title            | one word, parallel with its siblings                | "Open", "Done"                               |
| action title            | a verb, then its object where needed                | "Archive", "Move to…"                        |
| action summary          | the action with its inputs                          | "Move 2 issues to Launch"                    |
| action description      | what it does, in one sentence                       | "Close the selected notes."                  |
| action category         | one noun                                            | "Edit"                                       |
| layout title            | a noun phrase                                       | "Board by state"                             |

## Comparison

### Rails

Fields, associations, validations and methods follow Rails models, on one declaration per type.
Every server, device and agent calls the same methods, and access and sync come with the type.

| Rails                            | `@destack/object`                    | Difference                     |
| -------------------------------- | ------------------------------------ | ------------------------------ |
| `class Task < ApplicationRecord` | `defineObject`                       | a declaration                  |
| attributes and migrations        | `field`                              | migrations planned from fields |
| `belongs_to`, `has_many`         | `field.reference`, `nested`          | to any type of any package     |
| `validates`                      | the schema of a field, `constraints` | also checked in the database   |
| concerns                         | traits                               | with options                   |
| model methods                    | `method.query`, `method.mutation`    | typed calls with a permission  |
| callbacks                        | `controlled`                         | level-triggered controllers    |
| authorization gems               | `access`                             | declared on the type           |
| server only                      | clients and replicas                 | offline, with predicted writes |

### Convex

Methods, reactive queries and optimistic writes follow Convex.
Access is declared on each type and decided per row, and apps read each other's objects in the same database.

| Convex                  | `@destack/object`                 | Difference                       |
| ----------------------- | --------------------------------- | -------------------------------- |
| `query`, `mutation`     | `method.query`, `method.mutation` | on a type, with a permission     |
| access checks in code   | `access`                          | declared, decided per row        |
| the tables of one app   | the space's database              | shared between apps              |
| `useQuery`              | clients and replicas              | offline, with predicted writes   |
| `action`                | `prepare`, `confirm`, `cancel`    | part of a mutation               |
| durable `action` chains | `@destack/workflow`               |                                  |
| `scheduler.runAfter`    | `workflow.start(…, { at })`       | in the transaction of the method |
| `crons`                 | schedule triggers of a workflow   |                                  |
| `httpAction`            | package mounts                    |                                  |
| `internalMutation`      | `visibility: "package"`           |                                  |
| `ctx.storage`           | `field.file`, `field.blob`        | a field of the object            |
| vector search           | none                              |                                  |

### Google AIP

Standard methods follow the API Improvement Proposals of Google.

| AIP                                | `@destack/object`                           | Difference                           |
| ---------------------------------- | ------------------------------------------- | ------------------------------------ |
| AIP-122 resource names             | `key`                                       | unique among live objects only       |
| AIP-131 to AIP-135                 | `get`, `list`, `create`, `update`, `delete` |                                      |
| AIP-160 filters                    | `where`                                     | JSON conditions, or a filter string  |
| AIP-155 request identifiers        | `requestId`                                 | required on every write              |
| AIP-159 reading across collections | the scope `-` (`EVERY_SCOPE`)               | `list` only, below the store's scope |
