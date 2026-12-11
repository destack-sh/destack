# @destack/locale

Localise messages and format numbers, money and dates for a person's language and region.

## Overview

`@destack/locale` is Lingui's `t` macro over Unicode MessageFormat 2: messages as JSON, catalogs, and per-reader rendering and formatting.

1. **Messages**: write messages in the source language with `t`, `argument`, `plural` and `select`, kept as `Message` JSON.
2. **Catalogs**: translate a package's messages in `CatalogSource` files, which builds compile to `Catalog`s.
3. **Rendering**: pick a reader's locale with `Locale`, then render and format for it with `Localization`.
4. **Keys**: write key combinations as `Shortcut`s, then label and match them on a person's `Keyboard`.

For example, this is how you write a message with a count, then render it and a price for a reader who prefers Austrian German.

```ts
import { argument, Locale, Localization, plural, t } from "@destack/locale";

// write a message with a count
const archived = t`Archived ${plural(argument("count"), { one: "# page", other: "# pages" })}`;

// pick the reader's locale among the translated ones
const tag = Locale.negotiate(Locale.accepted("de-AT,de;q=0.9"), ["en", "de"]) ?? "en";

// render the message, and format a price
const localization = Localization.of(tag, [], { timeZone: "Europe/Vienna" });
export const text = localization.render(archived, { count: 3 });
export const price = localization.money(1200, "EUR");
```

## Reference

### Messages

#### t

`t` writes a `Message` from a template, and `t.context` marks what a short message is.

```ts
import { argument, t } from "@destack/locale";

// a greeting, and an action's label
export const greeting = t`Hello, ${argument("name")}`;
export const archive = t.context("action")`Archive`;
```

Each value in the template becomes a variable of the message.

| Part                               | Becomes                                                                           |
| ---------------------------------- | --------------------------------------------------------------------------------- |
| a JSON value                       | a positional variable, `p0`, `p1`, …, its value kept in the message               |
| `argument(name)`                   | a variable of a camel case name, which the reader supplies when rendering         |
| `plural(value, { one, other, … })` | a text by the value's CLDR plural category, `#` standing for the value            |
| `select(value, { …, other })`      | a text by the value, `other` covering every unlisted one                          |
| `` verbatim`…` ``                  | a plain string instead of a message, which no catalog translates, such as a brand |

#### Message

A `Message` is JSON, rendered later by each reader.

| Field     | What it is                                                          |
| --------- | ------------------------------------------------------------------- |
| `package` | the package that wrote it, whose catalogs translate it              |
| `id`      | a hash of its source and context, which catalogs translate it under |
| `source`  | the source text in MessageFormat 2                                  |
| `values`  | the values of its positional variables                              |

### Catalogs

#### CatalogSource

A `CatalogSource` is one language's translations in `locale/<tag>.json`, after XLIFF 2 and Apple's String Catalogs.
`destack fix` adds new messages untranslated, and marks a removed message's translation stale with no locations until a person moves or removes it.

```json
{
    "package": "package-01a0c80b-614f-73f1-896b-bb411e8814d4",
    "locale": "de",
    "messages": {
        "13fkn5acl6tv1": {
            "source": "Text size",
            "context": "title",
            "locations": ["src/setting/display.ts"],
            "translation": "Textgröße"
        }
    }
}
```

A region such as `de-CH` holds only what differs from its language.

| Field         | What it is                                                     |
| ------------- | -------------------------------------------------------------- |
| `package`     | the package whose messages it translates                       |
| `locale`      | the locale it translates into, such as `de`                    |
| `messages`    | each message's `Translation`, by `id`                          |
| `source`      | the message's MessageFormat 2 source                           |
| `context`     | `action`, `label`, `option` or `title`, absent for none        |
| `note`        | the note for translators, absent for none                      |
| `locations`   | the files using it, relative to the package, none once removed |
| `translation` | the translated MessageFormat 2 source, absent until translated |

#### Catalog

`CatalogSource.compile` writes the `Catalog` a build ships, and `Catalog.read` reads every one a build has.

| Field      | What it is                                                     |
| ---------- | -------------------------------------------------------------- |
| `package`  | the package whose messages it translates                       |
| `locale`   | the locale it translates into, such as `de`                    |
| `messages` | the translated MessageFormat 2 source of each message, by `id` |

### Rendering

#### Localization

`Localization.of` binds a locale and a time zone to catalogs, falling back to the source language.

```ts
import { Localization } from "@destack/locale";

// format a date and a list for a reader in Paris
const french = Localization.of("fr", [], { timeZone: "Europe/Paris" });
export const due = french.date(Date.UTC(2026, 11, 3), { dateStyle: "long" });
export const people = french.list(["Ada", "Grace", "Linus"]);
```

