# @destack/object

Declare object types with access, methods and sync, and call them from anywhere.

## Overview

`@destack/object` is Convex's model with access and standard methods: object types, traits, methods, and typed clients that sync.

Packages declare object types:

- `defineObject`: an object type with fields, access, traits and methods.
- `field`: a field's type and modifiers, such as `field.string().optional()`.
- `field.text`: a collaborative text with marks and nodes, read as `TextSpan[]`.
- Traits, such as `shareable` and `nested`: columns, permissions and methods a type adopts.
- `nested`, `attach`, `extend` and `link`: an object under another.
- `method`: a type's methods, standard or its own.
- `defineAction`: an operation people run from keys, menus, the palette or a notification, calling a method or handled by a view.
- `Place`: what a part of a page gives to actions, such as its selected objects.
- `definePackage`: a package's object types, actions, views, mounts and resources.

Servers implement them:

- `implementPackage`: a package's implementation.
- `MethodContext`: one call: its input, target and caller, and its writes.

Clients call them:

- `DeviceReplica`: a scope's objects on a device, each type's collection by key, its own members prefixed with `$`.
- `ObjectCollection`: one type's reads and verbs, over a replica, HTTP or a server method's reads.
- `ObjectClient`: object types' collections by key, as a replica, `useClient` and `ObjectCollection.http` give them.
- `TextDocument`: one text field as an editor edits it, opened with `client.$text`.
- `UndoStack`: a client's undo and redo of the changes it made, as `client.$undoStack`.
- `ObjectError`: the reasons a call fails, checked with `ObjectError.is`.

Declare projects and tasks, then create, update and list tasks:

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
const task = defineObject({
    name: "task",
    plural: "tasks",
    title: t`${plural(argument("count"), { one: "Task", other: "Tasks" })}`,
    scope: project,
    fields: {
        title: field.string(schema.string().max(200)),
        isDone: field.boolean().default(false),
    },
    traits: [shareable({})],
});

