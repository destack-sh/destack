# @destack/view

Build a package's views with Solid, reading and changing its space's objects live.

## Overview

`@destack/view` builds views on Solid 2, like Next.js with live objects.
A view shows objects to people, and changes as the objects change.

1. **Views**: declare a view with `defineView`, and the object types it opens.
2. **Live data**: read objects with `useQuery`, and see every change at once.
3. **Forms**: let people edit values with `useForm`, and submit them when they are valid.
4. **Actions**: run actions with `handle`, on the objects a part of a page shows.
5. **Pages**: show screens with `Outlet`, `useLink` and `useLocation`, and set the document, settings and motion.
6. **Frame**: run in Home's frame through `Shell`, and show statuses in its status bar with `defineStatus` and `StatusItem`.
7. **Scenarios**: click, type and check a view in its scenarios with `viewInteraction`.

For example, this is how you declare a notes view that lists notes live.

```tsx
import { argument, plural, t } from "@destack/locale";
import { defineObject, field, shareable } from "@destack/object";
import { type JSX, Outlet, useClient, useQuery } from "@destack/view";
import { defineScreen, defineView } from "@destack/view/declare";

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
    screens: [defineScreen("/", { component: async () => ({ default: Notes }) })],
    component: async () => ({ default: (): JSX.Element => <Outlet view={notes} /> }),
});
```

## Reference

### Views

`defineView(definition)` declares a view of a package.

```ts
import type { Message } from "@destack/locale";
import type { ActionKeybindingDefinition, ObjectType, Package } from "@destack/object";
import type { schema } from "@destack/schema";
import type { ViewAudience, ViewCategory } from "@destack/package";
import type { Component } from "@destack/view";
import type { ErrorFallbackProperties, Screen, ViewRender } from "@destack/view/declare";

interface ViewDefinition<State extends schema.Object> {
    /** The name, unique among the views of the package. */
    name: string;
    /** The title, such as in a window title or a launcher. */
    title: Message;
    /** The object types the view reads and changes. */
    objects?: ObjectType[];
    /** The screens of the view, the first matching a path showing it. */
    screens?: Screen[];
    /** The view's own state, which its address's query keeps. */
    state?: State;
    /** The roles of the view, such as `"main"`. */
    categories?: ViewCategory[];
    /** The keys the view binds to the actions of its package. */
    keys?: Record<string, ActionKeybindingDefinition>;
    /** Who the view serves: a signed-in person by default, or anyone. */
    audience?: ViewAudience;
    /** The packages to call as the user of the view. */
    packages?: Package[];
    /** Import the root component. */
    component: () => Promise<{ default: Component }>;
    /** Import the component for pending code or data. */
    loading?: () => Promise<{ default: Component }>;
    /** Import the component for a failure. */
    error?: () => Promise<{ default: Component<ErrorFallbackProperties> }>;
    /** How the view renders, in the browser by default. */
    render?: ViewRender;
}
```

A view renders in the browser, is prerendered at build, or renders per request on the server.

```ts
import type { Component } from "@destack/view";
import type { StaticSite } from "@destack/view/declare";

type ViewRender =
    | { mode: "client" }
    | {
          mode: "static";
          /** The public origin of the site. */
          origin: string;
          /** How pages hydrate: whole by default, or only their islands. */
          hydrate?: "page" | "islands";
          /** Import the page shell around the component. */
          document?: () => Promise<{ default: Component }>;
          /** Import the paths, the not-found path and the endpoints. */
          pages: () => Promise<StaticSite>;
      }
    | { mode: "server" };
```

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

These hooks read the live data of a view.

| Hook                        | What it gives                                          |
| --------------------------- | ------------------------------------------------------ |
| `useClient`                 | the object types to read and write                     |
| `useQuery`                  | the result of a query, after each change               |
| `useObject`                 | one object by its reference, in any scope              |
| `useSync`                   | the connection and the changes still waiting           |
| `useTextField`              | a collaborative text field, a `TextBuffer` per opening |
| `useSetting`                | a setting of the person or the space, and its setter   |
| `useObjectStoreDescription` | the packages and types the machine serves              |

