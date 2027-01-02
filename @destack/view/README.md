# @destack/view

Build a package's views with Solid, reading and changing its space's objects live.

## Overview

`@destack/view` is Destack's view layer, like Next.js on Solid 2 with live objects.
You declare a view with its routes and state, and the view changes as its objects change.

1. **Views**: declare a view with `defineView`, and the object types it opens.
2. **Widgets**: declare a widget with `defineWidget`, which people place on a screen.
3. **Live data**: read objects with `useQuery`, and see every change at once.
4. **Files**: load photos, code, fonts and texts from the device after the first time.
5. **Offline**: open Home and every app without a connection.
6. **Notifications**: show notifications while every page is closed.
7. **Forms**: let people edit values with `useForm`, and submit them when they are valid.
8. **Actions**: run actions with `handle`, on the objects a part of a page shows.
9. **Pages**: show routes with `Outlet`, `useLink` and `useLocation`, and set the document, settings and motion.
10. **Frame**: run in Home's frame through `Shell`, and show statuses on its rail tile with `defineStatus` and `StatusItem`.
11. **Scenarios**: click, type and check a view in its scenarios with `viewInteraction`.

For example, this is how you declare a notes view that lists notes live.

```tsx
import { argument, plural, t } from "@destack/locale";
import { defineObject, field, shareable } from "@destack/object";
import { type JSX, Outlet, useClient, useQuery } from "@destack/view";
import { defineRoute, defineView } from "@destack/view/declare";

// declare a note type
const note = defineObject({
    name: "note",
    plural: "notes",
    title: t`${plural(argument("count"), { one: "Note", other: "Notes" })}`,
    container: "scope",
    fields: { title: field.string() },
    traits: [shareable({})],
});

/** List the notes, live. */
function Notes() {
    const client = useClient({ note });
    const notes = useQuery(() => client.note.findMany({ orderBy: { title: "asc" } }));

    return <p>{notes().length} notes</p>;
}

// declare a view that lists notes
export const notes = defineView({
    name: "notes",
    title: t`Notes`,
    categories: ["main"],
    objects: [note],
    routes: [defineRoute("/", { title: t`Notes`, component: async () => ({ default: Notes }) })],
    component: async () => ({ default: (): JSX.Element => <Outlet view={notes} /> }),
});
```

## Reference

### Views

`defineView` declares a view of a package: its routes, its state and the component that draws it.
The state lives in the address's query, so a reload or a shared link opens the same view.

```ts excerpt src/declare/view.ts
/** A view as its package defines it, with the schema of its own state. */
export interface ViewDefinition<State extends schema.Object = schema.Object> {
    /** The name, unique among the package's views. */
    readonly name: string;
    /** The view's name as people read it, such as in a window's title or a launcher. */
    readonly title: Message;
    /** The object types the view reads and changes, wherever its context opens them. */
    readonly objects?: readonly ObjectType[];
    /** The view's routes, the first matching a path showing it. */
    readonly routes?: readonly Route[];
    /** The view's panels, which a shell draws beside its tabs. */
    readonly panels?: readonly PanelDefinition[];
    /** The view's own state, which its address's query writes. */
    readonly state?: State;
    /** The roles clients open the view in, such as a person's start view. */
    readonly categories?: readonly ViewCategory[];
    /** The view's own actions. */
    readonly actions?: readonly Action[];
    /** The keys that run actions, over each action's own; a key bound twice runs the nearest. */
    readonly keybindings?: readonly ViewKeybinding[];
    /** Who the view serves: a signed-in person by default, or anyone. */
    readonly audience?: ViewAudience;
    /** The packages the view calls as its user, such as observability. */
    readonly packages?: readonly Package[];
    /** Load the module whose default export is the root component. */
    readonly component: () => Promise<{ readonly default: Component }>;
    /** How the view renders, in the browser when absent. */
    readonly render?: ViewRender;
}
```

A view renders in the browser by default, or is prerendered at build as a static site with `pages`.
A site hydrates only its `islands/` components.

```ts excerpt src/declare/view.ts
/** How a view renders: in the browser, or prerendered at build. */
export type ViewRender =
    | {
          /** Rendered by the browser from the view's mount module. */
          readonly mode: "client";
      }
    | {
          /** Prerendered at build, only its `islands/` components hydrate. */
          readonly mode: "static";
          /** The site's public origin, for absolute URLs in the sitemap, the feed and links. */
          readonly origin: string;
          /** Load the page shell wrapping the component, the view runtime's when absent. */
          readonly document?: () => Promise<{ readonly default: Component }>;
          /** Load the module of its paths, not-found path and endpoints, on the server. */
          readonly pages: () => Promise<Site>;
      };
```

### Widgets

`defineWidget` declares a widget, such as the tasks that are due next.
People place widgets on a screen, move and resize them, and set the properties of each.

```tsx
import { t } from "@destack/locale";
import { field } from "@destack/object";
import type { JSX } from "@destack/view";
import { defineScreen, defineWidget } from "@destack/view/declare";

/** The tasks that are due next. */
export const next = defineWidget({
    name: "next",
    title: t.context("title")`Up next`,
    sizes: {
        smallest: { columns: 3, rows: 3 },
        default: { columns: 8, rows: 8 },
        largest: { columns: 12, rows: 24 },
    },
    ground: "card",
    properties: { title: field.boolean().default(true) },
    component: async () => ({ default: (): JSX.Element => <p>Call the printer</p> }),
});

/** The first screen, which each person arranges. */
export const start = defineScreen({
    name: "start",
    title: t.context("title")`Home`,
    widgets: { next: { widget: next } },
});
```

`WidgetGrid` in `@destack/ui/widget` draws a screen as wide as the page allows, at the same places on each device.

| Device    | Columns |
| --------- | ------- |
| a desktop | 12      |
| a tablet  | 8       |
| a phone   | 4       |

### Live data

