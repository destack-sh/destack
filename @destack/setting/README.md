# @destack/setting

Declare, place and resolve scoped settings.

## Overview

`@destack/setting` is Destack's settings model, like VS Code's configuration with Chrome's recommended and required policies.
You declare settings, place values in scopes, and resolve the effective value with its sources.

1. **Declarations**: declare a typed `Setting` with a default and a scope with `defineSetting`.
2. **Groups**: list settings under a heading with `defineSettingGroup`.
3. **Scopes**: place values in a user's, a space's or a device's `SettingScope`, narrowed by overrides.
4. **Values**: set, recommend or require a `setting` value, from code or the terminal.
5. **Resolutions**: resolve the effective value with its sources as a `SettingResolution`.

For example, this is how you declare a setting, then read the value an installation runs with.

```ts
import { t } from "@destack/locale";
import { defineMount, definePackage } from "@destack/object";
import { implementPackage } from "@destack/object/server";
import { schema } from "@destack/schema";
import { defineSetting, defineSettingGroup } from "@destack/setting/declare";

// declare the page size of note lists, per space and installation
export const list = defineSettingGroup({
    name: "list",
    title: t`List`,
    icon: "layout-list",
    color: "purple",
});
export const pageSize = defineSetting({
    name: "pageSize",
    group: list,
    title: t`Page size`,
    description: t`How many notes a page lists.`,
    schema: schema.number().int().min(10).max(100),
    default: 25,
    scope: "space",
    overrides: ["installation"],
});
const notes = defineMount({ name: "notes", path: "/notes" });
const notesPackage = definePackage({
    title: t`Notes`,
    description: t`Keep notes.`,
    icon: "sticky-note",
    color: "yellow",
    mounts: [notes],
});

export default implementPackage(notesPackage, (context) => {
    // read the resolved value
    const size = pageSize.read(context.settings);

    return { mounts: { notes: async () => Response.json({ size }) } };
});
```

## Reference

### Declarations

`defineSetting(options)` declares a setting, and refuses a default its schema rejects.

```ts
import { t } from "@destack/locale";
import { schema } from "@destack/schema";
import { defineSetting, defineSettingGroup } from "@destack/setting/declare";

// require each space to pick its sync region, applied on restart
export const storage = defineSettingGroup({
    name: "storage",
    title: t`Storage`,
    icon: "database",
    color: "gray",
});
export const region = defineSetting({
    name: "region",
    group: storage,
    title: t`Region`,
    description: t`Which region keeps the space's data.`,
    schema: schema.enum(["eu", "us"]),
    required: true,
    scope: "space",
    apply: "restart",
});
```

A setting has a `default`, or is `required` and needs a value placed in each scope.

| Option                 | What it declares                                                              |
| ---------------------- | ----------------------------------------------------------------------------- |
| `name`                 | the name within the package                                                   |
| `title`, `description` | the label, and one sentence on what it changes                                |
| `group`                | the group it shows under                                                      |
| `schema`               | the value's schema                                                            |
| `default`, `required`  | the value where no scope placed one, or `true` to require a placed value      |
| `scope`, `overrides`   | where values live, and the overrides they may narrow by                       |
| `apply`                | `"immediate"`, the default, or `"restart"` for a consumer to apply a change   |
| `merge`                | `"value"`, the default, or `"key"` to resolve each key of a record on its own |
| `deprecated`           | the migration guidance of a deprecated setting                                |
| `convert`              | the conversions of earlier values, by the edition each leads to               |

A `Setting` reads its value and its resolutions.

```ts excerpt src/setting/setting.ts
/** A typed setting declaration, typed by whether it has a default. */
export class Setting<
    Value extends schema.Schema = schema.Schema,
    Default extends SettingDefault<Value> = SettingDefault<Value>,