`Localization.money` formats minor units, such as `1200` cents as `€12.00`.

| Verb                                          | What it does                                                                                       |
| --------------------------------------------- | -------------------------------------------------------------------------------------------------- |
| `Localization.render(message, arguments)`     | renders a message with the arguments its reader supplies                                           |
| `Localization.number(value, options)`         | formats a number with `Intl.NumberFormat`                                                          |
| `Localization.parseNumber(text, format)`      | reads a number as people write it, such as `1.234,50 €` in German, undefined for text that is none |
| `Localization.money(amount, currency)`        | formats minor units, such as `1200` `"EUR"` as `€12.00`, and `"x-credits"` as `1200 credits`       |
| `Localization.date(time, options)`            | formats an instant in epoch milliseconds with `Intl.DateTimeFormat`                                |
| `Localization.dateRange(start, end, options)` | formats the span between two instants, sharing their common parts                                  |
| `Localization.list(items, options)`           | joins items, such as `Ada, Grace, and Linus`                                                       |
| `Localization.relative(time, now, format?)`   | formats an instant in its largest whole unit, such as `3 days ago`                                 |
| `Localization.tag`, `Localization.direction`  | the locale, and the direction its text runs in                                                     |

#### Locale

`Locale` reads and negotiates BCP 47 language tags.

```ts
import { Locale } from "@destack/locale";

// read a tag, and the direction of its text
export const tag = Locale.parse("en-gb"); // "en-GB"
export const direction = Locale.direction("ar"); // "rtl"
```

`LocaleTag`, `Country` and `Direction` are their schemas.

| Verb                                     | What it does                                                                      |
| ---------------------------------------- | --------------------------------------------------------------------------------- |
| `Locale.parse(tag)`                      | reads a tag in its canonical casing, such as `en-GB`, refusing one that is no tag |
| `Locale.accepted(header)`                | reads the tags of an `Accept-Language` header, most preferred first               |
| `Locale.negotiate(preferred, available)` | picks the available tag nearest to a person's preferred ones by RFC 4647 lookup   |
| `Locale.fallback(tag, source)`           | lists the tags a message is read in, through CLDR's parents to the source         |
| `Locale.direction(tag)`                  | reads `"ltr"` or `"rtl"` from the tag's likely script                             |

### Keys

#### Keyboard

`Keyboard` labels and matches `Shortcut`s for a person's platform, where `mod` is Command on Apple's and Control elsewhere.

```ts
import { Keyboard } from "@destack/locale";

// label a shortcut, and match a press, on a Mac
const mac = Keyboard.of("Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7)");
export const label = mac.format("mod+shift+s"); // "⌘⇧S"
export const isSave = mac.matches("mod+s", {
    key: "s",
    code: "KeyS",
    altKey: false,
    ctrlKey: false,
    metaKey: true,
    shiftKey: false,
});
```

A `Shortcut` is one or more `Stroke`s, such as `mod+k mod+s`, and a `KeyPress` is a key press as a keyboard event reports it.

| Verb                              | What it does                                                             |
| --------------------------------- | ------------------------------------------------------------------------ |
| `Keyboard.of(userAgent)`          | reads the keyboard of a user agent's platform                            |
| `Keyboard.labels(stroke)`         | lists the labels of a stroke's modifiers and key                         |
| `Keyboard.format(shortcut)`       | writes a shortcut for people                                             |
| `Keyboard.aria(shortcut)`         | writes a shortcut for `aria-keyshortcuts`, undefined for several strokes |
| `Keyboard.press(stroke)`          | reads the key press a person makes for a stroke                          |
| `Keyboard.matches(stroke, press)` | reports whether a key press presses a stroke                             |
| `Shortcut.strokes(shortcut)`      | lists a shortcut's strokes                                               |
| `KeyPress.of(event)`              | takes the press of a keyboard event, as it crosses to another page       |
| `KeyPress.isModifier(press)`      | reports whether a press only holds a modifier                            |

## Examples

### Render a notification in each reader's language

Each reader's `Localization` renders a stored message.

```ts
import { type Catalog, Locale, Localization, type Message } from "@destack/locale";

/** Render a stored message in the language a request asks for. */
export function renderFor(
    request: Request,
    message: Message,
    catalogs: readonly Catalog[],
): string {
    // pick the nearest language
    const header = request.headers.get("accept-language") ?? "";
    const available = ["en", ...catalogs.map((catalog) => catalog.locale)];
    const tag = Locale.negotiate(Locale.accepted(header), available) ?? "en";

    return Localization.of(tag, catalogs, { timeZone: "UTC" }).render(message);
}
```