`useClient` opens the object types a grant allows, of any app, and `useQuery` reads them live.
The nearest `Loading` shows while a read loads, and the nearest `Errored` shows when it fails.

```tsx
import { argument, plural, t } from "@destack/locale";
import { defineObject, field, shareable } from "@destack/object";
import { Loading, useClient, useQuery } from "@destack/view";

/** A note. */
const note = defineObject(
    {
        name: "note",
        plural: "notes",
        title: t`${plural(argument("count"), { one: "Note", other: "Notes" })}`,
        container: "scope",
        fields: { title: field.string() },
        traits: [shareable({})],
    },
    (method) => ({ create: method.create() }),
);

/** List the notes, and add one. */
export function Notes() {
    // follow the notes in title order
    const client = useClient({ note });
    const notes = useQuery(() => client.note.findMany({ orderBy: { title: "asc" } }));

    // add a note, shown at once
    const add = () => client.note.create({ title: "Groceries" });

    return (
        <Loading fallback={<p>Loading notes</p>}>
            <p>{notes().length} notes</p>
            <button type="button" onClick={add}>
                Add
            </button>
        </Loading>
    );
}
```

A view reads its live data with hooks.

| Hook                        | What it gives                                          |
| --------------------------- | ------------------------------------------------------ |
| `useClient`                 | the object types to read and write                     |
| `useQuery`                  | the result of a query, after each change               |
| `useInfiniteQuery`          | the first rows of a list, and more as asked            |
| `useObject`                 | one object by its reference, in any scope              |
| `useSync`                   | the connection and the changes still waiting           |
| `useTextField`              | a collaborative text field, a `TextBuffer` per opening |
| `useSetting`                | a setting of the person or the space, and its setter   |
| `useObjectStoreDescription` | the packages and types the machine serves              |

### Files

The device stores the files its pages load, and a service worker reads them for every page of the origin.

| Event                            | What the device does                                               |
| -------------------------------- | ------------------------------------------------------------------ |
| A page uploads a file            | store it by its version                                            |
| A page loads an `immutable` file | read it, else request it once and store it                         |
| A page loads a `revalidate` file | request it, else read it as stored while the server is unreachable |
| The origin stores over 1 GiB     | remove unused files, except files of pages and of the last day     |
| The person signs out             | remove every file                                                  |

### Offline

Home and every app inside Home open without a connection, once the person opened Home online.
An untrusted app opens offline after the first visit.

| Event                               | What the device does                                     |
| ----------------------------------- | -------------------------------------------------------- |
| A person opens a page               | store the files and pages of every app                   |
| An app runs a new build             | replace the stored page after every new file is stored   |
| A page loads while the server fails | write the document from the stored head                  |
| Home opens an app without a server  | open the stored page, and sign in to the app once online |
| Another person signs in             | remove the pages, then store the pages of the new person |
| The person signs out                | remove every page                                        |

### Notifications

The service worker shows the pushes of the origin, also while every page is closed.

| Event                           | What the service worker does                                       |
| ------------------------------- | ------------------------------------------------------------------ |
| A push arrives                  | show a notification, in place of an earlier one with the same `id` |
| A person presses a notification | open the `object` in the page used last, else in a new page        |

### Forms

`useForm` tracks the values of a form, checks them with a schema, and submits them.

```tsx
import { schema } from "@destack/schema";
import { FormDraft, useDraft, useForm } from "@destack/view";
import type { ObjectReference } from "@destack/sync";

/** The task. */
declare const task: ObjectReference;

/** A title a person still writes. */
const TitleEdits = schema.object({ title: schema.string().exactOptional() });

/** Rename the task. */
declare function rename(title: string): Promise<void>;

const form = useForm({
    values: () => ({ title: "Plan the launch" }),
    schema: schema.object({ title: schema.string().min(1) }),
    submit: ({ title }) => rename(title),
    draft: useDraft(() => ({ object: task, field: "title" }), FormDraft.schema(TitleEdits)),
});
const field = form.field("title");
```

`form.field(name)` returns the `FormField` of one value, and its `field` and `item` find the values inside it.
When someone else changes a value a person edits, `conflict` returns their value until `keep` or `take` resolves it.

```ts excerpt src/form/form.ts
export class FormField<Value> {
    /** Read the value the form has now: the edited one, else the starting one. */
    value(): Value;
    /** Edit the value. */
    set(value: Value): void;
    /** Settle the value as the focus leaves it, and show why it is refused. */
    settle(): void;
    /** Read why the value or one inside it is refused, in the person's language. */
    problem(): string | undefined;
    /** Report whether a person edited the value. */
    isEdited(): boolean;
    /** Read what someone else set the value to as a person edits it, absent for nothing. */
    conflict(): FormConflict<Value> | undefined;
    /** Keep the person's value over someone else's. */
    keep(): void;
    /** Take someone else's value over the person's. */
    take(): void;
    /** Find a value inside an object. */
    field<Key extends keyof Value & string>(key: Key): FormField<Value[Key]>;
    /** Find the item of a list at an index, the last item once the list is shorter. */
    item<Item>(this: FormField<readonly Item[]>, index: number): FormField<Item>;
    /** Insert an item into a list, at its end by default. */
    insert<Item>(
        this: FormField<readonly Item[]>,
        item: Item,
        index: number = this.value().length,
    ): void;
    /** Remove an item from a list. */
    remove<Item>(this: FormField<readonly Item[]>, index: number): void;
    /** Move an item of a list to another index. */
    move<Item>(this: FormField<readonly Item[]>, from: number, to: number): void;
}
```

Every form stores its edits in a draft until they are saved, and a draft its schema refuses reads as none.
`useDraft` writes once the person pauses, and deletes the draft as soon as its value is undefined.

| Draft                      | Where the edits are                                    |
| -------------------------- | ------------------------------------------------------ |
| `useDraft(target, schema)` | on all the person's devices, with the object and field |
| `createDraft()`            | in the page, for a form that closes with it            |