// declare the package
const tasks = definePackage({
    title: t`Tasks`,
    description: t`Track tasks in projects.`,
    icon: "check-square",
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

### defineObject

`defineObject(options, methods)` declares an object type, and `implement({ methods })` implements its own methods.

| Option                    | What it is                                                     |
| ------------------------- | -------------------------------------------------------------- |
| `name`, `plural`, `title` | the type's names, and its title by count                       |
| `container`               | `"scope"` or `"partition"` for a type that holds others        |
| `scope`                   | the scope types the objects live in                            |
| `fields`                  | the objects' fields                                            |
| `key`                     | the field an object is addressed by, unique among live objects |
| `access`                  | permissions, relations and elevation, as in `@destack/access`  |
| `traits`                  | the traits the type adopts                                     |
| `constraints`, `indexes`  | checks, indexes, unique constraints and foreign keys           |
| `attachments`             | the types that attach to or extend its objects                 |
| `storage`                 | where the objects live, such as the event log                  |
| `convert`                 | how each edition converts stored rows, numbered from 2         |
| `mapping`                 | another package's table the objects live in                    |
| `predefined`              | the rows every database has                                    |

### field

| Kind                                               | What it stores                                  |
| -------------------------------------------------- | ----------------------------------------------- |
| `string`, `integer`, `bigint`, `number`, `boolean` | a scalar                                        |
| `time`                                             | an instant in epoch milliseconds                |
| `enum`, `state`                                    | one of some values, or a state machine's state  |
| `json`                                             | a JSON value checked by a schema                |
| `message`                                          | a translatable `@destack/locale` message        |
| `text`                                             | a collaborative text, changed by edits          |
| `file`                                             | a file people send                              |
| `binary`, `blob`, `blobs`, `blobMap`               | bytes, or content-addressed blobs               |
| `subject`, `object`, `reference`                   | a principal, or another object, by reference    |
| `rollup`                                           | a count, sum, average or extreme of related objects, computed on each read |
| `fractionalIndex`                                  | a position among siblings                       |

| Modifier                                  | What it does                                             |
| ----------------------------------------- | -------------------------------------------------------- |
| `optional()`, `default(v)`                | allows absence, or fills a value at creation             |
| `sensitive()`, `personal()`               | encrypts the value at rest, or marks it as personal data |
| `immutable()`, `caller()`                 | writes it only at creation, or fills it with the creator |
| `guard(read, write)`, `guardWrite(write)` | requires permissions to read or write it                 |
| `formatted(format)`                       | writes a number as a share, an amount or a measure       |
| `open()`                                  | accepts subjects other types contribute                  |

### Numbers

`field.integer(schema)` and `field.number(schema)` take the limits of their schema, and `formatted` says how people read them.
Inputs, lists and the terminal write and refuse numbers by both.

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

### Text

`field.text(types)` declares a collaborative text with the marks and nodes of `types`, read as `TextSpan[]`.
`client.text` opens it as a `TextDocument`, which applies each change at once and sends it through the object's `edit` method.

```ts
import { argument, plural, t } from "@destack/locale";
import { defineObject, field, RICH_TEXT, TextType } from "@destack/object";
import type { DeviceReplica } from "@destack/object/device";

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
    (method) => ({ get: method.get("read"), update: method.update("write") }),
);

/** Type a line into a page's body and bold its first word. */
export async function write(client: DeviceReplica<{ readonly page: typeof page }>, id: string) {
    // type the line, shown at once
    const body = client.$text(page, id, "body");
    await body.ready;
    body.change({ from: 0, to: 0, insert: "Ship the release" });

    // bold "Ship", then wait for the store
    const range = body.rope.range(0, 4, TextType.bold);
    const bold = { id: "mark-1", type: "bold", value: true, ...range, order: null };
    await body.edit([{ mark: bold }]);
    await body.close();
}
// body: [{ text: "Ship", marks: { bold: true } }, { text: " the release" }]
```

### Files

`field.file(limits)` stores a file people send, of the media types and size the limits take.
Its value is an `ObjectFile`, and its bytes live in the store's blobs for as long as a row, its history or undo has it.

| `ObjectFile`   | What it has                                             |
| -------------- | ------------------------------------------------------- |
| `parts`        | the digests of its parts, 8 MiB each but the last       |
| `name`, `type` | its name and media type                                 |
| `size`         | its bytes                                               |
| `picture`      | a picture's width and height, upright, null for another |
| `signature`    | the store's own, which no caller can write              |

| HTTP below the package's mount                | What it does                              |
| --------------------------------------------- | ----------------------------------------- |
| `PUT /store/file/<digest>`                    | take a part, and answer it signed         |
| `POST /store/file`                            | make a file of parts                      |
| `GET /store/file/<scope>/<type>/<id>/<field>` | answer an object's file, whole or a range |

Any signed-in caller sends parts, within a rate, and writing a file to a field takes the field's own permission.
A row keeps a file it has already, and takes another only as the store signed it.
Several files are several objects, such as ones attached to a message, each with its own author and order.

### Traits

A trait adds fields, methods and rules to a type, each declared with its options.

| Trait         | What it does                                              | Options                                              | Example                                                     |
| ------------- | --------------------------------------------------------- | ---------------------------------------------------- | ----------------------------------------------------------- |
| `shareable`   | shares objects through relationships and invitations      | `{ by }` or `{ isPublic }`, and `read`               | `shareable({})`                                             |
| `nested`      | nests objects under a parent, or in a tree of their type  | `{ in, add, delete, optional, once, move }`          | `nested({ in: notebook, delete: "cascade", add: "write" })` |
| `searchable`  | finds objects by text, and indexes filter and sort fields | `{ text, filter, sort }`, each a list of fields      | `searchable({ text: ["title"], sort: ["title"] })`          |
| `orderable`   | orders objects among their siblings, and moves them       | none, or `{ within, move }`                          | `orderable({ within: "state", move: "write" })`             |
| `presentable` | shows objects with an icon, a cover, a color and views    | none, or `{ title, subtitle, icon, color, cover }`   | `presentable({ subtitle: "summary" })`                      |
| `numbered`    | numbers objects, each number issued once by the store     | none, or `{ within, start, at, identifier, prefix }` | `numbered({ within: "team", identifier: "live" })`          |
| `recoverable` | deletes objects to a restorable trash                     | `{ within, by, purge, retain }`                      | `recoverable({ within: { days: 30 }, by: "delete" })`       |
| `archivable`  | archives objects out of lists, read-only until unarchived | `{ by }`                                             | `archivable({ by: "manage" })`                              |
| `expiring`    | removes objects once a rule's window passes               | a list of `{ after, from }` rules                    | `expiring([{ after: { days: 7 }, from: "expiresAt" }])`     |
| `tracked`     | records objects' history in activities                    | `{ activity, by, session }`                          | `tracked({ activity, by: "update" })`                       |
| `controlled`  | reconciles records with a controller                      | none, or `{ approval: true }`                        | `controlled()`                                              |
| `bindable`    | lets installations and machines bind to objects           | `{ by }`                                             | `bindable({ by: "manage" })`                                |
| `suspendable` | lets scope objects be suspended                           | `{ by }`                                             | `suspendable({ by: "update" })`                             |
| `fencing`     | fences a scope while it moves between machines            | `{ by }`                                             | `fencing({ by: "cancel" })`                                 |
| `provisioned` | provisions objects as a kind's resources                  | `{ kind }`                                           | `provisioned({ kind: ConnectionKind })`                     |
| `propagated`  | replicates objects into the scopes inside theirs          | `{ where }`                                          | `propagated({})`                                            |
| `published`   | publishes chosen fields to a scope up the chain           | `{ to, where, fields }`                              | `published({ to: "universe", fields: ["title"] })`          |
| `audited`     | records reads in the audit, beside writes                 | `{ reads }`                                          | `audited({ reads: true })`                                  |
| `declarable`  | lets stacks declare the objects                           | the fields a stack declares                          | `declarable(["release"])`                                   |

### Composition

An object can nest in, attache to, extend or link to any other object.

| Way    | Per parent | Child declares                           | Parent declares                         | Example                    |
| ------ | ---------- | ---------------------------------------- | --------------------------------------- | -------------------------- |
| nest   | many       | `nested({ in: notebook, add })`          | nothing                                 | notes in a notebook        |
| attach | many       | `nested({ in: "any", add })`             | `attachments: [comment.attach({ by })]` | comments on a task         |
| extend | one        | `nested({ in: "any", once: true, add })` | `attachments: [task.extend({ by })]`    | an email that is a task    |
| link   | many       | the `link` type                          | nothing                                 | a task that blocks another |

### Moving

`move` puts an object after a sibling, first for `null`, or last, in one call with its new parent or field value.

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

### Titles

Every object has a title, which lists, pickers, mentions and the command line show.

| Order | Titled by                                | Example                           |
| ----- | ---------------------------------------- | --------------------------------- |
| 1     | the field `presentable({ title })` names | `presentable({ title: "label" })` |
| 2     | its `title` field                        | a page's `title`                  |
| 3     | its `name` field                         | an installation's `name`          |
| 4     | its identifier                           | a session's `id`                  |

A `name` is an identifier people choose, such as `tasks`; a `title` is text people edit, such as "Q3 plan".
A title field is text, a choice or a message, and a message renders in the reader's locale.

### Constraints and indexes

`constraints` are rules each database keeps over the objects' columns, by name.
`indexes` are keys unique across databases, claimed in the universe or an enclosing type, such as an account's handle.

| Constraint   | What it keeps                                                                | Example                                                                                    |
| ------------ | ---------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------ |
| `check`      | a condition every object meets                                               | `{ kind: "check", condition: { name: { characters: "a-z0-9.*-" } } }`                      |
| `index`      | an ordered index, `unique` for one object per key, `where` for a partial one | `{ kind: "index", on: ["scope"], unique: true, where: { kind: "personal" } }`              |
| `unique`     | columns whose non-null values are distinct together                          | `{ kind: "unique", on: ["clientId"] }`                                                     |
| `foreignKey` | a reference to another type's columns, with its delete action                | `{ kind: "foreignKey", on: ["scope"], references: { object: () => account, on: ["id"] } }` |

| Index option | What it is                                                    | Example          |
| ------------ | ------------------------------------------------------------- | ---------------- |
| `on`         | the indexed fields, in key order                              | `["handle"]`     |
| `across`     | the scope of the keys' uniqueness: the universe or a type     | `() => universe` |
| `namespace`  | the namespace shared with other types' same-named indexes     | `"handle"`       |
| `fold`       | characters keys leave out, so lookalike values claim one name | `"hyphens"`      |

### Conditions

Conditions are `@destack/db`'s JSON conditions, with every comparison its `Condition` reference lists.
A type takes them in `list` and `updateMany` filters, `check` constraints, partial indexes, rollups and `propagated`.

### method

Every type has the standard methods, as AIP-131 to AIP-135 have them, each with its permission.

| Method                                         | What it does                                                                          |
| ---------------------------------------------- | ------------------------------------------------------------------------------------- |
| `get`, `list`                                  | reads one object, or a page of them                                                   |
| `create`, `createMany`                         | creates one object, or one per item                                                   |
| `update`, `delete`                             | changes or deletes one object                                                         |
| `updateMany`, `deleteMany`                     | changes or deletes every matching object                                              |
| `updateItems`                                  | updates listed objects at their revisions, all or none                                |
| `query(options)`, `mutation(options)`          | declares a method of the type's own, as in tRPC                                       |
| `findMany`, `findFirst`, `aggregate`, `groups` | reads, awaited once or followed with `.subscribe()`                                   |
| any write                                      | returns a `Submission`: awaited for the home's answer, `.predicted` for the local one |

### MethodContext

An implementation's method takes a `MethodContext`.

| Member                             | What it is                                            |
| ---------------------------------- | ----------------------------------------------------- |
| `input`, `target`, `caller`, `now` | the input, the loaded object, who calls, and the time |
| `update`, `insert`, `remove`       | writes the target or other rows                       |
| `mutate(caller, calls)`            | runs other methods in this transaction                |
| `query`, `read`                    | reads through methods, or reads rows                  |
| `check`, `require`, `permits`      | decides permissions                                   |

### Calls

A method's implementation gives a handler, or these phases, run in order.

| Phase                                               | Runs                                     | What it does                                                                    |
| --------------------------------------------------- | ---------------------------------------- | ------------------------------------------------------------------------------- |
| `authorize(call)`                                   | server or sandbox                        | refuses the call before any outside work                                        |
| `relate(call, object)`                              | server or sandbox                        | names a creation's owner and the subjects it starts related to                  |
| `expand(call)`                                      | server or sandbox                        | lists the calls to run first, each as its own caller                            |
| `prepare(call)`                                     | server or sandbox                        | does outside work under `call.idempotencyKey`, so the method is never predicted |
| `handle(call, next)`                                | server or sandbox, predicted on a client | writes the call's rows, `next()` running the standard behaviour                 |
| `confirm(call, prepared)`, `cancel(call, prepared)` | server                                   | finishes or undoes the outside work after the transaction, at least once        |

### Undo

`client.$undoStack` undoes and redoes the client's own changes, each against the object as it is now.

| Verb            | What it does                                                        |
| --------------- | ------------------------------------------------------------------- |
| `undo`, `redo`  | inverts the newest group as one mutation                            |
| `close()`       | ends the open group, as a page does on each pointer press and focus |
| `watch(signal)` | yields `{ canUndo, canRedo }` now and after each change             |

A change joins the open group when it composes into it within 500 ms.

| Method                  | Composes into the previous change when              |
| ----------------------- | --------------------------------------------------- |
| `update`, `move`        | it changes the same object                          |
| text `edit`             | it types or deletes next to the previous characters |
| `mutation({ compose })` | `compose(previous, next)` returns one step          |
| any other method        | never                                               |

A method declared with `isUndoable: false`, such as `draft.set`, stays out of undo.

```ts
import { principal } from "@destack/access";
import { argument, plural, t } from "@destack/locale";
import { defineObject, field } from "@destack/object";

/** A person's sort of a list, which undo leaves alone. */
export const sorting = defineObject(
    {
        name: "sorting",
        plural: "sortings",
        title: t`${plural(argument("count"), { one: "Sorting", other: "Sortings" })}`,
        scope: [principal.user],
        fields: { field: field.string() },
        access: { permissions: ["read", "write"] },
    },
    (method) => ({
        create: method.create("write", { isUndoable: false }),
        update: method.update("write", { isUndoable: false }),
    }),
);
```

### Drafts

A `draft` keeps a person's unfinished edits under a key in an installation, on all their devices.
`draft.set` replaces the edits kept under the key, and both of its methods stay out of undo.

| Field          | What it holds                                         |
| -------------- | ----------------------------------------------------- |
| `installation` | the installation whose view edits it                  |
| `key`          | what it edits, unique in the installation, 1 to 200   |
| `value`        | the edits as JSON, at most 64 KB                      |

### defineAction

`defineAction(definition)` declares an operation people run, as VS Code's commands: with a `call`, it calls a method of a type, the package's own or another's; without one, a view handles it.

| Option                | What it is                                                             |
| --------------------- | ---------------------------------------------------------------------- |
| `name`, `title`       | the name with the type it calls, such as `task.moveTo`, and the title  |
| `summary`, `keywords` | what it does, and other words people search it by                      |
| `category`            | the group menus and the palette show it under                          |
| `keybinding`          | the key combinations until a person chooses others, as below           |
| `focus`               | `"page"` by default, outside form fields, or `"any"`                   |
| `isDestructive`       | whether it removes, which people confirm where a call removes for good |
| `isRepeated`          | whether its list stays open for several picks, such as labels          |
| `input`               | what it takes, each from where the person is or asked                  |
| `call`                | the method it calls, prepared from its inputs                          |

### Keybindings

`keybinding` is one key combination or several, and may differ on Macs, as VS Code's `key` and `mac` do.
Menus show the first, and a person's choice replaces them all.

| Form                                              | Runs it by                                      |
| ------------------------------------------------- | ----------------------------------------------- |
| `"mod+shift+g"`                                   | Command on Macs, Control elsewhere              |
| `["plus", "="]`                                   | either                                          |
| `"g m"`                                           | G, then M                                       |
| `{ key: "delete", mac: ["backspace", "delete"] }` | Delete, and on Macs either of their delete keys |

### Action inputs

An action's inputs come from the place the person is in, from what is given, else the person is asked.

| Input                                                       | What it takes                                       |
| ----------------------------------------------------------- | --------------------------------------------------- |
| `selected(type, where?)`                                    | the selected objects, else the one the person is at |
| `current(type, where?)`                                     | the object the person is at                         |
| `picked(type, where?)`                                      | an object the person picks                          |
| `field.…`, `schema.…`                                       | a value the person gives                            |
| `defineVariable({ name, label, value })`                    | a value a place provides                            |
| `.optional()`, `.exactOptional()`                           | the same, or nothing, for objects and variables     |
| `me`, `space`, `now`                                        | the person, the space, and the time                 |
| `type.prepare(method, input)`, `input.prepare(…)` in `call` | the call of a method on the type, or on the objects |

### Place

A place is what a part of a page gives to the actions in it, and an input reads the nearest.

| Verb                                 | What it does                                               |
| ------------------------------------ | ---------------------------------------------------------- |
| `Place.current(reference)`           | gives the object a page or row is about                    |
| `Place.selected(references)`         | gives the selected objects, each to inputs of its type     |
| `place.with(variable, value)`        | gives a variable's value                                   |
| `place.with(creating(type), values)` | gives what a new object there starts with                  |
| `selected(type).read(places)`        | reads what the nearest place gives, as every variable does |

### Choices

`field.choices` lists the values of an enum or a state, with how each looks; a person, a picker, a board and a filter read each as a `Choice`.

| Who owns the values | How to declare them                                                                    |
| ------------------- | -------------------------------------------------------------------------------------- |
| code                | ``field.enum({ low: { title: t`Low`, icon: "arrow-down", color: "gray" } })``          |
| code, as states     | ``field.state({ initial, final, transitions, states: { open: { title: t`Open` } } })`` |
| people              | an object type with an appearance and `orderable`, and `field.reference(status)` to it |
| nobody reads them   | `field.enum(["current", "staged"])`                                                    |

### Layouts

`type.layouts` lists the layouts of a type.

| Layout                 | For                                                | What it does                           |
| ---------------------- | -------------------------------------------------- | -------------------------------------- |
| `ObjectTableLayout`    | every type                                         | shows a row per object                 |
| `ObjectTreeLayout`     | a type with its own parent field                   | nests objects under their parents      |
| `ObjectBoardLayout`    | each enum, state, and reference to ordered objects | groups objects into a column per value |
| `ObjectCalendarLayout` | each time field                                    | shows objects on their days            |
| `ObjectTimelineLayout` | a type that declares one                           | draws objects along a time axis        |
| `ObjectGalleryLayout`  | a type with a cover                                | shows a card per object                |

### definePackage

`definePackage({ title, description, icon, color, objects, views, actions, mounts, resources, access, errors })` declares a package's handle, with how people recognise it: its title, its description, its Phosphor icon and the swatch the stack draws it in.
`implementPackage(handle, code)` implements it, from code or per installation.

## Examples

### Share an object

`shareable` gives a type `grant`, `revoke`, `relationships` and `explain`.
A grant relates a person to the object by a relation, such as `editor`.

```ts
import { argument, plural, t } from "@destack/locale";
import { principal } from "@destack/access";
import { defineObject, field, shareable } from "@destack/object";
import type { DeviceReplica } from "@destack/object/device";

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
    client: DeviceReplica<{ readonly notebook: typeof notebook }>,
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

### Nest notes with a count and a trash

`nested` keeps notes inside a notebook, `field.rollup` counts them on each read of it, and `recoverable` keeps deleted notes for 30 days.

```ts
import { argument, plural, t } from "@destack/locale";
import { defineObject, field, nested, recoverable } from "@destack/object";

// declare notebooks with a count of their notes that are not deleted
const notebook = defineObject({
    name: "notebook",
    plural: "notebooks",
    title: t`${plural(argument("count"), { one: "Notebook", other: "Notebooks" })}`,
    container: "scope",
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
        recoverable({ within: { days: 30 }, by: "write" }),
    ],
});
```

### Make an email a task

`extend` makes an email a task.

```ts
import { principal, through, union } from "@destack/access";
import { argument, plural, t } from "@destack/locale";
import { defineObject, field, nested } from "@destack/object";
import type { DeviceReplica } from "@destack/object/device";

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
    (method) => ({ create: method.create("write") }),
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
    (method) => ({ create: method.create("write") }),
);