### Forms

`useForm` holds the values of a form, checks them with a schema, and submits them.

```tsx
import { schema } from "@destack/schema";
import { useDraft, useForm } from "@destack/view";

/** Rename the task. */
declare function rename(title: string): Promise<void>;

const { kept, keep } = useDraft(() => "task-1/title");
const form = useForm({
    values: () => ({ title: "Plan the launch" }),
    schema: schema.object({ title: schema.string().min(1) }),
    submit: ({ title }) => rename(title),
    draft: { schema: schema.object({ title: schema.string().exactOptional() }), kept, keep },
});
const field = form.field("title");
```

`form.field(name)` returns a `FormField` for one value.

```ts
declare class FormField<Value> {
    /** Read the value: the edited one, else the starting one. */
    value(): Value;
    /** Edit the value. */
    set(value: Value): void;
    /** Finish editing the value, as on blur, and show any problem. */
    settle(): void;
    /** Read why the value is refused, in the language of the person. */
    problem(): string | undefined;
    /** Report whether the person edited the value. */
    isEdited(): boolean;
    /** Read the value that someone else set meanwhile. */
    conflict(): { value: Value } | undefined;
    /** Keep the edited value over the conflicting one. */
    keep(): void;
    /** Take the conflicting value over the edited one. */
    take(): void;
}
```

Every form keeps its edits in a draft until they are saved.
A person who leaves the page loses nothing.

| Draft                      | Where it keeps the edits                   |
| -------------------------- | ------------------------------------------ |
| `useDraft(key)`            | on all the person's devices, under the key |
| `FormDraft.memory(schema)` | in the page, for scenarios and tests       |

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

Every member of a handler but `run` is optional.

```ts
import type { Choice } from "@destack/object";
import type { JsonValue } from "@destack/schema";
import type { ActionEvent } from "@destack/view";

interface ActionHandler {
    /** Run the action with the values of its inputs. */
    run(event: ActionEvent): Promise<void> | void;
    /** List the values to pick an input from, such as the columns of a board. */
    choices?: (input: string, element: Element | null) => Choice[];
    /** Read the current values of an input. */
    chosen?: (input: string, element: Element | null) => JsonValue[];
    /** Title the target, such as a tab. */
    target?: (element: Element | null) => string | undefined;
    /** Report whether the handler runs now. */
    isEnabled?: (element: Element | null) => boolean;
    /** Report whether its toggle is on. */
    isOn?: (element: Element | null) => boolean;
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

`useAction(() => ({ action, element }))` follows the state of an action at an element, such as whether it is enabled.

```ts
import type { ActionInput, Choice } from "@destack/object";
import type { JsonValue } from "@destack/schema";
import type { Accessor } from "@destack/view";

interface ActionState {
    /** Report whether it is enabled. */
    isEnabled: Accessor<boolean>;
    /** Report whether its toggle is on, undefined for no toggle. */
    isOn: Accessor<boolean | undefined>;
    /** Read the input it still needs, when exactly one is left. */
    input: Accessor<ActionInput | undefined>;
    /** Report whether a person picks the input from a list. */
    isListed: Accessor<boolean>;
    /** List the values to pick the input from. */
    choices: Accessor<Choice[]>;
    /** List the current values of the input. */
    chosen: Accessor<JsonValue[]>;
    /** Report whether a choice is chosen. */
    isChosen: (choice: Choice) => boolean;
    /** Run it as a person does, with the picked value. */
    start: (value?: JsonValue) => void;
}
```

`useActions()` returns the `ActionRegistry` of the page.
Menus, buttons, keys and the palette all run actions through it.

```ts
import type { Shortcut } from "@destack/locale";
import type { Action } from "@destack/object";
import type { ActionPrompt, ActionReport, ActionTarget } from "@destack/view";