### Actions

`handle(action, handler)` handles an action inside one element, and `useActions().handle` in the whole view.
When several elements handle an action, the innermost enabled one runs it, like a DOM event.

```tsx
import type { Action } from "@destack/object";
import { handle } from "@destack/view";

declare const bold: Action;
declare const editor: { bold(): void; hasSelection(): boolean };

<textarea ref={handle(bold, { run: () => editor.bold(), isEnabled: editor.hasSelection })} />;
```

A handler needs only `run`; menus read `isEnabled` and `isOn` reactively to draw the action.

```ts excerpt src/page/action.ts
/** What runs an action, and when it runs. */
export interface ActionHandler<Inputs extends ActionInputs = ActionInputs> {
    /** Run the action where the person was, with its inputs' values. */
    run(event: ActionEvent<Inputs>): Promise<void> | void;
    /** List the values a person picks an input from where they are, such as a board's columns. */
    readonly choices?: (input: string, element: Element | null) => readonly Choice[];
    /** Read the values an input has where the person is, which its list marks. */
    readonly current?: (input: string, element: Element | null) => readonly JsonValue[] | undefined;
    /** Title what it runs on where the person is, such as a tab, absent for the page's own. */
    readonly target?: (element: Element | null) => string | undefined;
    /** Report whether the handler runs where the person is, read reactively, as menus validate. */
    readonly isEnabled?: (element: Element | null) => boolean;
    /** Report whether it runs with some input values there, such as a direction a list moves in. */
    readonly accepts?: (values: Partial<ValuesOf<Inputs>>, element: Element | null) => boolean;
    /** Report whether what it turns on is on, absent for what turns nothing on. */
    readonly isOn?: (element: Element | null) => boolean | undefined;
}
```

`place(at)` gives a `Place` to the actions inside one element, and `useActions().place` gives one to the whole view.
An action reads its inputs from the nearest place.

```tsx
import { type ObjectType, Place } from "@destack/object";
import { place } from "@destack/view";

declare const task: ObjectType;
declare const scope: string;
declare const id: string;
declare const title: string;

<li ref={place(() => Place.current(task.reference(scope, id)))}>{title}</li>;
```

Buttons and menus draw an action with `useAction`, which follows its `ActionState` at an element.

```ts excerpt src/page/state.ts
/** What an action does at its place now, which buttons and menus draw. */
export interface ActionState {
    /** Report whether it runs. */
    readonly isEnabled: Accessor<boolean>;
    /** Report whether what it turns on is on, undefined for nothing. */
    readonly isOn: Accessor<boolean | undefined>;
    /** Read the one input left, undefined for none or several. */
    readonly input: Accessor<ActionInput | undefined>;
    /** Report whether a person picks the input from a list. */
    readonly isListed: Accessor<boolean>;
    /** List what the place's text finds to pick the input from, none without a text. */
    readonly choices: Accessor<readonly Choice[]>;
    /** List the values the input has: its handler's, else each value its rows have, once. */
    readonly values: Accessor<readonly JsonValue[]>;
    /** The current values as titled choices. */
    readonly current: Accessor<readonly Choice[]>;
    /** Report whether a choice is one of those values. */
    readonly isChosen: (choice: Choice) => boolean;
    /** Run it as a person does, with the input's value where it is given one. */
    readonly start: (value?: JsonValue) => void;
}
```

`useActions()` returns the `ActionRegistry` of the page; menus, buttons, keys and the palette all run actions through it.
`start` runs an action the way a menu or a key does, and shows failures, and `run` returns the results of its calls.

```ts excerpt src/page/action.ts
export class ActionRegistry {
    /** Handle an action in an element, else the whole page, and return what stops handling it. */
    handle<Inputs extends ActionInputs>(
        action: Action<Inputs>,
        handler: ActionHandler<Inputs>,
        element?: Element,
    ): () => void;
    /** Give a place to the actions in an element, else the whole page, until it stops. */
    place(at: PlaceAt, element?: Element): () => void;
    /** Run an action as a person does from a control, showing them where it fails. */
    start<Inputs extends ActionInputs>(
        action: Action<Inputs>,
        element: Element | null,
        given: Partial<ValuesOf<Inputs>> = {},
        trigger: Element | null = null,
    ): void;
    /**
     * Run an action where a person is, asking for what neither places nor the given values supply.
     *
     * A caller that gives values has decided, so it is asked only for required values it lacks.
     * A creation is asked only for required values too, as its object is complete without the rest.
     *
     * Return the result of each call, none for a handled action, absent once the person cancels.
     */
    run<Inputs extends ActionInputs>(
        action: Action<Inputs>,
        element: Element | null,
        given: Partial<ValuesOf<Inputs>> = {},
        trigger: Element | null = null,
    ): Promise<readonly unknown[] | undefined>;
    /** Report whether an action runs: handled at the focus, else calling a type the page opens. */
    has(action: Action, focus: Element | null, given: JsonObject = {}): boolean;
    /** List every action at an element, with the titled methods of the objects around it. */
    async at(element: Element | null): Promise<Action[]>;
    /** List the actions on the nearest target around an element, as its rows allow. */
    async on(element: Element | null): Promise<Action[]>;
    /** Find the nearest target of actions around an element, undefined for none. */
    targetAt(element: Element | null): ActionTarget | undefined;
    /**
     * Prompt the person for missing inputs through a part of the page until it stops.
     *
     * An action's own form opens for missing inputs only: a run with every value given skips it.
     */
    prompt(prompt: ActionPrompt, questions: ActionQuestions = "all"): () => void;
    /** Report results to the person through a part of the page until it stops. */
    report(report: ActionReport): () => void;
    /** List the key combinations that run an action: the person's, else the view's or its own. */
    keybindings(action: Action): Keybinding[];
}
```