/** Make an email a task, and list the emails whose task is open. */
export async function payInvoice(
    client: DeviceReplica<{ readonly email: typeof email; readonly task: typeof task }>,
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
import type { DeviceReplica } from "@destack/object/device";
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
    (method) => ({ create: method.create("write") }),
);

/** Make one task block another, then read the blocked one with its backlinks. */
export async function block(
    client: DeviceReplica<{ readonly link: typeof link; readonly task: typeof task }>,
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

### Create or update by a unique key

`onConflict` answers the existing object whose `key` the created row matches, changing the fields `update` lists.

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
    (method) => ({
        create: method.create("write", { onConflict: { key: "label", update: ["color"] } }), // Drizzle's onConflictDoUpdate
    }),
);
```

### Address a board by its name

`key` lets calls address an object by a field instead of its identifier.
The value is unique among the live objects of its scope, and deleting the object frees it.

```ts
import { argument, plural, t } from "@destack/locale";
import { defineObject, field, recoverable, shareable } from "@destack/object";
import type { DeviceReplica } from "@destack/object/device";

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
        traits: [shareable({}), recoverable({ within: { days: 30 }, by: "write" })],
    },
    (method) => ({
        get: method.get("read"),
        create: method.create("write", { fields: ["name"] }),
    }),
);