declare class ActionRegistry {
    /** Run an action as a person does, and tell them where it fails. */
    start(action: Action, element: Element | null, given?: Record<string, unknown>): void;
    /** Run an action and answer the results of its calls, absent once the person cancels. */
    run(
        action: Action,
        element: Element | null,
        given?: Record<string, unknown>,
    ): Promise<unknown[] | undefined>;
    /** Report whether an action runs at a focus. */
    has(action: Action, focus: Element | null): boolean;
    /** List every action at an element, with the methods of the objects around it. */
    at(element: Element | null): Promise<Action[]>;
    /** List the actions on the nearest row, card or page. */
    on(element: Element | null): Promise<Action[]>;
    /** Find the nearest row, card or page around an element, undefined for none. */
    targetAt(element: Element | null): ActionTarget | undefined;
    /** Let a part of the page ask the person for missing inputs, until the stop function runs. */
    prompt(prompt: ActionPrompt): () => void;
    /** Let a part of the page show failures to the person, until the stop function runs. */
    report(report: ActionReport): () => void;
    /** List the keys for an action: the ones of the person, else its own. */
    keybindings(action: Action, isCommand: boolean): Shortcut[];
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

Each screen has a path pattern below its view, the page shows the first screen that matches its path.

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
import type { Screen, View } from "@destack/view/declare";

/** The state of the notes view: a filter in the query. */
const NotesState = schema.object({ filter: schema.string().default("") });

declare const notes: View<typeof NotesState>;
declare const archive: Screen;

const [location, navigate] = useLocation(notes);
navigate({ screen: archive, parameters: {} });
navigate({ state: { filter: "draft" } });
```

Each move adds a history entry _or_ replaces the current one.

| Move                          | History                    |
| ----------------------------- | -------------------------- |
| to a screen or new parameters | adds an entry              |
| to new state alone            | replaces the current entry |

The address reads at once, and `Outlet` alone looks up and waits for the screen's objects.
A missing object fails only the screen, and panels still read the address.

| Read                 | At `/groceries` on `/:note`              |
| -------------------- | ---------------------------------------- |
| `location().screen`  | the screen of `/:note`                   |
| `location().texts`   | `{ note: "groceries" }`                  |
| `location().objects` | `{ note }` when the navigation passed it |

`Outlet` shows the current screen, and `useLink` gives an anchor a real address that moves the page.
A link to an object goes to the view's screen for its type, else to Home, which opens the object in its own app.

```tsx
import { Outlet, useLink } from "@destack/view";
import type { Screen, View } from "@destack/view/declare";
import type { ObjectReference } from "@destack/sync";

declare const notes: View;
declare const archive: Screen;
declare const page: ObjectReference;

function Navigation() {
    const link = useLink(notes);

    return (
        <nav>
            <a {...link({ screen: archive, parameters: {} })}>Archive</a>
            <a {...link(page)}>Launch plan</a>
            <Outlet view={notes} />
        </nav>
    );
}
```

Each part of a page has its own module.

| Module                       | What it gives                                                |
| ---------------------------- | ------------------------------------------------------------ |
| `@destack/view/document`     | fonts, images, metadata and scripts                          |
| `@destack/view/setting`      | the standard settings, such as `appearance` and `theme`      |
| `@destack/view/motion`       | view transitions at the timing of the theme                  |
| `@destack/view/primitives/*` | browser primitives, such as `clipboard` or `resize-observer` |

### Frame

Home frames the view of each app and draws the space around it.

| Region            | Owner | What it shows                                        |
| ----------------- | ----- | ---------------------------------------------------- |
| rail              | Home  | the apps of the space                                |
| sidebar           | app   | the navigation of the app                            |
| main              | app   | the content of the app                               |
| inspector         | app   | the side content of the app                          |
| status bar, start | Home  | the statuses of Home, such as the sync and workflows |
| status bar, end   | app   | the statuses of the app                              |

`defineStatus` declares a kind of status.
`StatusItem` shows the status while it is mounted.

```tsx
import { t } from "@destack/locale";
import { defineStatus, Show, StatusItem } from "@destack/view";

declare const count: () => number;

export const selection = defineStatus({ name: "selection", title: t`Selection`, priority: 20 });

<Show when={count() > 0}>
    <StatusItem status={selection} content={{ text: `${count()} selected` }} />
</Show>;
```

The bar shows the statuses of the highest `priority` that fit, and a right click on it hides or shows each one.
A status shows these fields.

| Field           | What it is                                                       |
| --------------- | ---------------------------------------------------------------- |
| `text`          | the text, which the bar clips to one short phrase                |
| `icon`          | an icon of the icon set                                          |
| `tone`          | `default`, `warning` or `danger`                                 |
| `progress`      | a share from 0 to 1, or `indeterminate`                          |
| `action`        | the action a click runs, else the arrow at the top of its panel  |
| `rows`          | the rows a click opens in a panel, such as each running workflow |
| `rows[].detail` | a row's muted line under its text                                |
| `rows[].meta`   | a row's short value at its end, such as `1m 12s`, else its share |

Home and an app talk over a `MessageChannel` of their own.
The app's `Shell` opens it with `frame.connect` at Home's origin, and Home's `Frame` takes a port only from its frame's window and first origin.

| Noun           | Side | What it is                                                                   |
| -------------- | ---- | ---------------------------------------------------------------------------- |
| `Shell`        | app  | Home as the app sees it: what the app tells Home and asks of it              |
| `ShellRoot`    | app  | the component connecting a page to its `Shell`, which each view's mount adds |
| `Frame`        | Home | an app as Home sees it: where it is, what it shows, runs and says            |
| `FrameElement` | Home | the iframe opening an app's view, which its `Frame` attaches to              |
| `peek`         | app  | the action opening the one object the person is on in Home's peek            |

`FRAME_METHODS` lists each method by noun and verb, with its side, its parameters and its answer.

| Method                | From  | Parameters                | Answer |
| --------------------- | ----- | ------------------------- | ------ |
| `keybindings.forward` | shell | `{ keybindings }`         | none   |
| `location.navigate`   | shell | `{ object }`              | `null` |
| `action.run`          | shell | `{ action }`              | `null` |
| `focus.enter`         | shell | `{ edge }`                | none   |
| `lifecycle.set`       | shell | `{ state }`               | none   |
| `location.set`        | frame | `{ path, object }`        | none   |
| `document.set`        | frame | `{ title, icon }`         | none   |
| `object.open`         | frame | `{ object, target }`      | none   |
| `actions.set`         | frame | `{ actions }`             | none   |
| `keybinding.run`      | frame | a `Keybinding`            | none   |
| `focus.leave`         | frame | `{ direction }`           | none   |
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

Two cache keys mark what a view derives, so raising one makes that work stale.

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

This scenario clicks a counter's button and checks that it counts one.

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
    description: t`Add one to a counter with its button.`,
    render: Counter,
    when: [
        {
            click: { role: "button", name: "Add" },
            then: [{ text: { role: "status" }, is: "1" }],
        },
    ],
});
```

This scenario opens the groceries note with the draft filter.

```tsx
import { t } from "@destack/locale";
import { defineScenario } from "@destack/scenario";
import type { View } from "@destack/view/declare";
import { viewInteraction } from "@destack/view/scenario";
import { schema } from "@destack/schema";

/** The state of the notes view: a filter in the query. */
const NotesState = schema.object({ filter: schema.string().default("") });

declare const notes: View<typeof NotesState>;

export const notesGroceries = defineScenario({
    of: notes,
    interaction: viewInteraction,
    name: "groceries",
    description: t`Open the groceries note with the draft filter.`,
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

Scenarios run in a test DOM, and in Chromium with `--open`, `--matrix` or screenshots.
Journeys through app pages in `*.browser.scenario.tsx` always run in Chromium.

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
        hydrate: "islands",
        document: async () => ({ default: () => "<!doctype html>" }),
        pages: async () => ({ paths: ["/", "/about/"] }),
    },
});
```

### Edit values with a form

`useForm` edits values, checks them with a schema and passes them to `submit`.
`useDraft` keeps the unsaved edits on all the person's devices.

```tsx
import { schema } from "@destack/schema";
import { Show, useDraft, useForm } from "@destack/view";