### Choose words by case and count

`select` picks text by a value, and `plural` by a count's plural category.

```ts
import { argument, plural, select, t } from "@destack/locale";

// say who shared how many notes, as each language words it
export const shared = t`${select(argument("pronoun"), { woman: "She", man: "He", other: "They" })} shared ${plural(argument("count"), { one: "# note", other: "# notes" })}`;
```

### Tell two messages with one text apart

`t.context` gives a short message one of four contexts, after gettext's `msgctxt`, so one text can translate two ways.

| Context  | What the message is                     | Such as             |
| -------- | --------------------------------------- | ------------------- |
| `action` | a verb a person runs: a button, an item | Archive, Pin, Reset |
| `label`  | the name of a field or property         | Variant, Status     |
| `option` | a value among choices                   | Default, Low, Done  |
| `title`  | the heading or name of a place          | Properties, Steps   |

A note tells translators more, after FormatJS's `description`.

```ts
import { t } from "@destack/locale";

// run the archive action, and offer low among a task's priorities
export const archive = t.context("action")`Archive`;
export const low = t.context("option", { note: "A task's priority" })`Low`;
```

### Format values for a reader

A `Localization` formats numbers, money in minor units, dates, ranges, lists and relative times.

```ts
import { Localization } from "@destack/locale";

/** Describe an invoice for a German reader. */
export function describeInvoice(total: number, due: number, now: number): string {
    // format the amount and the due date, relative to now
    const german = Localization.of("de", [], { timeZone: "Europe/Berlin" });
    const amount = german.money(total, "EUR");

    return `${amount}, ${german.relative(due, now)}`;
}
```

### Translate a message

A person or an agent writes only the `translation`: `destack fix` adds the overview's `archived` message to `locale/de.json` without one, and `destack check` refuses it until it has one, in MessageFormat 2 with the same variables.

```json
{
    "package": "package-01a0e95b-c8db-7258-a257-e7661dbc93c3",
    "locale": "de",
    "messages": {
        "g5cu7a6oiuz6": {
            "source": [
                ".input {$count :number}",
                ".match $count",
                "one {{Archived {$count} page}}",
                "* {{Archived {$count} pages}}"
            ],
            "locations": ["src/view/overview.tsx"],
            "translation": [
                ".input {$count :number}",
                ".match $count",
                "one {{{$count} Seite archiviert}}",
                "* {{{$count} Seiten archiviert}}"
            ]
        }
    }
}
```

## Conventions

### Copy

Every text a person reads speaks in one voice: plain, direct and calm, written to the reader as "you".
These rules follow Apple's Human Interface Guidelines on writing, the GOV.UK style guide and the Microsoft Writing Style Guide.

| Rule                             | Write                                             | Avoid                                                                                         |
| -------------------------------- | ------------------------------------------------- | --------------------------------------------------------------------------------------------- |
| Speak to the reader              | "Your changes are saved."                         | "The person's changes were stored."                                                           |
| Use the active present tense     | "Failed and slow traces are always kept."         | "Failed and slow traces will be retained."                                                    |
| Use the reader's words           | "app", "space", "sign in"                         | "package", "scope", "authenticate"                                                            |
| Write sentence case              | "Accent color"                                    | "Accent Color"                                                                                |
| Say each thing once              | "Contrast", "Make text and lines stand out more." | "Contrast", "Follow the device's contrast or set how far text, lines and graphics stand out." |
| Leave the default to the control | "Font"                                            | "Font", "Use the theme's font, or another font."                                              |

The engine's nouns stay in code and docs, and the reader sees their own words.

| Engine noun           | Reader's word |
| --------------------- | ------------- |
| package, installation | app           |
| scope                 | space         |
| principal             | person        |
| authenticate          | sign in       |
| authorize, grant      | allow         |
| telemetry             | usage         |

#### Short messages

The context of a short message sets its shape, siblings share one shape, and none ends with a period.

| Context  | Shape                                                                                   | Write                                     | Avoid                                     |
| -------- | --------------------------------------------------------------------------------------- | ----------------------------------------- | ----------------------------------------- |
| `title`  | a noun phrase of one to three words                                                     | "Keyboard", "Scheduled summary"           | "Manage keyboard shortcuts"               |
| `label`  | the name of a field, or the action of an icon button                                    | "Time zone", "Search settings"            | "Enter your time zone:"                   |
| `option` | one word where possible, parallel with its siblings                                     | "System", "Standard", "More"              | "Use the system setting", "High contrast" |
| `action` | a verb, then its object where the verb alone is unclear, and `…` where it asks for more | "Archive", "Restore defaults", "Move to…" | "Click to archive", "OK", "Yes"           |

