# @destack/view

Build a package's views with Solid, reading and changing its space's objects live.

## Overview

`@destack/view` builds views on Solid 2, like Next.js with live objects.
A view shows objects to people, and changes as the objects change.

1. **Views**: declare a view with `defineView`, and the object types it opens.
2. **Live data**: read objects with `useQuery`, and see every change at once.
3. **Forms**: let people edit values with `useForm`, and submit them when they are valid.
4. **Actions**: run actions with `handle`, on the objects a part of a page shows.
5. **Pages**: route between pages with `@destack/view/router`, and set their document, settings and motion.
6. **Frame**: show statuses in the status bar of Home with `defineStatus` and `useStatus`.
7. **Scenarios**: click, type and check a view in its scenarios with `viewInteraction`.

For example, this is how you declare a notes view that lists notes live.

```tsx
import { argument, plural, t } from "@destack/locale";
import { defineObject, field, shareable } from "@destack/object";
import { useClient, useQuery } from "@destack/view";
import { defineView } from "@destack/view/declare";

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

// declare the view, opening and presenting notes
export const notes = defineView({
    name: "notes",
    title: t`Notes`,
    categories: ["main"],
    objects: [note],
    presents: [{ object: note, priority: "default" }],
    component: async () => ({ default: Notes }),
});
```

## Reference

### Views

`defineView(definition)` declares a view of a package.

```ts
import type { Message } from "@destack/locale";
import type { ActionKeybindingDefinition, ObjectType, Package } from "@destack/object";
import type {
    ViewAudience,
    ViewCategory,
    ViewLink,
    ViewPresentationPriority,
} from "@destack/package";
import type { Component } from "@destack/view";
import type { ErrorFallbackProperties, ViewRender } from "@destack/view/declare";

interface ViewDefinition {
    /** The name, unique among the views of the package. */
    name: string;
    /** The title, such as in a window title or a launcher. */
    title: Message;
    /** The object types the view reads and changes. */
    objects?: ObjectType[];
    /** The object types the view presents, and how strongly. */
    presents?: { object: ObjectType; priority: ViewPresentationPriority }[];
    /** The roles of the view, such as `"main"`. */
    categories?: ViewCategory[];
    /** The places of the view, such as its saved filters. */
    links?: ViewLink[];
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

`useClient` opens object types in a component, and `useQuery` reads them live.
The nearest `Loading` shows while a read loads, and the nearest `Errored` shows when it fails.

```tsx
import { argument, plural, t } from "@destack/locale";
import { defineObject, field, shareable } from "@destack/object";
import { Loading, useClient, useQuery } from "@destack/view";

/** A note. */
const note = defineObject({
    name: "note",
    plural: "notes",
    title: t`${plural(argument("count"), { one: "Note", other: "Notes" })}`,
    container: "scope",
    fields: { title: field.string() },
    traits: [shareable({})],
});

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

| Hook         | What it gives                                        |
| ------------ | ---------------------------------------------------- |
| `useClient`  | the object types to read and write                   |
| `useQuery`   | the result of a query, after each change             |
| `useObject`  | one object by its reference, in any scope            |
| `useSync`    | the connection and the changes still waiting         |
| `useText`    | a collaborative text field as a `TextDocument`       |
| `useSetting` | a setting of the person or the space, and its setter |

### Forms

`useForm` holds the values of a form, checks them with a schema, and submits them.

```tsx
import { schema } from "@destack/schema";
import { useForm } from "@destack/view";

/** Rename the task. */
declare function rename(title: string): Promise<void>;

const form = useForm({
    values: () => ({ title: "Plan the launch" }),
    schema: schema.object({ title: schema.string().min(1) }),
    submit: ({ title }) => rename(title),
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

### Actions

`handle(action, handler)` handles an action inside one element, and `handleOnPage` on the whole page.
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
    subject?: (element: Element | null) => string | undefined;
    /** Report whether the handler runs now. */
    isEnabled?: (element: Element | null) => boolean;
    /** Report whether its toggle is on. */
    isOn?: (element: Element | null) => boolean;
}
```

