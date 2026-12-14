# @destack/object

Declare object types with access, methods and sync, and call them from anywhere.

## Overview

`@destack/object` is the data model of every Destack app, like Convex with typed calls and offline sync.
You declare each object type once, and every server, device and agent calls the same methods on it.

1. **Objects**: declare a type with `defineObject`, and give it fields and traits.
2. **Composition**: put objects in other objects with `nested`, such as comments on a task.
3. **Methods**: call `create`, `update` and the other methods of a type, or add your own.
4. **Controllers**: act on each change of a `controlled` type, and report it as conditions.
5. **Clients**: read and write objects with a `DeviceReplica`, live and offline.
6. **Actions**: declare actions with `defineAction`, and people run them from menus and keys.
7. **Packages**: ship your object types together with `definePackage`.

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
    color: "orange",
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

`defineObject` declares an object type with its names, scope, fields and traits.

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

Only `name`, `plural` and `title` are required.

```ts
import type { IconName } from "@destack/icon";
import type { Message } from "@destack/locale";
import type { Expression } from "@destack/db";
import type { TableMapping } from "@destack/access";
import type {
    Attachment,
    EventStorage,
    Field,
    ObjectAccess,
    ObjectConstraint,
    ObjectIndex,
    ObjectScope,
    ObjectStorage,
    Trait,
} from "@destack/object";

interface ObjectOptions {
    /** The singular name, unique within the package. */
    name: string;
    /** The plural name. */
    plural: string;
    /** The title, plural by count. */
    title: Message<"count">;
    /** The icon beside the title, such as in a sidebar or a picker. */
    icon?: IconName;
    /** One sentence on what the objects are. */
    description?: Message;
    /** Whether the objects are scopes or partitions that hold other objects. */
    container?: "scope" | "partition";
    /** The scope types of the objects, any scope when absent. */
    scope?: ObjectScope | ObjectScope[];
    /** The field that callers also address an object by, unique within a scope. */
    key?: string;
    /** The fields of each object. */
    fields?: Record<string, Field>;
    /** Who may do what with the objects. */
    access?: ObjectAccess;
    /** The traits of the objects. */
    traits?: Trait[];
    /** The types that attach to or extend the objects. */
    attachments?: Attachment[];
    /** The checks, indexes and keys over the columns, by name. */
    constraints?: Record<string, ObjectConstraint>;
    /** The keys unique across databases, by name. */
    indexes?: Record<string, ObjectIndex>;
    /** Where the objects live, such as the event log. */
    storage?: ObjectStorage | EventStorage;
    /** The fields each edition computes from stored rows, by edition. */
    convert?: Record<number, Record<string, Expression>>;
    /** The table of another package that holds the objects. */
    mapping?: TableMapping;
    /** The rows in every database, which no call writes. */
    predefined?: Record<string, unknown>[];
}
```

Each field has a kind, such as a string, a date or a text.

```ts
import { t } from "@destack/locale";
import { RICH_TEXT, defineObject, field } from "@destack/object";
import { schema } from "@destack/schema";

export const task = defineObject({
    name: "task",
    plural: "tasks",
    title: t`Tasks`,
    fields: {
        title: field.string(schema.string().max(200)),
        due: field.date().optional(),
        owner: field.subject(),
        body: field.text(RICH_TEXT),
    },
});
```

Each kind is a function on `field`, such as `field.date()`.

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
import { t } from "@destack/locale";
import { defineObject, field } from "@destack/object";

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

Modifiers change how a field is written, read or stored.

```ts
import { t } from "@destack/locale";
import { defineObject, field } from "@destack/object";

export const task = defineObject({
    name: "task",
    plural: "tasks",
    title: t`Tasks`,
    fields: {
        createdBy: field.subject().caller(),
        salary: field.number().sensitive().guard({ read: "manage" }),
        email: field.string().personal(),
    },
});
```

Each modifier returns a new field, so modifiers chain.

```ts
import type { IconName } from "@destack/icon";
import type { Message, NumberFormat } from "@destack/locale";
import type { ActionKeybindingDefinition } from "@destack/object";
import type { Encryption } from "@destack/db";

declare class Field<Value> {
    /** Allow the field to be absent. */
    optional(): Field<Value>;
    /** Supply a value when creation leaves the field out. */
    default(value: Value): Field<Value>;
    /** Encrypt the value at rest, and keep it out of logs, audits and sync. */
    sensitive(encryption?: Encryption): Field<Value>;
    /** Mark the value as personal data, exported and erased with its subject. */
    personal(): Field<Value>;
    /** Write the value only at creation. */
    immutable(): Field<Value>;
    /** Fill the field with the principal that creates the object. */
    caller(): Field<Value>;
    /** Require a permission to read the value, and optionally another to write it. */
    guard(access: { read: string; write?: string }): Field<Value>;
    /** Require a permission to write the value. */
    guardWrite(permission: string): Field<Value>;
    /** Show the numbers of the field as a share, an amount or a measure. */
    formatted(format: NumberFormat): Field<Value>;
    /** Label the field for people, with an optional icon. */
    labeled(label: Message, icon?: IconName): Field<Value>;
    /** Describe in one sentence what the field stores. */
    described(description: Message): Field<Value>;
    /** Bind keys that change the value of the field. */
    bind(keybinding: ActionKeybindingDefinition): Field<Value>;
    /** Accept the subjects that other types contribute. */
    open(): Field<Value>;
}
```