Every page handles the standard actions.
The `keybindings` setting rebinds their keys, like `keybindings.json` in VS Code.

| Action    | Keys | What it does                                |
| --------- | ---- | ------------------------------------------- |
| `undo`    | ⌘Z   | undoes the newest change of the person      |
| `redo`    | ⇧⌘Z  | redoes the newest undone change             |
| `palette` | ⌘K   | opens the command palette, also from fields |

### Pages

Each route has a path pattern below its view, and the page shows the first route that matches its path.

| Pattern       | Path              | Parameters                                  |
| ------------- | ----------------- | ------------------------------------------- |
| `/`           | `/`               | none                                        |
| `/blog/:slug` | `/blog/hello`     | `slug` is `"hello"`                         |
| `/docs/*path` | `/docs/sync/push` | `path` is `"sync/push"`                     |
| `/:note`      | `/groceries`      | `note` is the note with the key `groceries` |

`useLocation` gives the page's address and state.
`navigate` moves the page.

```tsx
import { schema } from "@destack/schema";
import { useLocation } from "@destack/view";
import type { Route, View } from "@destack/view/declare";

/** The state of the notes view: a filter in the query. */
const NotesState = schema.object({ filter: schema.string().default("") });

declare const notes: View<typeof NotesState>;
declare const archive: Route;

const [location, navigate] = useLocation(notes);
navigate({ route: archive, parameters: {} });
navigate({ state: { filter: "draft" } });
```

Each move adds a history entry _or_ replaces the current one.

| Move                         | History                    |
| ---------------------------- | -------------------------- |
| to a route or new parameters | adds an entry              |
| to new state alone           | replaces the current entry |

The address reads at once, and `Outlet` alone looks up and waits for the route's objects.
A missing object fails only the route, and panels still read the address.

| Read                 | At `/groceries` on `/:note`              |
| -------------------- | ---------------------------------------- |
| `location().route`   | the route of `/:note`                    |
| `location().texts`   | `{ note: "groceries" }`                  |
| `location().objects` | `{ note }` when the navigation passed it |

`Outlet` shows the current route, and `useLink` gives an anchor a real address that moves the page.
A link to an object goes to the view's route for its type, else to Home, which opens the object in its own app.

```tsx
import { Outlet, useLink } from "@destack/view";
import type { ObjectReference } from "@destack/sync";

declare const page: ObjectReference;

function Navigation() {
    const link = useLink(notes);

    return (
        <nav>
            <a {...link({ route: archive, parameters: {} })}>Archive</a>
            <a {...link.object(page)}>Launch plan</a>
            <Outlet view={notes} />
        </nav>
    );
}
```

Each part of a page has its own module.

| Module                       | What it gives                                                |
| ---------------------------- | ------------------------------------------------------------ |
| `@destack/view/solid`        | Solid without the pages around it, for a server or an email  |
| `@destack/view/locale`       | the language of the person who reads                         |
| `@destack/view/bun/preload`  | compiles the views a Bun process renders, from the first one |
| `@destack/view/document`     | fonts, images, metadata and scripts                          |
| `@destack/view/setting`      | the standard settings, such as `appearance` and `theme`      |
| `@destack/view/motion`       | view transitions at the timing of the theme                  |
| `@destack/view/primitives/*` | browser primitives, such as `clipboard` or `resize-observer` |

### Frame

Home frames the view of each app and draws the space around it.

| Region | Owner | What it shows                                             |
| ------ | ----- | --------------------------------------------------------- |
| rail   | Home  | the person's spaces and apps, each tile with its statuses |
| header | Home  | the title of the app, and the title of the page           |
| start  | app   | the panels with `region: "start"`, such as a navigation   |
| main   | app   | the page                                                  |
| end    | app   | the panels with `region: "end"`, such as an inspector     |

Declare a panel in the `panels` of `defineView`.

```tsx
import { type JSX, useDocument } from "@destack/view";
import type { PanelDefinition } from "@destack/view/declare";

/** The inspector of the notes. */
export const inspector: PanelDefinition = {
    name: "inspector",
    title: t.context("title")`Inspector`,
    region: "end",
    component: async () => ({ default: Inspector }),
};

/** Render the identifier of the page's object. */
function Inspector(): JSX.Element {
    const document = useDocument();

    return <p>{document().object?.id ?? "No object"}</p>;
}
```

These functions read the page from its panels.

| Function         | What it returns                                |
| ---------------- | ---------------------------------------------- |
| `useDocument()`  | the object and the list of the page, or `null` |
| `useSelection()` | the objects the person selected on the page    |

`defineStatus` declares a kind of status.
`StatusItem` shows the status while it is mounted.

```tsx
import { t } from "@destack/locale";
import { defineStatus, Show, StatusItem } from "@destack/view";

declare const count: () => number;

export const selection = defineStatus({ name: "selection", title: t`Selection` });

<Show when={count() > 0}>
    <StatusItem status={selection} content={{ text: `${count()} selected` }} />
</Show>;
```

The app's tile shows its most urgent status on its corner: a danger tone first, then a warning, a success and work under way.
A click on the corner opens each status's panel, with its action and its `rows`, such as one row per running workflow.