> {
    /** The identity its values refer to. */
    get reference(): DeclarationReference;
    /** The action changing its value, which the owner of the value handles. */
    readonly action: Action<{ value: Value }>;
    /** Read the setting's value among an installation's resolved settings. */
    read(settings: JsonObject): schema.Infer<Value>;
    /** Resolve the effective value for a selection, skipping invalid stored values as sources. */
    resolve(
        selection: SettingSelection,
        values: readonly SettingValue[],
        chain: readonly string[],
        device: readonly DeviceValue[] = [],
    ): SettingResolution<schema.Infer<Value>>;
    /** Report whether a setting without a default has no value placed for a selection. */
    isUnset(
        selection: SettingSelection,
        values: readonly SettingValue[],
        chain: readonly string[],
    ): boolean;
}
```

### Groups

`defineSettingGroup` declares a heading with an icon, and each setting points at its group.
A setting and its group come from the same package, and builds list each group as a `setting-group` declaration.

```ts
import { t } from "@destack/locale";
import { defineSettingGroup } from "@destack/setting/declare";

// list the editor's settings under one heading
export const editor = defineSettingGroup({
    name: "editor",
    title: t`Editor`,
    icon: "text-cursor",
    color: "blue",
});
```

A group can also show the objects of a type or fields of one object, which `of` picks: the person, the space or its account.

```ts
import { account, agent, user } from "@destack/account/object";
import { t } from "@destack/locale";
import { defineSettingGroup } from "@destack/setting/declare";

// list the account's agents
export const agents = defineSettingGroup({
    name: "agents",
    title: t.context("title")`Agents`,
    icon: "bot",
    color: "purple",
    of: account,
    objects: agent,
});

// show the person's language and time zone
export const profile = defineSettingGroup({
    name: "profile",
    title: t.context("title")`Profile`,
    icon: "circle-user",
    color: "blue",
    of: user,
    fields: ["locale", "timeZone"],
});
```

### Scopes

Overrides narrow a value to part of the setting's scope, and a device stores its own values as `deviceSetting`s.

```ts
import type { SettingScope } from "@destack/setting";

// keep values per space, narrowed per installation
export const scope: SettingScope = { scope: "space", overrides: ["installation"] };
```

Each scope permits its own overrides.

| Scope      | Overrides it permits                     |
| ---------- | ---------------------------------------- |
| `"user"`   | `"package"`, `"space"`, `"installation"` |
| `"space"`  | `"installation"`                         |
| `"device"` | none: each device stores its own value   |

### Values

A value's `SettingMode` is `"set"`, `"recommend"` or `"require"`, and a requirement in an account applies to all its spaces.

```ts
import type { ObjectClient, ObjectsOf } from "@destack/object/client";
import type settingPackage from "@destack/setting/package";
import type { Setting } from "@destack/setting";

/** Require every space in an account to list fifty notes a page. */
export async function requirePageSize(
    client: ObjectClient<ObjectsOf<typeof settingPackage>>,
    pageSize: Setting,
    accountId: string,
) {
    // place a requirement in the account, in the setting's edition
    const { packageId, name } = pageSize.reference;
    await client.setting.create({
        scope: accountId,
        packageId,
        name,
        mode: "require",
        value: 50,
        edition: pageSize.edition,
    });
}
```

`destack setting` gets, sets or resets a value at the scope `--scope` selects: `account`, `space` or `device`.

```sh
destack setting pageSize set 50 --scope space
```

### Resolutions

`setting.resolve` returns the effective value with its sources.

```ts
import type { ObjectClient, ObjectsOf } from "@destack/object/client";
import type { Identifier } from "@destack/schema";
import type settingPackage from "@destack/setting/package";
import type { Setting } from "@destack/setting";