A reference to one type stores its scope and identifier, which a foreign key checks unless deletion keeps the row.
A reference to several types, or to any type, stores its package and type too:

```ts
import { t } from "@destack/locale";
import { defineObject, field } from "@destack/object";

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
import { field } from "@destack/object";
import { schema } from "@destack/schema";

/** The fields of a booking. */
export const fields = {
    guests: field.integer(schema.number().int().min(1).max(8)),
    discount: field
        .number(schema.number().min(0).max(1).multipleOf(0.05))
        .formatted({ style: "percent" }),
    price: field.number().formatted({ style: "currency", currency: "EUR" }),
};
```

A trait adds fields, methods and rules to a type, and you adopt it with its options.

```ts
import { t } from "@destack/locale";
import { defineObject, field, trashable, searchable, shareable } from "@destack/object";

export const task = defineObject({
    name: "task",
    plural: "tasks",
    title: t`Tasks`,
    container: "scope",
    fields: { title: field.string() },
    access: { permissions: ["read", "write", "delete"] },
    traits: [
        shareable({}),
        searchable({ text: ["title"] }),
        trashable({ within: { days: 30 }, by: "delete" }),
    ],
});
```

Each trait takes its own options.

| Trait          | What it does                                                | Example                                                        |
| -------------- | ----------------------------------------------------------- | -------------------------------------------------------------- |
| `shareable`    | shares objects through relationships and invitations        | `shareable({})`                                                |
| `nested`       | nests objects under a parent, or in a tree of their type    | `nested({ in: notebook, delete: "cascade", add: "write" })`    |
| `searchable`   | finds objects by text, and filters and sorts them           | `searchable({ text: ["title"], sort: ["title"] })`             |
| `orderable`    | orders objects among their siblings                         | `orderable({ within: "state", move: "write" })`                |
| `presentable`  | shows objects with an icon, a cover, a color and views      | `presentable({ subtitle: "summary" })`                         |
| `numbered`     | numbers objects, each number issued once                    | `numbered({ within: "team", identifier: "live" })`             |
| `trashable`    | deletes objects to a restorable trash                       | `trashable({ within: { days: 30 }, by: "delete" })`            |
| `archivable`   | archives objects out of lists until they are unarchived     | `archivable({ by: "manage" })`                                 |
| `expiring`     | removes objects once a window passes                        | `expiring([{ after: { days: 7 }, from: "expiresAt" }])`        |
| `tracked`      | records the history of objects as activities                | `tracked({ activity, by: "update" })`                          |
| `controlled`   | reconciles records, one condition per controller            | `controlled({ conditions: ["place"], finalizers: ["place"] })` |
| `bindable`     | lets installations and machines bind to objects             | `bindable({ by: "manage" })`                                   |
| `suspendable`  | lets people suspend scope objects                           | `suspendable({ by: "update" })`                                |
| `fencing`      | fences a scope while it moves between machines              | `fencing({ by: "cancel" })`                                    |
| `provisioned`  | provisions objects as resources of a kind                   | `provisioned({ kind: ConnectionKind })`                        |
| `propagated`   | copies objects into the scopes inside their own             | `propagated({})`                                               |
| `published`    | publishes some fields to a scope further up                 | `published({ to: "universe", fields: ["title"] })`             |
| `audited`      | records reads in the audit, beside writes                   | `audited({ reads: true })`                                     |
| `declarable`   | lets stacks declare objects                                 | `declarable(["release"])`                                      |
| `customizable` | lets people add their own fields to the type                | `customizable()`                                               |
| `verifiable`   | marks objects verified until a time, or flagged as outdated | `verifiable({ by: "manage", flag: "read" })`                   |

`customizable()` lets people add their own fields to a type in their space, and queries read them like any other field.

```ts
import { t } from "@destack/locale";
import { customizable, defineObject, definePackage, field, property } from "@destack/object";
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

`constraints` are rules for the columns of a type, checked in each database.

```ts
import { t } from "@destack/locale";
import { defineObject, field } from "@destack/object";