/** Get the roadmap board by its name, delete it, and create a new one under the same name. */
export async function replaceRoadmap(
    client: DeviceReplica<{ readonly board: typeof board }>,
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
import type { DeviceReplica } from "@destack/object/device";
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

// number issues within their team, read live as TRK-214 from the team's current key
const issue = defineObject({
    name: "issue",
    plural: "issues",
    title: t`${plural(argument("count"), { one: "Issue", other: "Issues" })}`,
    container: "scope",
    fields: { team: field.reference(team, { delete: "restrict" }), title: field.string() },
    access: { permissions: ["read", "write"] },
    traits: [numbered({ within: "team", identifier: "live" })],
});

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
/** File an issue, and read the identifier its store issued. */
export async function file(
    client: DeviceReplica<{ readonly issue: typeof issue }>,
    scope: string,
    team: ObjectReference & { readonly id: Identifier<"team"> },
    reader: Pick<Snapshot, "read">,
) {
    const filed = await client.issue.create({ scope, team, title: "Usage" });

    return await Numbered.identifier(issue, filed, reader);
}

/** Open an issue by its identifier, also one it had before it moved. */
export async function open(scope: string, named: string, reader: Pick<Snapshot, "read">) {
    return await Numbered.find(issue, scope, named, reader);
}
```

### Search, filter and order

`searchable` indexes text, and `list` combines a `SEARCH` with other conditions.

```ts
import { argument, plural, t } from "@destack/locale";
import { defineObject, field, searchable } from "@destack/object";
import type { DeviceReplica } from "@destack/object/device";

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
    client: DeviceReplica<{ readonly article: typeof article }>,
    scope: string,
) {
    return await client.article.findMany({
        scope,
        where: { AND: [{ SEARCH: "ada" }, { status: "published" }] },
        orderBy: { title: "asc" },
    });
}
```

### Add a method

A type declares its own method for a change `update` can't make.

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
        archive: method.mutation({ title: t`Archive`, permission: "write" }),
    }),
).implement({
    methods: {
        archive: async (call) => call.update({ archivedAt: call.now }),
    },
});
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

### Declare an action

`setStatus` sets the status of the selected tasks, by its key, menus and the palette.

```ts
import { argument, plural, t } from "@destack/locale";
import { defineAction, defineObject, field, selected, shareable } from "@destack/object";