/** Read a space's page size, and whether a requirement fixes it. */
export async function readPageSize(
    client: ObjectClient<ObjectsOf<typeof settingPackage>>,
    pageSize: Setting,
    space: Identifier<"space">,
) {
    // resolve the value for the space, without device values
    const { packageId, name } = pageSize.reference;
    const resolution = await client.setting.resolve({
        scope: space,
        packageId,
        name,
        selection: { scope: space },
        device: [],
    });

    return { value: resolution.value, isRequired: resolution.enforcement === "required" };
}
```

A resolution ranks the default and every applying value, lowest precedence first, and agreeing requirements win.

| Precedence | Value                                                                                                                     |
| ---------- | ------------------------------------------------------------------------------------------------------------------------- |
| lowest     | the declaration's `default`                                                                                               |
|            | recommendations of enclosing scopes, a nearer scope above a farther one, and one for the installation above a broader one |
|            | values set in the selection's scope, an installation's above its space's above its package's above an unnarrowed one      |
| highest    | a device setting's value on the device                                                                                    |

Conflicting requirements refuse the resolution, and a `SettingResolution` lists the winning sources and the overridden ones.

```ts excerpt src/setting/resolution.ts
/** An effective value with the sources deciding it. */
export const SettingResolution = Object.assign(
    schema.object({
        /** The setting. */
        setting: DeclarationReference,
        /** The selection the value is resolved for. */
        selection: SettingSelection,
        /** The effective value. */
        value: schema.json(),
        /** The agreeing requirements or winning sources, then the skipped invalid values. */
        sources: schema.array(SettingSource).min(1),
        /** The other applicable sources in ascending precedence. */
        overridden: schema.array(SettingSource),
        /** Whether a requirement fixes the value, or some key of a merged value. */
        enforcement: schema.enum(["ordinary", "required"]),
        /** How each record key resolved, absent for a setting merging whole values. */
        keys: schema
            .record(
                schema.string(),
                schema.object({
                    /** The source deciding the key. */
                    source: SettingSource,
                    /** The other sources setting the key, in ascending precedence. */
                    overridden: schema.array(SettingSource),
                    /** Whether a requirement fixes the key. */
                    enforcement: schema.enum(["ordinary", "required"]),
                }),
            )
            .exactOptional(),
    }),
);
```

## Conventions

### Files

A package declares its groups in `setting/group.ts` and its settings in one file per topic.
Setting names are camel case, and related settings share a dotted prefix.

```text
src/setting/
├── index.ts        re-exports only
├── group.ts        editor, sync
├── editor.ts       mode, keybindings, …
└── sync.ts         sync.interval, sync.region, …
```

### Layout

Settings views show each group as a heading on the package's page, with its settings below in declaration order.

| Declaration                   | In settings views                  |
| ----------------------------- | ---------------------------------- |
| group `editor`                | a heading on the package's page    |
| setting `mode` under `editor` | a field below the `editor` heading |
| setting with `isHidden: true` | hidden, and kept as view state     |

### Copy

Settings follow the copy conventions of [`@destack/locale`](../locale#copy).
`defineSetting` refuses a description longer than 60 characters.

| Text          | Shape                                       | Example                               |
| ------------- | ------------------------------------------- | ------------------------------------- |
| group title   | one or two nouns                            | "Appearance"                          |
| setting title | a noun phrase                               | "Accent color"                        |
| description   | one sentence, only where the title needs it | "Make text and lines stand out more." |
| choice title  | one word, parallel with its siblings        | "System", "Light", "Dark"             |

## Comparison

### VS Code settings

Declared settings with a schema, a default and a scope follow VS Code's configuration contributions.
Managers recommend or require values from enclosing scopes, like Chrome's policies.

| VS Code                                 | `@destack/setting`         | Difference                           |
| --------------------------------------- | -------------------------- | ------------------------------------ |
| `contributes.configuration`             | `defineSetting`            | declared in code, with `convert`     |
| configuration `title` and categories    | `defineSettingGroup`       | groups nest by their names           |
| `scope: "application"`, `"resource"`, … | `scope`, `overrides`       | a user, a space or a device          |
| user and workspace `settings.json`      | `setting` objects          | rows that enclosing scopes reach     |
| policies                                | `"recommend"`, `"require"` | placed by an account or organization |
| `inspect(key)`                          | `resolve`                  | winning and overridden sources       |
| `restartRequired`                       | `apply: "restart"`         |                                      |