export const task = defineObject({
    name: "task",
    plural: "tasks",
    title: t`Tasks`,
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

`indexes` are keys unique across databases, such as account handles.

```ts
import { t } from "@destack/locale";
import { defineObject, field } from "@destack/object";
import { universe } from "@destack/access";

export const task = defineObject({
    name: "task",
    plural: "tasks",
    title: t`Tasks`,
    fields: { handle: field.string() },
    indexes: { handle: { on: ["handle"], across: () => universe, fold: "hyphens" } },
});
```

Only `on` and `across` are required.

```ts
import type { universe } from "@destack/access";
import type { ObjectType } from "@destack/object";

interface ObjectIndex {
    /** The indexed fields, in key order. */
    on: string[];
    /** The scope of uniqueness: the universe or an enclosing type. */
    across: () => ObjectType | typeof universe;
    /** The namespace shared by indexes of the same name, the type name by default. */
    namespace?: string;
    /** The characters to ignore, so lookalike values clash. */
    fold?: "hyphens";
    /** What a rename does to the old name: keep it as former, or release it. */
    renamed?: "former" | "released";
}
```

`field.choices` lists the values of an enum or a state with how each looks, and people, pickers, boards and filters all read them.

```ts
import { t } from "@destack/locale";
import { field } from "@destack/object";

const priority = field.enum({
    low: { title: t`Low`, icon: "arrow-down", color: "gray" },
    high: { title: t`High`, icon: "arrow-up", color: "red" },
});
```

The values of a choice come from code or from people.

| Values                  | Declared as                                                                            |
| ----------------------- | -------------------------------------------------------------------------------------- |
| fixed in code           | ``field.enum({ low: { title: t`Low`, icon: "arrow-down", color: "gray" } })``          |
| fixed in code as states | ``field.state({ initial, final, transitions, states: { open: { title: t`Open` } } })`` |
| chosen by people        | an object type with `presentable` and `orderable`, and `field.reference` to it         |
| never shown             | `field.enum(["current", "staged"])`                                                    |

Lists, pickers, mentions and the command line show the title of each object.
A type takes its title from the first available source.

| Source                             | Example                           |
| ---------------------------------- | --------------------------------- |
| the `presentable({ title })` field | `presentable({ title: "label" })` |
| the `title` field                  | the title of a page               |
| the `name` field                   | the name of an installation       |
| the identifier                     | the `id` of a session             |

Each object also shows an icon, a color and a card: the values beside its title in rows and pickers.

| Piece | Declared as                                  | Example                                        |
| ----- | -------------------------------------------- | ---------------------------------------------- |
| icon  | one icon of the set                          | `presentable({ icon: "folder" })`              |
| icon  | chosen per object                            | `presentable({ icon: true })`                  |
| icon  | the icon of an enum or state field's choice  | `presentable({ icon: { choice: "status" } })`  |
| color | stored per object                            | `presentable({ color: true })`                 |
| color | the color of an enum or state field's choice | `presentable({ color: { choice: "status" } })` |
| card  | the fields beside the title                  | `presentable({ card: ["priority", "dueOn"] })` |

### Composition

An object can nest in, attach to, extend or link to any other object.

```ts
import { t } from "@destack/locale";
import { defineObject, field, nested } from "@destack/object";

// a notebook holds notes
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

// a comment attaches to any object
export const comment = defineObject({
    name: "comment",
    plural: "comments",
    title: t`Comments`,
    fields: { text: field.string() },
    traits: [nested({ in: "any", add: "comment" })],
});

// a task takes comments
export const task = defineObject({
    name: "task",
    plural: "tasks",
    title: t`Tasks`,
    access: { permissions: ["comment"] },
    attachments: [comment.attach({ by: "comment" })],
});
```

Each way differs in how many children a parent has, and in what each side declares.

| Way    | Per parent | Child declares                           | Parent declares                         | Example                    |
| ------ | ---------- | ---------------------------------------- | --------------------------------------- | -------------------------- |
| nest   | many       | `nested({ in: notebook, add })`          | nothing                                 | notes in a notebook        |
| attach | many       | `nested({ in: "any", add })`             | `attachments: [comment.attach({ by })]` | comments on a task         |
| extend | one        | `nested({ in: "any", once: true, add })` | `attachments: [task.extend({ by })]`    | an email that is a task    |
| link   | many       | the `link` type                          | `attachments: [link.attach({ by })]`    | a task that blocks another |

Set `types` to limit the objects an attachment's field refers to, with `"self"` for the host's type.
Pickers offer only those objects, and the store refuses others.

```ts
import { t } from "@destack/locale";
import { defineObject, link } from "@destack/object";

// a task links only to other tasks
export const task = defineObject({
    name: "task",
    plural: "tasks",
    title: t`Tasks`,
    access: { permissions: ["write"] },
    attachments: [link.attach({ by: "write", types: { target: ["self"] } })],
});
```

`move` puts an object after a sibling, first for `null`, or last when you leave `after` out.
The same call can change its parent or a field, such as the state of a task on a board.

```ts
import { argument, plural, t } from "@destack/locale";
import { defineObject, field, orderable } from "@destack/object";
import type { DeviceReplica } from "@destack/object/device";

/** A task on a board, ordered within its state. */
export const task = defineObject({
    name: "task",
    plural: "tasks",
    title: t`${plural(argument("count"), { one: "Task", other: "Tasks" })}`,
    container: "scope",
    fields: { title: field.string(), state: field.enum(["todo", "started"]) },
    access: { permissions: ["read", "write"] },
    traits: [orderable({ within: "state", move: "write" })],
});

/** Start a task after the one another person started last. */
export async function start(client: DeviceReplica, id: string, last: string): Promise<void> {
    await client.$collection(task).move({ id, state: "started", after: last });
}
```

### Methods

Types declare the standard methods of AIP-131 to AIP-135.
Every type reads through `get` and `list`, and changes only through the methods it declares.

```ts
import { t } from "@destack/locale";
import { defineObject, field } from "@destack/object";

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
import { t } from "@destack/locale";
import { defineObject, field } from "@destack/object";

export const task = defineObject(
    {
        name: "task",
        plural: "tasks",
        title: t`Tasks`,
        fields: { archivedAt: field.time().optional() },
        access: { permissions: ["write"] },
    },
    (method) => ({ archive: method.mutation({ title: t`Archive`, permission: "write" }) }),
);
```

A `where` takes a `Condition` of `@destack/db`, and so do `check` constraints, partial indexes, rollups and `propagated`.

```ts
import { t } from "@destack/locale";
import { defineObject, field } from "@destack/object";
import type { DeviceClient } from "@destack/object/device";

const task = defineObject({
    name: "task",
    plural: "tasks",
    title: t`Tasks`,
    fields: { isDone: field.boolean(), due: field.date() },
});
declare const client: DeviceClient<{ readonly task: typeof task }>;
declare const scope: string;

await client.task.findMany({ scope, where: { isDone: false, due: { lt: "2027-01-01" } } });
```

A method implementation takes the `MethodCall` it answers.

```ts
import { t } from "@destack/locale";
import { defineObject, field } from "@destack/object";

export const task = defineObject(
    {
        name: "task",
        plural: "tasks",
        title: t`Tasks`,
        fields: { archivedAt: field.time().optional() },
        access: { permissions: ["write"] },
    },
    (method) => ({ archive: method.mutation({ title: t`Archive`, permission: "write" }) }),
).implement({
    methods: { archive: async (call) => call.update({ archivedAt: call.now }) },
});
```

A handler reads the call from these fields.

```ts
import type { AccessContext } from "@destack/access";

declare class MethodCall<Input, Row, Prepared> {
    /** The input of the call. */
    input: Input;
    /** The identifier of the target or the created object. */
    id: string;
    /** The target at the start of the call. */
    target: Row;
    /** The caller at the time of the call. */
    caller: AccessContext;
    /** The scope of the object. */
    scope: string;
    /** The value of the prepare phase. */
    prepared: Prepared;
    /** The idempotency key of the outside work. */
    idempotencyKey?: string;
    /** The time of the call in UTC epoch milliseconds. */
    now: number;
}
```

The context also reads, writes and checks permissions inside the transaction of the call.

```ts
import type { AccessContext, PermissionReference } from "@destack/access";
import type { Decision, ObjectType } from "@destack/object";
import type { ObjectCollection } from "@destack/object/client";
import type { Call, ObjectReference, Subject } from "@destack/sync";

declare class MethodCall<Input, Row, Prepared> {
    /** Read the rows of an object type. */
    read(object: ObjectType): ObjectCollection<ObjectType>;
    /** Read through a method as a caller. */
    query<Result>(caller: AccessContext, call: Call<Result>): Promise<Result>;
    /** Run calls as a caller, and return their results in order. */
    mutate(caller: AccessContext, calls: Call[]): Promise<unknown[]>;
    /** Insert an object of a type of the package. */
    insert(type: ObjectType, values: Partial<Row>): Promise<Row>;
    /** Update the target at its revision. */
    update(changes: Partial<Row>): Promise<Row>;
    /** Delete the target at its revision. */
    remove(): Promise<void>;
    /** Decide whether the caller has a permission on an object. */
    check(permission: PermissionReference, target: ObjectReference): Promise<Decision>;
    /** Refuse the call when the caller lacks a permission on an object. */
    require(permission: PermissionReference, target: ObjectReference): Promise<void>;
    /** Decide whether another subject has a permission on an object. */
    permits(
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

### Controllers

A `controlled` type has controllers that act on each change, like Kubernetes controllers.
Each change raises the record's `generation`, and each controller decides its own condition at that generation.

```json
{
    "generation": 3,
    "conditions": {
        "deploy": {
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

A condition is one named entry in `conditions`, and a package exports each name as a constant, such as `PROVISION_CONDITION`.
The trait's `conditions` lists the ones a record needs.

| Condition                  | Counts toward progress                                    |
| -------------------------- | --------------------------------------------------------- |
| listed in `conditions`     | at every generation, as `waiting` while missing or behind |
| any other, such as `claim` | only at the generation it was decided at                  |

A controller writes its condition with `observe`, and a pass that writes none reports `true` with the reason `SYNCED`.
(A failed pass reports `false` with the error's reason.)

| Call                                              | What it does                                         |
| ------------------------------------------------- | ---------------------------------------------------- |
| `reconciliation.observe(type, row, { decision })` | writes the controller's condition                    |
| `reconciliation.observe(type, row, { fields })`   | writes fields only the controller writes, like `url` |
| `type.call("finalize", { ...target, finalizer })` | releases a deleted record as one finalizer           |

`ObjectType.progress` reads how far a record is, and `ObjectType.cause` returns the condition that keeps it from `current`.
The first row that matches a counted condition decides the overall condition.

| Condition                               | Progress   |
| --------------------------------------- | ---------- |
| missing, or `observedGeneration` behind | `waiting`  |
| `status: "false"`                       | `failed`   |
| `reason: "AwaitingApproval"`            | `approval` |
| `status: "unknown"`                     | `waiting`  |
| `status: "true"`                        | `current`  |

A deleted record stays until each of its finalizers calls `finalize`, and `released` lists the ones that did.
A type without finalizers deletes its records at once.

```ts
import { controlled } from "@destack/object";

// keep a deleted site until the deploy controller removes its deployment
controlled({ conditions: ["deploy"], finalizers: ["deploy"] });
```

### Clients

A client calls the same methods on a device, over HTTP and on a server.
It follows reads live, and answers writes twice: once predicted locally, and once from the home.

| Call                                        | What it gives                                          |
| ------------------------------------------- | ------------------------------------------------------ |
| `await client.task.findMany(query)`         | the matching objects, once                             |
| `client.task.findMany(query).watch(signal)` | the matching objects, after each change                |
| `client.task.findMany(query).subscribe()`   | the matching objects and their log position, each time |
| `await client.task.update(input)`           | the answer of the home                                 |
| `await client.task.update(input).predicted` | the predicted answer, once its reads show it           |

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
import { field } from "@destack/object";

const photo = field.file({ accept: ["image/*"], size: 20_000_000 });
```

Its fields tell a reader about the file without reading the parts.

```ts
import type { Digest } from "@destack/schema";

interface ObjectFile {
    /** The blobs of its parts, each 8 MiB but the last. */
    parts: Digest[];
    /** The size in bytes. */
    size: number;
    /** The name, such as `lisbon.jpg`. */
    name: string;
    /** The media type, such as `image/jpeg`. */
    type: string;
    /** The size in pixels, null for a file that is no image. */
    image: { width: number; height: number } | null;
    /** The signature of the store over everything else. */
    signature: string;
}
```

You send a file in parts below the mount of the package, and a field takes only files that the store signed.
Any signed-in caller can send parts within a rate, and a write to the field takes its own permission.

| Request                                       | What it does                                    |
| --------------------------------------------- | ----------------------------------------------- |
| `PUT /store/file/<digest>`                    | takes one part and answers it signed            |
| `POST /store/file`                            | makes a file from its parts                     |
| `GET /store/file/<scope>/<type>/<id>/<field>` | answers the file of an object, whole or a range |

`client.$undoStack` undoes and redoes the changes of the client, each against the object as it is now.
A change joins the open group when it follows the previous one within 500 ms and composes with it.

```ts
import type { ObjectType } from "@destack/object";
import type { DeviceClient } from "@destack/object/device";

declare const client: DeviceClient<{ readonly task: ObjectType }>;

await client.$undoStack.undo();
```

Every verb acts on the changes of this client only.

```ts
import type { Submission } from "@destack/object/client";

declare class UndoStack {
    /** Undo the newest group, predicting false when none is left. */
    undo(): Submission<boolean>;
    /** Redo the newest undone group, predicting false when none is left. */
    redo(): Submission<boolean>;
    /** Close the open group, so the next change starts a new one. */
    close(): Promise<void>;
    /** Yield whether undo and redo are possible, now and after each change. */
    watch(signal: AbortSignal): AsyncIterable<{ canUndo: boolean; canRedo: boolean }>;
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
import { defineAction, type ObjectType, selected } from "@destack/object";

declare const list: ObjectType;

export const archive = defineAction({
    name: "list.archive",
    title: t`Archive`,
    keybinding: "mod+shift+a",
    input: { lists: selected(list) },
    call: ({ lists }) => lists.prepare("archive", {}),
});
```

Only `name` and `title` are required.

```ts
import type { IconName } from "@destack/icon";
import type { Message } from "@destack/locale";
import type {
    ActionFocus,
    ActionInputs,
    ActionKeybindingDefinition,
    ActionTemplate,
} from "@destack/object";

interface ActionDefinition<Variables> {
    /** The name, unique among the actions of the package. */
    name: string;
    /** The title in menus, the command palette and the command line. */
    title: Message;
    /** The icon beside the title in menus and toolbars. */
    icon?: IconName;
    /** One sentence on what the action does. */
    description?: Message;
    /** The sentence for the action with its inputs, such as in a confirmation. */
    summary?: Message;
    /** The group in the command palette, such as `Git` in `Git: Commit`. */
    category?: Message;
    /** Further words that a search finds the action by. */
    keywords?: Message;
    /** The keys that run it, until a person chooses others. */
    keybinding?: ActionKeybindingDefinition;
    /** Where the focus may be for the keys, outside form fields by default. */
    focus?: ActionFocus;
    /** Whether it removes something, which menus mark. */
    isDestructive?: boolean;
    /** Whether its list stays open for several picks in a row. */
    isRepeated?: boolean;
    /** The inputs, by name. */
    input?: ActionInputs;
    /** The method it calls, absent when the open view handles it. */
    call?: (variables: Variables) => ActionTemplate;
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

Three inputs are always known, and an action takes them without asking.

| Input   | What it is |
| ------- | ---------- |
| `me`    | the person |
| `space` | the space  |
| `now`   | the time   |

A `Place` tells the actions inside a part of a page where the person is, like the target of a context menu.
For example, a task row gives its task as the current one with `provide` of `@destack/view`, and `setStatus` on that row then runs on that task.

```ts
import { type ObjectType, Place } from "@destack/object";

declare const task: ObjectType;
declare const scope: string;
declare const id: string;

const place = Place.current(task.reference(scope, id));
```

An input reads the nearest place around the focus that has a value for it.

```ts
import type { PlaceVariable } from "@destack/object";
import type { ObjectReference } from "@destack/sync";

declare class Place {
    /** Create a place with a current object. */
    static current(reference: ObjectReference): Place;
    /** Create a place with selected objects, each for inputs of its type. */
    static selected(references: ObjectReference[]): Place;
    /** Give the value of a variable too, such as `creating(type)`. */
    with<Value>(variable: PlaceVariable<Value>, value: Value): Place;
}
```

### Packages

`definePackage(definition)` declares a package and how people recognise it, and `implementPackage(handle, code)` implements it.

```ts
import { t } from "@destack/locale";
import { definePackage, type ObjectDeclaration } from "@destack/object";

declare const project: ObjectDeclaration;
declare const task: ObjectDeclaration;

const tasks = definePackage({
    title: t`Tasks`,
    description: t`Track tasks in projects.`,
    icon: "square-check",
    color: "orange",
    objects: [project, task],
});
```

Only `title`, `description`, `icon` and `color` are required.

```ts
import type { Message } from "@destack/locale";
import type { IconName } from "@destack/icon";
import type { GrantDeclaration } from "@destack/access";
import type { ErrorFamily, ReasonDeclaration } from "@destack/error";
import type { Action, MountDeclaration, ObjectDeclaration } from "@destack/object";
import type { Declaration, ResourceRequirement } from "@destack/package/declare";
import type { Hue } from "@destack/style";

interface PackageDefinition {
    /** The name of the package for people, such as on its tile. */
    title: Message;
    /** One sentence on what the package does. */
    description: Message;
    /** The icon of its tile, such as `calendar`. */
    icon: IconName;
    /** The swatch of the package, such as on its tile and in traces. */
    color: Hue;
    /** The object types of the package. */
    objects?: ObjectDeclaration[];
    /** The views of the package. */
    views?: Declaration[];
    /** The actions of the package. */
    actions?: Action[];
    /** The mounts that serve protocols below the package. */
    mounts?: MountDeclaration[];
    /** The resources and secrets of the package. */
    resources?: (ResourceRequirement | Declaration)[];
    /** The permissions that its installations always request. */
    access?: { permissions?: GrantDeclaration };
    /** The reasons the package fails with. */
    errors?: ErrorFamily<Record<string, ReasonDeclaration>>;
}
```

`type.layouts` lists the layouts of a type, and views show objects through them.

| Layout                 | What it shows                      | Which types support it                             |
| ---------------------- | ---------------------------------- | -------------------------------------------------- |
| `ObjectTableLayout`    | a row per object                   | every type                                         |
| `ObjectTreeLayout`     | objects nested under their parents | a type with its own parent field                   |
| `ObjectBoardLayout`    | a column of objects per value      | a type with an enum, a state or ordered references |
| `ObjectCalendarLayout` | objects on their days              | a type with a time field                           |
| `ObjectTimelineLayout` | objects along a time axis          | a type that declares a timeline                    |
| `ObjectGalleryLayout`  | a card per object                  | a type with a cover                                |

#### Workload protocol

A host and the runner of a sandbox speak one protocol, and both the host's start and the runner's answer state its [format](../schema#format).
A runner that does not read the format of a start answers with a `WorkloadRefusal` in place of its `WorkloadReady`, and runs nothing.

| Format                    | Declared as       | What it covers                                                             | What another number does                                       |
| ------------------------- | ----------------- | -------------------------------------------------------------------------- | -------------------------------------------------------------- |
| `destack.object.workload` | `WORKLOAD_FORMAT` | every request of `WORKLOAD_METHODS` and every header of `WORKLOAD_HEADERS` | the runner refuses the start, and the host reports the refusal |

`WORKLOAD_METHODS` lists the requests, each with the side that sends it.

| Request  | From   | What it does                                                 |
| -------- | ------ | ------------------------------------------------------------ |
| `start`  | host   | starts the workload, answered with its format or its refusal |
| `stop`   | host   | drains the workload and forgets its start                    |
| `alarm`  | host   | rings the instance's alarm                                   |
| `hook`   | host   | runs one hook of a call                                      |
| `view`   | host   | renders a view as its visitor                                |
| `socket` | host   | hands a hibernated socket's message or close to its instance |
| `build`  | runner | reads a file of the build through the host                   |
| `egress` | runner | calls an address through the host as the installation        |

## Examples

### Address a board by its name

`key` lets calls address an object by a field instead of its identifier.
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
        traits: [shareable({}), trashable({ within: { days: 30 }, by: "write" })],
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

`numbered` issues each number once in the store, and names objects by identifiers such as `TRK-214`.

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

`shareable` gives a type `grant`, `revoke`, `relationships` and `explain`.
A grant relates a person to the object by a relation, such as `editor`.

```ts
import { argument, plural, t } from "@destack/locale";
import { principal } from "@destack/access";
import { defineObject, field, shareable } from "@destack/object";
import type { DeviceClient } from "@destack/object/device";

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
    client: DeviceClient<{ readonly notebook: typeof notebook }>,
    scope: string,
    notebookId: string,
    bob: string,
) {
    await client.notebook.grant({
        scope,
        id: notebookId,
        relation: "editor",
        subject: principal.user.reference("universe", bob),
    });
}
```

### Convert stored rows

`convert` reads the rows and inputs of an earlier edition into the current fields.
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

`nested` keeps notes inside a notebook, `field.rollup` counts them, and `trashable` keeps deleted notes for 30 days.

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
    traits: [
        nested({ in: notebook, delete: "cascade", add: "write" }),
        trashable({ within: { days: 30 }, by: "write" }),
    ],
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

`link` relates two objects by a kind.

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

/** Make one task block another, then read the blocked one with its backlinks. */
export async function block(
    client: DeviceClient<{ readonly link: typeof link; readonly task: typeof task }>,
    scope: string,
    release: Identifier<"task">,
    launch: Identifier<"task">,
) {
    await client.link.create({
        scope,
        parent: task.reference(scope, release),
        kind: "blocks",
        target: task.reference(scope, launch),
    });

    return await client.task.findMany({ scope, where: { id: launch }, with: { backlinks: true } });
}
```

### Add a method

A type declares its own method for changes beyond `update`.
Its `where` condition limits it to the objects that meet it: people see it offered only there, and a call on another object fails.

```ts
import { argument, plural, t } from "@destack/locale";
import { defineObject, field, shareable } from "@destack/object";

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
).implement({
    methods: {
        archive: async (call) => call.update({ archivedAt: call.now }),
    },
});
```

### Deploy sites with a controller

A controller deploys each site, waits on its certificate, and removes the deployment of a deleted site.

```ts
import { argument, plural, t } from "@destack/locale";
import { controlled, defineObject, field } from "@destack/object";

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
        traits: [controlled({ conditions: ["deploy"], finalizers: ["deploy"] })],
    },
    (method) => ({
        create: method.create(),
        update: method.update({ fields: ["domain"] }),
        delete: method.delete(),
    }),
).implement({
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
});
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
import { defineObject, field, shareable } from "@destack/object";
import { schema } from "@destack/schema";

/** A print service that reserves, confirms and cancels prints by key. */
interface Printer {
    /** Reserve a print once per key, answering its identifier. */
    readonly reserve: (key: string, text: string) => Promise<string>;
    /** Print a reserved print. */
    readonly confirm: (id: string) => Promise<void>;
    /** Drop a reservation by its key. */
    readonly cancel: (key: string) => Promise<void>;
}

/** Declare labels, printed through a print service. */
export function labels(printer: Printer) {
    return defineObject(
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
    ).implement({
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
    });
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

A `DeviceReplica` keeps a scope in a local database, so you follow queries live and write offline.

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

    // star a note, shown at once and waiting until its home answers, then undo it
    await client.note.update({ id, starred: true }).predicted;
    console.log(client.$sync.value);
    await client.$undoStack.undo();
}
```

### Read and write Markdown

`Markdown` reads and writes the blocks of a text, and a `MarkdownParser` reads them as the text comes in.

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
With `typos: "correct"`, an empty search runs again with the likely intended text, and the result says so.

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

A page's collection sends a file to the store keeping its objects, in parts, each again until it arrives.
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
    keybinding: "s",
    input: { tasks: selected(task), status: field.enum(["open", "done"]) },
    call: ({ tasks, status }) => tasks.prepare("update", { status }),
});
```

## Conventions

### Object types

Put each object type in `object/<type>.ts`, and the package value in `package.ts`.

| File               | Order                                                                |
| ------------------ | -------------------------------------------------------------------- |
| `object/<type>.ts` | constants, then the type with its fields, derived fields and methods |
| `package.ts`       | `definePackage` with its object types, actions, views and resources  |

### Copy

Every text a package declares follows the copy conventions of [`@destack/locale`](../locale#copy).
Each kind of text takes its own shape.

| Text                | Shape                                   | Write                                        |
| ------------------- | --------------------------------------- | -------------------------------------------- |
| package title       | the app's name                          | "Tasks"                                      |
| package description | what you do with it, verb first         | "Keep notes."                                |
| type title          | a noun, plural by the count             | "Task", "Tasks"                              |
| type description    | what the objects are                    | "A piece of work with a state and an owner." |
| field label         | the field's name                        | "Due date"                                   |
| field description   | what it holds, where the label needs it | "When the task is due."                      |
| choice title        | one word, parallel with its siblings    | "Open", "Done"                               |
| action title        | a verb, then its object where needed    | "Archive", "Move to…"                        |
| action summary      | the action with its inputs              | "Move 2 issues to Launch"                    |
| action description  | what it does, in one sentence           | "Close the selected notes."                  |
| action category     | one noun                                | "Edit"                                       |
| view title          | a noun phrase                           | "Board by state"                             |

## Comparison

### Convex

Methods, reactive queries and optimistic writes follow Convex.

| Convex                  | `@destack/object`                 | Difference                                              |
| ----------------------- | --------------------------------- | ------------------------------------------------------- |
| `query`, `mutation`     | `method.query`, `method.mutation` | Methods belong to a type, with a permission each.       |
| functions check access  | `access`                          | Access is declared on the type and decided per row.     |
| one app's tables        | the space's database              | Apps read each other's objects.                         |
| `useQuery`              | clients and replicas              | Clients sync a scope and predict their writes.          |
| `action`                | `prepare`, `confirm`, `cancel`    | Outside work belongs to a mutation, kept until it ends. |
| durable `action` chains | `@destack/workflow`               | Workflows replay recorded steps.                        |
| `scheduler.runAfter`    | `workflow.start(..., { when })`   | A method starts a run in its own transaction.           |
| `crons`                 | workflow schedule triggers        | Cron expressions or intervals, with overlap policy.     |
| `httpAction`            | package mounts                    | Mounts answer below their package's path.               |
| `internalMutation`      | `visibility: "package"`           | The same.                                               |
| `ctx.storage`           | `field.file`, `field.blob`        | Files are fields of their object.                       |
| vector search           | none yet                          | Text search only.                                       |

### Google AIP

Standard methods follow Google's API Improvement Proposals.

| AIP                         | `@destack/object`                           | Difference                                         |
| --------------------------- | ------------------------------------------- | -------------------------------------------------- |
| AIP-122 resource names      | `key`                                       | A name is unique among live objects only.          |
| AIP-131 to AIP-135          | `get`, `list`, `create`, `update`, `delete` | The same.                                          |
| AIP-160 filters             | `where`                                     | Conditions as JSON, or a filter string in the CLI. |
| AIP-155 request identifiers | `requestId`                                 | Required on every write.                           |