// declare a task
const task = defineObject({
    name: "task",
    plural: "tasks",
    title: t`${plural(argument("count"), { one: "Task", other: "Tasks" })}`,
    container: "scope",
    fields: { status: field.enum(["open", "done"]) },
    traits: [shareable({})],
});

// set the status of the selected tasks
export const setStatus = defineAction({
    name: "task.setStatus",
    title: t`Change status`,
    keybinding: "s",
    input: { tasks: selected(task), status: field.enum(["open", "done"]) },
    call: ({ tasks, status }) => tasks.prepare("update", { status }),
});
```

### Follow a query and write offline

An `DeviceReplica` replicates a scope into a local database.
Its queries follow the replica, and its writes show at once and settle later.

```ts
import { argument, plural, t } from "@destack/locale";
import { defineObject, field } from "@destack/object";
import type { DeviceReplica } from "@destack/object/device";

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
    (method) => ({ list: method.list("read"), update: method.update("write") }),
);

/** Print the note titles as they change, star a note, and undo it. */
export async function starAndUndo(
    client: DeviceReplica<{ readonly note: typeof note }>,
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

`node.search` finds the searchable objects of some types, the most relevant and newest first, and follows them live.
With `typos: "correct"` a text that finds nothing is searched as it was most likely meant, which the result tells.

```ts
import type { ObjectType } from "@destack/object";
import type { ObjectReplica } from "@destack/object/client";

/** Print the ten best matches as they change. */
export async function printMatches(
    node: ObjectReplica,
    types: readonly ObjectType[],
    text: string,
    signal: AbortSignal,
) {
    const live = node.$search(text, { types, limit: 10, typos: "correct" });
    for await (const { text: found, isCorrected, hits } of live.watch(signal)) {
        console.log(isCorrected ? `results for ${found}` : "results");
        console.log(hits.map(({ reference, row }) => [reference.id, row["title"]]));
    }
    await live.close();
}
```

### Send and show a file

An `ObjectFileClient` sends a file in parts, each again until it arrives, and a write then stores it in its field.

```ts
import { argument, plural, t } from "@destack/locale";
import { defineObject, field } from "@destack/object";
import type { ObjectFileClient } from "@destack/object/client";
import type { DeviceReplica } from "@destack/object/device";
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
    (method) => ({ get: method.get("read"), create: method.create("write") }),
);

/** Send a chosen file, printing how far it is, and create a photo of it. */
export async function add(
    client: DeviceReplica<{ readonly photo: typeof photo }>,
    files: ObjectFileClient,
    chosen: File,
) {
    // send the file
    const upload = files.upload(chosen, { name: chosen.name, type: chosen.type });
    upload.watch(() => console.log(upload.status, upload.loaded / upload.size));
    const image = await upload.done;

    return await client.$collection(photo).create({ image }).predicted;
}

/** Show a photo, streamed and by range as the browser asks. */
export function show(files: ObjectFileClient, shown: ObjectReference, image: HTMLImageElement) {
    image.src = files.address(shown, "image");
}
```

### Convert stored rows

`convert` reads rows and inputs of an earlier edition into the current fields.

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

Editions only go forward, and a type's outputs only gain fields.

## Comparison

### Convex

Methods, reactive queries and optimistic writes basically follow Convex.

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