/** A note's title. */
const Title = schema.object({ title: schema.string().min(1).max(20) });

/** Rename a note, and keep its unsaved edits on all the person's devices. */
export function RenameNote(properties: {
    readonly id: string;
    readonly title: string;
    readonly rename: (title: string) => Promise<void>;
}) {
    // edit the title, kept as a draft until it is saved
    const { kept, keep } = useDraft(() => `${properties.id}/title`);
    const form = useForm({
        values: () => ({ title: properties.title }),
        schema: Title,
        submit: ({ title }) => properties.rename(title),
        draft: { schema: schema.object({ title: schema.string().exactOptional() }), kept, keep },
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

            {/* what someone else named it meanwhile */}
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

`useAction` lists the choices of an action, and marks the chosen ones.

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

/** Load the analytics script after the page hydrates. */
export function Analytics() {
    return <Script src="https://example.com/analytics.js" onReady={() => console.log("ready")} />;
}
```

### Open a note by its address

A screen can show an object such as a note, and the note's address then ends in its key, like `/notes/groceries`.

```tsx
import { argument, plural, t } from "@destack/locale";
import { defineObject, field } from "@destack/object";
import type { ObjectReference } from "@destack/sync";
import { type JSX, Outlet } from "@destack/view";
import { defineScreen, defineView } from "@destack/view/declare";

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
    screens: [
        defineScreen("/:note", {
            parameters: { note },
            component: async () => ({ default: Note }),
        }),
    ],
    component: async () => ({ default: (): JSX.Element => <Outlet view={notes} /> }),
});
```

### Change a person's setting

`useSetting` reads a setting of the person, and sets it where its value applies, or in a place the caller gives.
Its target moves the value between everywhere and the space, where the setting permits.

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

// change Titan's page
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
    description: t`Hold a note under a finger for half a second and let go on it.`,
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
Screens run the queries, and the components below them take rows (of some form) - until two object types draw a component the same way and it moves into the kit (i.e. the usual).

```text
src/
├── object/
│   ├── project.ts
│   └── task.ts
└── view/
    ├── main/
    │   ├── view.ts                      the view's declaration, with every type's screens
    │   └── root.tsx                     the frame, and the queries every screen shares
    ├── project/
    │   └── ...
    └── task/
        ├── screen.ts                    the screens of tasks: tasks and task
        ├── tasks.tsx                    the screen of many tasks: reads the address, runs the queries
        ├── task.tsx                     the screen of one task
        ├── row.tsx                      a task as a row of a list: takes the row, runs no queries
        ├── page.tsx                     a task as a page
        └── tasks.browser.scenario.tsx   the journeys through the screens of tasks
```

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

| Next.js                 | `@destack/view`              | Difference                                     |
| ----------------------- | ---------------------------- | ---------------------------------------------- |
| pages and layouts       | `defineView`                 | A view declares the object types it opens.     |
| `fetch` and server data | `useClient`, `useQuery`      | Queries stay current as the objects change.    |
| server actions          | `client.<type>.<method>`     | Writes show at once, and settle at their home. |
| static export           | `render: { mode: "static" }` | Hydrates only islands.                         |

### View transitions

Motion follows the View Transitions API, sharing elements by key as React's `ViewTransition` and Framer Motion's `layoutId` do.

| Prior art                                                 | `@destack/view/motion` | Difference                                                        |
| --------------------------------------------------------- | ---------------------- | ----------------------------------------------------------------- |
| `document.startViewTransition`                            | `startViewTransition`  | Runs in one element where the browser can, at the theme's timing. |
| React's `ViewTransition` name, Framer Motion's `layoutId` | `TransitionKey`        | The last element with a key in document order shows it.           |
| Framer Motion's `LayoutGroup`                             | `TransitionContext`    | Runs its parts' changes as one transition.                        |