`provide(() => place)` gives a `Place` to the actions inside one element, and `provideOnPage` gives one to the whole page.
An action reads its inputs from the nearest place.

```tsx
import { type ObjectType, Place } from "@destack/object";
import { provide } from "@destack/view";

declare const task: ObjectType;
declare const scope: string;
declare const id: string;
declare const title: string;

<li ref={provide(() => Place.current(task.reference(scope, id)))}>{title}</li>;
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
import type { ActionPrompt, ActionReport, ActionSubject } from "@destack/view";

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
    /** Find the nearest row, card or page. */
    subjectAt(element: Element | null): ActionSubject | undefined;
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

Each part of a page has its own module.

| Module                       | What it gives                                                |
| ---------------------------- | ------------------------------------------------------------ |
| `@destack/view/router`       | Solid Router, with typed search parameters as in nuqs        |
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

A package declares each kind of status it shows with `defineStatus`.
`useStatus` shows the status while its component is mounted, and updates it as it changes.

```tsx
import { t } from "@destack/locale";
import { defineStatus, useStatus } from "@destack/view";

declare const count: () => number;

export const selection = defineStatus({ name: "selection", title: t`Selection`, priority: 20 });

useStatus(selection, () => ({ text: `${count()} selected` }));
```

The bar shows the statuses of the highest `priority` that fit, and a right click on it hides or shows each one.
A status shows these fields.

| Field           | What it is                                                       |
| --------------- | ---------------------------------------------------------------- |
| `text`          | the text, at most `STATUS_TEXT` characters                       |
| `icon`          | an icon of the icon set                                          |
| `tone`          | `default`, `warning` or `danger`                                 |
| `progress`      | a share from 0 to 1, or `indeterminate`                          |
| `action`        | the action a click runs, else the arrow at the top of its panel  |
| `rows`          | the rows a click opens in a panel, such as each running workflow |
| `rows[].detail` | a row's muted line under its text                                |
| `rows[].meta`   | a row's short value at its end, such as `1m 12s`, else its share |

Home and a framed view talk over a `MessageChannel` of their own, which the view opens with `frame.connect` at the origin of its `host` parameter, and Home takes a port only from the window of its frame.
`FRAME_METHODS` lists each method by noun and verb, with its side, its parameters and its answer.

| Method        | From | Parameters                | Answer |
| ------------- | ---- | ------------------------- | ------ |
| `status.show` | app  | a `StatusItem`            | none   |
| `status.hide` | app  | `{ status }`              | none   |
| `sync.set`    | app  | `{ connection, waiting }` | none   |
| `action.run`  | Home | `{ action }`              | `null` |

### Scenarios

`viewInteraction` adds the steps of a page to the general steps of a scenario, such as `wait`.
A step finds its element by role and name, and its checks read the page after it.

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

Each step does what a person does.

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

The file name sets where a scenario plays.

| File                     | Where it plays |
| ------------------------ | -------------- |
| `*.scenario.tsx`         | a test DOM     |
| `*.browser.scenario.tsx` | Chromium       |

## Examples

### Prerender a static site

A static view prerenders its pages, and only its islands hydrate.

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
`useBlocker` stops navigation while the form has unsaved edits.

```tsx
import { schema } from "@destack/schema";
import { Show, useForm } from "@destack/view";
import { useBlocker } from "@destack/view/router";

/** A note's title. */
const Title = schema.object({ title: schema.string().min(1).max(20) });

/** Rename a note, asking before leaving with unsaved edits. */
export function RenameNote(properties: {
    readonly title: string;
    readonly rename: (title: string) => Promise<void>;
}) {
    // edit the title, submitted on save
    const form = useForm({
        values: () => ({ title: properties.title }),
        schema: Title,
        submit: ({ title }) => properties.rename(title),
    });
    const title = form.field("title");

    // hold navigation while edits are unsaved
    const blocker = useBlocker(() => form.isEdited());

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
            <Show when={blocker.state() === "blocked"}>
                <button type="button" onClick={blocker.proceed}>
                    Leave without saving
                </button>
            </Show>
        </form>
    );
}
```

### Keep a form's edits as a draft

`useDraft` keeps the unsaved edits of a form under a key, on all devices of the person.

```tsx
import { schema } from "@destack/schema";
import { useDraft, useForm } from "@destack/view";