#### Sentences

A sentence holds one idea, leads with what the reader decides or learns, and ends with a period.
It never restates its title in vaguer words.

| Text         | Shape                                                                                       | Write                                                            | Avoid                                                                                                |
| ------------ | ------------------------------------------------------------------------------------------- | ---------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------- |
| description  | what you decide or learn first, in about 60 characters, where the title and control need it | "How many successful builds to keep for each app."               | "What the palette searches and remembers."                                                           |
| empty state  | what is missing, then how to add it                                                         | "No notes yet. Create one with ⌘N."                              | "Nothing."                                                                                           |
| no results   | what found nothing                                                                          | "No terms match these filters."                                  | "No term meets the view and the filter."                                                             |
| error        | what happened, then what to do                                                              | "Can't reach your account. Check your connection and try again." | "Cannot reach your account"                                                                          |
| confirmation | the question, with the thing and what follows, and its verb on the button                   | "Delete “Groceries”? You can't undo this."                       | "Are you sure?"                                                                                      |
| notification | what happened as the title, the detail as the body                                          | "Ada mentioned you in Groceries"                                 | "New mention notification"                                                                           |
| summary      | the count first                                                                             | "3 mentions"                                                     | "You have mentions (3)"                                                                              |
| app          | what you do with it, verb first                                                             | "Keep notes."                                                    | "A note-taking application."                                                                         |
| scenario     | what it shows, verb first, in one clause                                                    | "Choose a dark appearance from the account menu."                | "Open the account menu from the rail's foot, then choose a dark appearance and another theme in it." |

#### Personality

Personality fits where the reader is not in the middle of a task, and stays to a few plain words.
Exclamation marks, emoji and jokes stay out of the interface.

| Where                                 | Personality      | Write                                                                                   |
| ------------------------------------- | ---------------- | --------------------------------------------------------------------------------------- |
| settings, forms, actions, errors      | none             | "Failed and slow traces are always kept."                                               |
| empty states, first runs, about pages | a little         | "You're all caught up."                                                                 |
| docs and READMEs                      | the README voice | "Destack is an open-source software engine, much like what Unreal Engine is for games." |

#### Format

Text follows the reader's locale through `Localization`, and these marks in every source text.

| Mark     | Write                      | Avoid                    |
| -------- | -------------------------- | ------------------------ |
| quotes   | “Groceries”                | "Groceries"              |
| ellipsis | "Move to…"                 | "Move to..."             |
| numbers  | "3 apps", through `plural` | "three app(s)"           |
| dates    | `Localization.date`        | "12/11/2026" in the text |
| keys     | "⌘N", through `Shortcut`   | "Cmd+N" in the text      |
| emphasis | none in the interface      | "ALL CAPS"               |

#### Spelling

Source texts are in American English, `en-US`, as the source locale is `en`.

| Write      | Avoid       |
| ---------- | ----------- |
| "color"    | "colour"    |
| "favorite" | "favourite" |
| "canceled" | "cancelled" |

## Comparison

### Lingui

`t`, `plural` and `select` follow Lingui's macros, with messages in MessageFormat 2 instead of ICU MessageFormat.
Messages are JSON, rendered by each reader.

| Lingui                         | `@destack/locale`                | Difference                                                      |
| ------------------------------ | -------------------------------- | --------------------------------------------------------------- |
| `` t`…` ``                     | `` t`…` ``                       | Writes a `Message` as JSON instead of the rendered text.        |
| `plural`, `select`             | the same                         | The same.                                                       |
| `t({ message, context })`      | `` t.context(context)`…` ``      | A tag of its own for each of four contexts, with a note.        |
| ICU MessageFormat              | MessageFormat 2                  | Rendered by the `messageformat` library.                        |
| `locales/<locale>/messages.po` | `locale/<tag>.json`              | JSON, each entry with its source, context, note and locations.  |
| `i18n.number`, `i18n.date`     | `Localization.number`, `date`, … | Adds `money` in minor units and `relative` in the largest unit. |

### Writing guides

The copy follows the common ground of the public writing guides.

| Guide                         | Ours                                                | Difference                                   |
| ----------------------------- | --------------------------------------------------- | -------------------------------------------- |
| Apple HIG, Writing            | sentence case, the reader's words, verbs on buttons | The same.                                    |
| GOV.UK style guide            | plain words, one idea per sentence                  | The same.                                    |
| Microsoft Writing Style Guide | "you", the active voice, a little warmth            | Warmth only away from tasks.                 |
| Material Design, Writing      | a context on each short message                     | The context also tells translators the word. |