```ts excerpt src/status/status.ts
/** What a status shows now: its text, icon, tone and progress, and what a click does. */
export const StatusContent = schema.object({
    /** What it shows, in the person's language. */
    text: schema.string().min(1),
    /** Its icon from the icon set, none without one. */
    icon: IconName.exactOptional(),
    /** How much it asks for attention, the default without one. */
    tone: StatusTone.exactOptional(),
    /** How far its work has come, none for a status without work. */
    progress: StatusProgress.exactOptional(),
    /** The action a click runs, or the panel's open button where it has rows, none for none. */
    action: DeclarationReference.exactOptional(),
    /** The rows a click opens in a panel, none for a status without a panel. */
    rows: schema.array(StatusRow).min(1).exactOptional(),
});

/** One row of a status's panel, such as one running workflow. */
export const StatusRow = schema.object({
    /** What it shows, in the person's language. */
    text: schema.string().min(1),
    /** Its icon from the icon set, none without one. */
    icon: IconName.exactOptional(),
    /** One muted line below its text, such as how many items are done, none without one. */
    detail: schema.string().min(1).exactOptional(),
    /** A short value at its end, such as the time it ran, else its share where it has one. */
    meta: schema.string().min(1).exactOptional(),
    /** How far its work has come, none for work without progress. */
    progress: StatusProgress.exactOptional(),
    /** How much it asks for attention, the default without one. */
    tone: StatusTone.exactOptional(),
    /** The action that dismisses it, none for a row that stays. */
    dismiss: DeclarationReference.exactOptional(),
    /** The input values that action runs with, none for an action that asks for none. */
    input: schema.jsonObject().exactOptional(),
});
```

Home and an app talk over a `MessageChannel` of their own.
The app's `Shell` opens it with `frame.connect` at Home's origin, and Home's `Frame` takes a port only from its frame's window and first origin.

| Noun           | Side | What it is                                                                   |
| -------------- | ---- | ---------------------------------------------------------------------------- |
| `Shell`        | app  | Home as the app sees it: what the app sends Home and asks of it              |
| `ShellRoot`    | app  | the component connecting a page to its `Shell`, which each view's mount adds |
| `Frame`        | Home | an app as Home sees it: where it is, and what it shows, runs and reports     |
| `FrameElement` | Home | the iframe opening an app's view, which its `Frame` attaches to              |
| `peek`         | app  | the action opening the one object the person is on in Home's peek            |

`FRAME_METHODS` lists each method by noun and verb, with its side, its parameters and its result.

| Method                | From  | Parameters                | Result |
| --------------------- | ----- | ------------------------- | ------ |
| `keybindings.forward` | shell | `{ keybindings }`         | none   |
| `location.navigate`   | shell | `{ object }`              | `null` |
| `action.run`          | shell | `{ action }`              | `null` |
| `focus.enter`         | shell | `{ edge }`                | none   |
| `lifecycle.set`       | shell | `{ state }`               | none   |
| `window.set`          | shell | `{ size, bottom }`        | none   |
| `location.set`        | frame | `{ path, object }`        | none   |
| `document.set`        | frame | `{ title, icon }`         | none   |
| `object.open`         | frame | `{ object, target }`      | none   |
| `actions.set`         | frame | `{ actions }`             | none   |
| `keybinding.run`      | frame | a `Keybinding`            | none   |
| `focus.leave`         | frame | `{ direction }`           | none   |
| `keys.escape`         | frame | `{}`                      | none   |
| `cover.set`           | frame | `{ isCovered }`           | none   |
| `size.set`            | frame | `{ height }`              | none   |
| `status.show`         | frame | a `StatusItem`            | none   |
| `status.hide`         | frame | `{ status }`              | none   |
| `sync.set`            | frame | `{ connection, waiting }` | none   |

#### Formats