/** A note's title. */
const Title = schema.object({ title: schema.string().min(1).max(20) });

/** Edit a note's title, its unsaved edits kept on all the person's devices. */
export function useTitle(id: string, title: string, rename: (title: string) => Promise<void>) {
    const { kept, keep } = useDraft(() => `${id}/title`);

    return useForm({
        values: () => ({ title }),
        schema: Title,
        submit: (values) => rename(values.title),
        draft: { schema: schema.object({ title: schema.string().exactOptional() }), kept, keep },
    });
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

### Keep state in the address

`useQueryState` keeps a value in the search parameters.

```tsx
import { parseAsInteger, useQueryState } from "@destack/view/router";

/** Show the page number kept in the address. */
export function Pages() {
    const [page, setPage] = useQueryState("page", parseAsInteger.withDefault(1));

    return <p>page {page()}</p>;
}
```

### Change a person's setting

`useSetting` reads a setting of the person, and sets it everywhere or on this device only.

```tsx
import { appearance } from "@destack/view/setting";
import { useSetting } from "@destack/view";

/** Switch the person to dark, everywhere or on this device alone. */
export function Appearance() {
    const [value, set] = useSetting(appearance);

    return (
        <section>
            <p>{value() ?? "system"}</p>
            <button type="button" onClick={() => set("dark")}>
                Dark everywhere
            </button>
            <button type="button" onClick={() => set("dark", "device")}>
                Dark here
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

A development build serves its preview page at `OriginPath.preview`, and the `name` parameter picks the scenario.

```ts
import { OriginPath } from "@destack/package";

export function previewOf(origin: string): string {
    const query = new URLSearchParams({ name: "note.hold" });

    return `${origin}${OriginPath.preview}?${query}`; // Storybook's iframe.html?id=
}
```

## Conventions

### Views

Lay out `view/` by object type, then by view, and put views that show no object under the noun they act on.
Every view folder holds the parts for that view only and a browser scenario of it, and a type folder holds the parts for one object of the type.

| File                                       | What it holds                  |
| ------------------------------------------ | ------------------------------ |
| `view/task/item.tsx`                       | a part that shows one task     |
| `view/task/list/view.ts`                   | the declaration of the view    |
| `view/task/list/root.tsx`                  | the root component of the view |
| `view/task/list/toolbar.tsx`               | a part of this view only       |
| `view/task/list/view.browser.scenario.tsx` | the scenarios of the view      |
| `view/account/sign-in/view.ts`             | a view that shows no object    |
| `view/component/<part>.tsx`                | a part for several types       |

Write each kind of view file in the same order.

| File       | Order                                                                         |
| ---------- | ----------------------------------------------------------------------------- |
| `view.ts`  | the declaration of the view only                                              |
| `root.tsx` | the root component: it reads the address, runs the queries and composes parts |
| a part     | constants, styles, properties, the part, then its functions                   |

Import a part of a kit by name, or the whole module as a namespace when a part has the same name.

| Import                                          | When                                |
| ----------------------------------------------- | ----------------------------------- |
| `import { BoardItem } from "@destack/ui/board"` | by default                          |
| `import * as board from "@destack/ui/board"`    | a part has the same name as `board` |

## Comparison

### Next.js

Views, documents, fonts, images and metadata follow Next.js, on Solid 2.

| Next.js                 | `@destack/view`              | Difference                                     |
| ----------------------- | ---------------------------- | ---------------------------------------------- |
| pages and layouts       | `defineView`                 | A view declares the object types it opens.     |
| `fetch` and server data | `useClient`, `useQuery`      | Queries stay current as the objects change.    |
| server actions          | `client.<type>.<method>`     | Writes show at once, and settle at their home. |
| static export           | `render: { mode: "static" }` | Hydrates only islands.                         |
