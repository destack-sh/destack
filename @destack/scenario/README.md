# @destack/scenario

Declare scenarios: a declaration in a state, or the steps it takes and the checks after them.

## Overview

`@destack/scenario` declares how a package shows and checks its declarations, like Storybook stories with Gherkin's steps.
One scenario is an example in the editor, a page in preview, and a test.

1. **Scenarios**: declare a scenario with `defineScenario`, as a state or as steps with checks.
2. **Steps**: take steps in order, and repeat, measure or refuse them with `times`, `operation` and `refuses`.
3. **Interactions**: give a kind of world its own steps and checks with `defineInteraction`.
4. **References**: refer to earlier results, people and parameters in a step, such as `$task` or `{count}`.

For example, this is how you declare a badge with 120 unread notifications.

```ts
import { t } from "@destack/locale";
import { defineScenario } from "@destack/scenario";

/** A badge counting unread notifications. */
declare function Badge(properties: { readonly count?: number }): string;

export const badgeMany = defineScenario({
    of: Badge,
    name: "many",
    description: t`A badge counting many unread notifications.`,
    render: Badge,
    when: [{ set: { count: 120 } }],
});
```

## Reference

### Scenarios

`defineScenario(definition)` declares a scenario of a declaration, and the build lists it with the other declarations of the package.
Only `of`, `name` and `description` are required.

```ts
import type { Message } from "@destack/locale";
import type { Check, Interaction, PropertiesOf, Scenario } from "@destack/scenario";

interface ScenarioDefinition<Of, Step, Observation, Globals, Instance> {
    /** The declaration it shows, such as a component, a view or an object type. */
    of: Of;
    /** The name in camelCase, such as `empty` or `selectWithArrowKeys`. */
    name: string;
    /** One sentence on what it shows. */
    description: Message;
    /** The scenario it continues, with its interaction, render, layout and globals. */
    from?: Scenario;
    /** The interaction of its steps and observations. */
    interaction?: Interaction<Step, Observation, Globals>;
    /** Render the declaration with its properties, where no host renders it. */
    render?: (properties: PropertiesOf<Of>) => Instance;
    /** Where a host puts the declaration, centred by default. */
    layout?: "centered" | "padded" | "fullscreen";
    /** The globals it plays with, such as a theme or a locale. */
    globals?: Globals;
    /** The numbers its steps and checks refer to, by name. */
    parameters?: Record<string, number>;
    /** The steps, in order. */
    when?: Step[];
    /** The checks after the last step. */
    then?: Check<Observation>[];
}
```

### Steps

A step is an object with one verb, such as `{ set: { count: 120 } }` or `{ erase: {} }`.
Options on a step repeat it, measure it, or expect a refusal.

```ts
import type { Check } from "@destack/scenario";

interface Operation {
    /** The name it is measured under, such as `space.create`. */
    operation?: string;
    /** How often it repeats, once by default. */
    times?: number;
    /** How often it repeats before it is measured. */
    warmup?: number;
    /** The reason of the refusal it expects, such as `PERMISSION_DENIED`. */
    refuses?: string;
    /** The checks after it. */
    then?: Check[];
}
```

A check reads an observation and compares it with `is`, or counts the telemetry of the steps.

| Check                                       | What it checks                                  |
| ------------------------------------------- | ----------------------------------------------- |
| `{ count: "marks", is: 0 }`                 | an observation reads a value                    |
| `{ spans: { name }, count: 2 }`             | how many spans ended in all repetitions         |
| `{ metric: { name }, atMost: 1 }`           | how much a metric grows per repetition, at most |
| `{ logs: { severity: "ERROR" }, count: 0 }` | how many log records were emitted               |

### Interactions

`defineInteraction(definition)` declares what one kind of world understands, such as a page or a database.
A runner picks the driver of a scenario by the name of its interaction.

```ts
import { defineInteraction } from "@destack/scenario";
import { schema } from "@destack/schema";

export const tallyInteraction = defineInteraction({
    name: "tally",
    step: schema.union([
        schema.object({ mark: schema.object({}) }),
        schema.object({ erase: schema.object({}) }),
    ]),
    observation: schema.object({ count: schema.literal("marks") }),
    globals: schema.object({}),
});
```

### References

A string in a step or a check refers to an earlier result, a person or a parameter.

| Reference     | What it is                                 |
| ------------- | ------------------------------------------ |
| `$name`       | the id of the last result bound as `name`  |
| `$name.2`     | the id of the third result bound as `name` |
| `$name.field` | a field of that result                     |
| `@name`       | the principal of the person `name`         |
| `{parameter}` | a parameter, or a sum of products of them  |
| `{n}`         | the repetition of a step, from zero        |

## Examples

### Play steps from another scenario

A scenario with `from` takes its steps where the other one ends.
Here a tally starts at two marks, erases both, and is refused a third erase.

```ts
import { t } from "@destack/locale";
import { defineScenario, type Interaction, type Scenario } from "@destack/scenario";

/** A tally of marks. */
declare const Tally: (properties: { readonly marks?: number }) => { readonly marks: number };
/** The interaction of a tally. */
declare const tallyInteraction: Interaction<
    { readonly erase: Record<string, never> },
    { readonly count: "marks" }
>;
/** A tally with two marks. */
declare const tallyTwo: Scenario;

export const tallyEraseAll = defineScenario({
    of: Tally,
    interaction: tallyInteraction,
    name: "eraseAll",
    description: t`Erase every mark of a tally, refused once it is empty.`,
    from: tallyTwo,
    when: [
        { erase: {}, times: 2 },
        { erase: {}, refuses: "TALLY_EMPTY" },
    ],
    then: [{ count: "marks", is: 0 }],
});
```

## Conventions

### Names

The module transform puts the name of `of` before the name, so `eraseAll` of `Tally` becomes `tally.eraseAll`.
Name a state by what it shows, in this order in its module, and a run by what happens, verb first.

| Kind    | Names                                                             |
| ------- | ----------------------------------------------------------------- |
| default | `default`, once, first                                            |
| state   | a state of its own: `open`, `invalid`, `failed`                   |
| content | `empty`, `long`, `overflowing`, `many`, `partial`                 |
| part    | the part it shows: `indicator`, `badge`, `submenu`                |
| use     | the composition it shows: `files`, `noteToolbar`, `tasks`         |
| run     | verb, target, input: `select`, `selectTab`, `selectWithArrowKeys` |

### Descriptions

Describe a state by what it shows, and a run by what happens, verb first.
Descriptions follow the copy conventions of [`@destack/locale`](../locale#copy).

| Kind  | Description                                     |
| ----- | ----------------------------------------------- |
| state | "A note's tabs, its history tab unavailable."   |
| run   | "Select tabs as the arrow keys move the focus." |

## Comparison

### Storybook

A state is a Storybook story, and a run is a story with a play function, declared as data.

| Storybook        | `@destack/scenario` | Difference                 |
| ---------------- | ------------------- | -------------------------- |
| a story's `args` | a `set` step        |                            |
| `play`           | `when` and `then`   | data that any driver plays |
| `parameters`     | `layout`, `globals` | fixed fields               |

### Gherkin

A run reads as a Gherkin scenario, with steps and checks as data.

| Gherkin | `@destack/scenario` | Difference          |
| ------- | ------------------- | ------------------- |
| Given   | `from`              | an earlier scenario |
| When    | `when`              |                     |
| Then    | `then`              |                     |