An app opens its channel to the shell with `frame.connect`, which states the [format](../schema#format) of the frame, and the shell shows a refused format in `Frame.refusal`.
A host renders a view through the [workload protocol](../object#workload-protocol) of `@destack/object`.

| Format                    | Declared as       | What it covers                                                  | What another number does                          |
| ------------------------- | ----------------- | --------------------------------------------------------------- | ------------------------------------------------- |
| `destack.view.frame`      | `FRAME_FORMAT`    | the opening message, the messages and every method of the frame | the shell refuses with `frame connect is invalid` |
| `destack.object.workload` | `WORKLOAD_FORMAT` | `RenderRequest`, with the rest of the workload protocol         | the runner refuses the start                      |

A cache key marks each thing a view derives, and raising it makes that work stale.

| Cache key of            | What a raise does                                                    |
| ----------------------- | -------------------------------------------------------------------- |
| the image renditions    | the build renders every rendition again                              |
| the stored presentation | a page starts without its last presentation in the browser's storage |

### Scenarios

A scenario plays a component or a view, starting wherever its `set` step puts it.

| Scenario of | Start                                        |
| ----------- | -------------------------------------------- |
| component   | the component's properties                   |
| view        | the path below the view and the view's state |

`counterAdd` clicks a counter's button, and checks that it counts one.

```tsx
import { t } from "@destack/locale";
import { defineScenario } from "@destack/scenario";
import type { JSX } from "@destack/view";
import { viewInteraction } from "@destack/view/scenario";

/** A counter with a button that adds one. */
declare function Counter(properties: { readonly start?: number }): JSX.Element;

export const counterAdd = defineScenario({
    of: Counter,
    interaction: viewInteraction,
    name: "add",
    render: Counter,
    when: [
        {
            click: { role: "button", name: "Add" },
            then: [{ text: { role: "status" }, is: "1" }],
        },
    ],
});
```

`notesGroceries` opens the groceries note with the draft filter.

```tsx
import type { View } from "@destack/view/declare";
import { schema } from "@destack/schema";

/** The state of the notes view: a filter in the query. */
const NotesState = schema.object({ filter: schema.string().default("") });

declare const notes: View<typeof NotesState>;

export const notesGroceries = defineScenario({
    of: notes,
    interaction: viewInteraction,
    name: "groceries",
    when: [{ set: { path: "/groceries", state: { filter: "draft" } } }],
});
```

With `viewInteraction`, a scenario clicks, types and moves the pointer the way a person does.

| Step          | What it does                       |
| ------------- | ---------------------------------- |
| `focus`       | moves the focus to an element      |
| `click`       | clicks an element                  |
| `pointerMove` | moves the pointer onto an element  |
| `pointerDown` | presses the pointer                |
| `pointerUp`   | releases the pointer               |
| `wheel`       | turns the wheel under the pointer  |
| `press`       | presses a key, such as `Control+r` |
| `fill`        | replaces the value of a field      |
| `goBack`      | goes back with the browser         |

Scenarios run in a test DOM, and in Chromium with `--open`, `--matrix` or screenshots.
Journeys through app pages, and checks of where elements sit, go in `*.browser.scenario.tsx`, which always runs in Chromium.

```sh
destack test ./tasks
destack test ./tasks --open
destack test ./tasks --observe screenshot.png --matrix theme.appearance=light,dark
```

## Examples

### Prerender a static site

A static view prerenders its pages, and only its islands hydrate.
The view's keybindings run on its islands too, since its build writes them into each page.

```tsx
import { t } from "@destack/locale";
import { defineView } from "@destack/view/declare";

// prerender two pages, hydrating only islands
export const site = defineView({
    name: "site",
    title: t`Site`,
    component: async () => ({ default: () => <p>Hello</p> }),
    render: {
        mode: "static",
        origin: "https://example.com",
        document: async () => ({ default: () => "<!doctype html>" }),
        pages: async () => ({ paths: ["/", "/about/"] }),
    },
});
```

An island hydrates once the page is idle or a person presses it, or near the screen where it exports `hydration`.
The browser opens served content that a button names by `popovertarget` or `command`, even before the island hydrates.

```tsx
import { createSignal } from "@destack/view";
import type { IslandHydration } from "@destack/view/static";

/** Hydrate near the screen. */
export const hydration: IslandHydration = "visible";

/** Count presses. */
export default function Counter() {
    const [count, setCount] = createSignal(0);

    return <button onClick={() => setCount(count() + 1)}>{count()}</button>;
}
```

### Edit values with a form

`useForm` edits values, checks them with a schema and passes them to `submit`.
`useDraft` stores the unsaved edits on all the person's devices.

```tsx
import { schema } from "@destack/schema";
import type { ObjectReference } from "@destack/sync";
import { FormDraft, Show, useDraft, useForm } from "@destack/view";

/** A note's title. */
const Title = schema.object({ title: schema.string().min(1).max(20) });

/** A title a person still writes. */
const TitleEdits = schema.object({ title: schema.string().exactOptional() });

/** Rename a note, and keep its unsaved edits on all the person's devices. */
export function RenameNote(properties: {
    readonly note: ObjectReference;
    readonly title: string;
    readonly rename: (title: string) => Promise<void>;
}) {
    // edit the title, as a draft until it is saved
    const form = useForm({
        values: () => ({ title: properties.title }),
        schema: Title,
        submit: ({ title }) => properties.rename(title),
        draft: useDraft(
            () => ({ object: properties.note, field: "title" }),
            FormDraft.schema(TitleEdits),
        ),
    });
    const title = form.field("title");

    return (
        <form onSubmit={(event) => (event.preventDefault(), form.submit())}>
            <input
                value={title.value()}
                onInput={(event) => title.set(event.currentTarget.value)}
                onBlur={() => title.settle()}
            />
            <p>{title.problem()}</p>
            <button>Save</button>

            {/* the title someone else set meanwhile */}
            <Show when={title.conflict()}>
                {(theirs) => (
                    <button type="button" onClick={() => title.take()}>
                        Use “{theirs().value}”
                    </button>
                )}
            </Show>
        </form>
    );
}
```

### Bold the focused editor's selection

`handle` runs `bold` in the focused editor, while it has a selection.

```tsx
import { t } from "@destack/locale";
import { handle } from "@destack/view";
import { defineAction } from "@destack/object";

// declare bolding the selected text
export const bold = defineAction({
    name: "bold",
    title: t`Bold`,
    icon: "letter-b",
    category: t`Format`,
    keybinding: "mod+b",
});

/** Bold this editor's selection on the person's keys or from the palette, while it has focus. */
export function Editor(properties: {
    readonly hasSelection: () => boolean;
    readonly bold: () => void;
}) {
    return (
        <textarea
            ref={handle(bold, {
                run: () => properties.bold(),
                isEnabled: properties.hasSelection,
            })}
        />
    );
}
```

### Draw an action's choices

`useAction` lists the choices of an action, and marks the current ones.

```tsx
import type { Action } from "@destack/object";
import { For, useAction } from "@destack/view";

/** Render the choices of an action on the page as buttons. */
export function Choices(properties: { readonly action: Action }) {
    const own = useAction(() => ({ action: properties.action, element: null }));

    return (
        <For each={own.choices()}>
            {(choice) => (
                <button
                    aria-pressed={own.isChosen(choice) ? "true" : "false"}
                    onClick={() => own.start(choice.value)}
                >
                    {choice.title}
                </button>
            )}
        </For>
    );
}
```

### Set a page's metadata

`Metadata` sets the head of a page over the metadata around it.

```tsx
import { Metadata } from "@destack/view/document";

/** Title the pricing page, under the site's title template. */
export function PricingPage() {
    return (
        <Metadata title="Pricing" description="Plans for every team.">
            <h1>Pricing</h1>
        </Metadata>
    );
}
```

### Load a third-party script

`Script` loads a script once, for any number of components.

```tsx
import { Script } from "@destack/view/document";

/** Load the analytics script once the page is interactive. */
export function Analytics() {
    return <Script src="https://example.com/analytics.js" onReady={() => console.log("ready")} />;
}
```

### Open a note by its address

A route can show an object such as a note, and the note's address then ends in its key, like `/notes/groceries`.

```tsx
import { argument, plural, t } from "@destack/locale";
import { defineObject, field } from "@destack/object";
import type { ObjectReference } from "@destack/sync";
import { type JSX, Outlet } from "@destack/view";
import { defineRoute, defineView } from "@destack/view/declare";

// declare a note type
const note = defineObject({
    name: "note",
    plural: "notes",
    title: t`${plural(argument("count"), { one: "Note", other: "Notes" })}`,
    container: "scope",
    key: "slug",
    fields: { slug: field.string(), title: field.string() },
});

/** Show a note. */
function Note(properties: { readonly parameters: { readonly note: ObjectReference } }) {
    return <p>{properties.parameters.note.id}</p>;
}

// show a note at its key, such as /notes/groceries
export const notes = defineView({
    name: "notes",
    title: t`Notes`,
    objects: [note],
    routes: [
        defineRoute("/:note", {
            parameters: { note },
            component: async () => ({ default: Note }),
        }),
    ],
    component: async () => ({ default: (): JSX.Element => <Outlet view={notes} /> }),
});
```

`defineRoutes` declares both routes of a type at once: its list at its plural, and an object's page below it by its key.
The sidebar lists the layouts of a type with several as rows below its heading, such as an inbox and an archive.

```tsx
import { defineRoutes } from "@destack/view/declare";

// list notes at /notes, titled Diary, and show one at /notes/groceries
export const noteRoutes = defineRoutes(note, {
    title: t`Diary`,
    list: async () => ({ default: (): JSX.Element => <p>Notes</p> }),
    object: async () => ({ default: Note }),
});
```

### Change a person's setting

`useSetting` reads a setting of the person, and sets it where its value applies, or in a place the caller gives.
The target of `useSetting` moves the value between everywhere and the space, where the setting permits.

```tsx
import { appearance } from "@destack/view/setting";
import { useSetting } from "@destack/view";

/** Switch the person to dark where their appearance applies. */
export function Appearance() {
    const [value, set] = useSetting(appearance);

    return (
        <section>
            <p>{value() ?? "system"}</p>
            <button type="button" onClick={() => set("dark")}>
                Dark
            </button>
        </section>
    );
}
```

### Show a person's theme

`theme` is the theme of a person across every app, and null means the Destack theme.
Visitors of a public page see the theme of its package instead.

```ts
import { theme } from "@destack/view/setting";
import { titanTheme } from "@destack/theme/declare";

// change Titan's ground colors
export const chosen = theme.definition.schema.parse({
    ...titanTheme.definition,
    ground: {
        light: { background: "#fff8e7", foreground: "#3d5157", muted: "#f1e9d2" },
        dark: { background: "#00242e", foreground: "#eee8d5", muted: "#06323d" },
    },
});
```

### Animate a change in place

`startViewTransition` runs a change as a view transition of one element, at the timing of the theme.
Each given element morphs to its new place, and the change runs at once for people who want less motion.

```tsx
import { createSignal, For } from "@destack/view";
import { startViewTransition } from "@destack/view/motion";

export function Shuffle(properties: { readonly words: readonly string[] }) {
    const [words, setWords] = createSignal(properties.words);
    let list!: HTMLUListElement;

    // move the last word first, each word morphing to its new place
    const rotate = () =>
        void startViewTransition(
            list,
            () => setWords((current) => [...current.slice(-1), ...current.slice(0, -1)]),
            [...list.children].filter((child) => child instanceof HTMLElement),
        );

    return (
        <>
            <ul ref={list}>
                <For each={words()}>{(word) => <li>{word}</li>}</For>
            </ul>
            <button onClick={rotate}>Rotate</button>
        </>
    );
}
```

### Morph an item into its next place

`TransitionKey` marks what an element shows, and the element showing a key before a change morphs into the one showing it after.
A region gives its parts one `Transition` through `TransitionContext`, so a group of panes moves as one.

```tsx
import { createSignal, For } from "@destack/view";
import { startViewTransition, TransitionKey } from "@destack/view/motion";

export function Basket(properties: { readonly fruits: readonly string[] }) {
    const [shelf, setShelf] = createSignal(properties.fruits);
    const [basket, setBasket] = createSignal<readonly string[]>([]);
    let root!: HTMLDivElement;

    // move a fruit from the shelf to the basket, its item morphing across
    const pick = (fruit: string) =>
        void startViewTransition(root, () => {
            setShelf((all) => all.filter((each) => each !== fruit));
            setBasket((all) => [...all, fruit]);
        }, []);

    return (
        <div ref={root}>
            <ul>
                <For each={shelf()}>
                    {(fruit) => (
                        <li {...TransitionKey.of(() => fruit)} onClick={() => pick(fruit)}>
                            {fruit}
                        </li>
                    )}
                </For>
            </ul>
            <ul>
                <For each={basket()}>
                    {(fruit) => <li {...TransitionKey.of(() => fruit)}>{fruit}</li>}
                </For>
            </ul>
        </div>
    );
}
```

### Hold with a finger in a browser

Set the `pointer` global to `touch` to play a scenario with a finger.

```tsx
import { t } from "@destack/locale";
import { defineScenario } from "@destack/scenario";
import { viewInteraction } from "@destack/view/scenario";

// a note's title as a button
const Note = (properties: { readonly title: string }) => <button>{properties.title}</button>;

// hold the note under a finger for half a second, then let go
export const noteHold = defineScenario({
    of: Note,
    interaction: viewInteraction,
    name: "hold",
    globals: { pointer: "touch" },
    render: () => <Note title="Groceries" />,
    when: [
        { pointerMove: { role: "button", name: "Groceries" } },
        { pointerDown: {} },
        { wait: 500 },
        { pointerUp: {}, then: [{ focused: {}, is: "Groceries" }] },
    ],
});
```

### Show a scenario on a device

The `device` global plays a scenario at the size of a device, with its pointer and safe areas.
Set `orientation` to turn it, and `width` for a window that takes part of the screen.

| Kind    | Devices                                  |
| ------- | ---------------------------------------- |
| Phone   | `phone-small`, `phone`, `phone-large`    |
| Fold    | `foldable`                               |
| Tablet  | `tablet-small`, `tablet`, `tablet-large` |
| Laptop  | `laptop`, the default                    |
| Desktop | `desktop`, `desktop-large`               |

`destack test --matrix` plays the scenarios on each device and theme.
With `density=device`, a screenshot has the pixels of the device, such as 1320 by 2868 on `phone-large`.

```sh
destack test --tier scenario --matrix device=phone,tablet --matrix orientation=portrait,landscape --observe screenshot.png
```

### Show a space of an organization

The `membership` global shows a space of an organization, else the space is in the person's own account.
The scenario does not limit Home to its grant.

| Membership | The person in the space  |
| ---------- | ------------------------ |
| `owner`    | manages it               |
| `admin`    | manages it               |
| `member`   | reads it and works in it |

### Show a scenario

A development build serves its scenario page at `OriginPath.scenario`, and the `name` parameter picks the scenario.

```ts
import { OriginPath } from "@destack/package";

export function scenarioOf(origin: string): string {
    const query = new URLSearchParams({ name: "note.hold" });

    return `${origin}${OriginPath.scenario}?${query}`;
}
```

## Conventions

### Views

A package's `view/` folder should mirror its `object/` folder: one folder per object type, and one folder per view.
Routes run the queries, and the components below them take rows (of some form) - until two object types draw a component the same way and it moves into the kit (i.e. the usual).

```text
src/
├── object/
│   ├── project.ts
│   └── task.ts
└── view/
    ├── main/
    │   ├── view.ts                      the view's declaration, with every type's routes
    │   ├── root.tsx                     the frame, and the queries every route shares
    │   ├── navigation.tsx               the panel at the start: the lists of the view
    │   └── inspector.tsx                the panel at the end: the object the route shows
    ├── widget/
    │   ├── widget.ts                    every widget's declaration
    │   └── next.tsx                     one widget
    ├── screen/
    │   └── screen.ts                    every screen's declaration
    ├── project/
    │   └── ...
    └── task/
        ├── route.ts                     the routes of tasks: tasks and task
        ├── tasks.tsx                    the route of many tasks: reads the address, runs the queries
        ├── task.tsx                     the route of one task
        ├── cover.ts                     the cover of a task, where the standard one does not do
        ├── row.tsx                      a task as a row of a list: takes the row, runs no queries
        ├── page.tsx                     a task as a page
        └── tasks.browser.scenario.tsx   the journeys through the routes of tasks
```

### Routes

A package should have one view, `main`, and a further one only for a page that opens without the app around it, such as a sign-in.
Each type with a list or a page of its own should declare its routes in `view/<type>/route.ts`, and the view should have one route for the phases of all its types.

| Page                                     | Declare it with                                            |
| ---------------------------------------- | ---------------------------------------------------------- |
| a type's list and an object's page       | `defineRoutes(type, { list, object })`                     |
| a type shown only inside another         | no route, a folder with its parts alone                    |
| the archive, the trash and the templates | `definePhaseRoute` with `@destack/ui/object-phase`         |
| a page without a type behind it          | `defineRoute`, such as the start, a search or the settings |

### Files

Write each file in the same order: constants, styles, properties, the component, then its functions.

```tsx
import * as style from "@destack/style";
import type { JSX } from "@destack/view";

/** A task, as its row reads it. */
declare interface Task {
    /** The title. */
    readonly title: string;
}

/** The most characters of a title a row shows: a 640px row at about 8px per character. */
const TITLE_LENGTH = 80;

/** The styles of a task's row. */
const styles = style.create({ row: { display: "flex" } });

/** The properties of a task's row. */
export interface RowProperties {
    /** The task. */
    readonly task: Task;
}

/** Render a task as a row of a list. */
export function Row(properties: RowProperties): JSX.Element {
    return <div {...style.attrs(styles.row)}>{title(properties.task)}</div>;
}

/** Read a task's title as the row shows it, cut to the row's length. */
function title(task: Task): string {
    return task.title.slice(0, TITLE_LENGTH);
}
```

### Imports

Import a part of a kit by name, or the whole module as a namespace when a part has the same name.

| Import                                          | When                                |
| ----------------------------------------------- | ----------------------------------- |
| `import { BoardItem } from "@destack/ui/board"` | by default                          |
| `import * as board from "@destack/ui/board"`    | a part has the same name as `board` |

### Copy

Views follow the copy conventions of [`@destack/locale`](../locale#copy).
`Failure` messages are for developers: lowercase, without a period.

| Text              | Shape                               | Write                                               |
| ----------------- | ----------------------------------- | --------------------------------------------------- |
| state title       | what happened, without a period     | "Nothing here"                                      |
| state description | what to do                          | "Ask whoever runs this space to share it with you." |
| empty state       | what is missing, then how to add it | "No notes yet. Create one with ⌘N."                 |
| no results        | what found nothing                  | "No terms match these filters."                     |

## Comparison

### Next.js

Views, documents, fonts, images and metadata follow Next.js, on Solid 2.
Data comes from live queries instead of fetches.

| Next.js              | `@destack/view`              | Difference                         |
| -------------------- | ---------------------------- | ---------------------------------- |
| pages and layouts    | `defineView`, `defineRoute`  | declares the object types it opens |
| `fetch`, server data | `useClient`, `useQuery`      | live                               |
| server actions       | `client.<type>.<method>`     | show at once, settle at their home |
| static export        | `render: { mode: "static" }` | can hydrate only islands           |

### View transitions

Motion follows the View Transitions API, and shares an element between two places by a key, like React's `ViewTransition` and Framer Motion's `layoutId`.
The last element with a key in document order shows it.

| Prior art                                             | `@destack/view/motion` | Difference                                                  |
| ----------------------------------------------------- | ---------------------- | ----------------------------------------------------------- |
| `document.startViewTransition`                        | `startViewTransition`  | in one element where the browser can, at the theme's timing |
| React `ViewTransition` name, Framer Motion `layoutId` | `TransitionKey`        |                                                             |
| Framer Motion `LayoutGroup`                           | `TransitionContext`    |                                                             |
