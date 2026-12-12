# @destack/setting

Declare, place and resolve scoped settings.

## Overview

`@destack/setting` is VS Code's configuration contributions with Chrome's recommended and required policies: declared settings, scoped values, and resolutions with their sources.

1. **Declarations**: declare a typed `Setting` with a default and a scope with `defineSetting`.
2. **Groups**: list settings under a heading and an icon with a `SettingGroup` from `defineSettingGroup`.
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

// declare how many notes a page lists, per space and installation, under the notes' list settings
export const list = defineSettingGroup({
    name: "list",
    title: t`List`,
    icon: "layout-list",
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

A setting has a `default` or is `required`, so each scope must place a value.

| Option                 | What it declares                                                                     |
| ---------------------- | ------------------------------------------------------------------------------------ |
| `name`                 | the name within the package                                                          |
| `title`, `description` | the label settings views show, and what changes for the reader where it needs saying |
| `group`                | the package's group settings views list it under                                     |
| `schema`               | the value's schema                                                                   |
| `default`, `required`  | the value where no scope placed one, or `true` to require a placed value             |
| `scope`, `overrides`   | where values live, and the overrides they may narrow by                              |
| `apply`                | `"immediate"`, the default, or `"restart"` for a consumer to apply a change          |
| `merge`                | `"value"`, the default, or `"key"` to resolve each key of a record on its own        |
| `deprecated`           | the migration guidance of a deprecated setting                                       |
| `convert`              | the conversions of earlier values, by the edition each leads to                      |

A `Setting` answers its value and its resolutions.

| Verb                                                | What it does                                                        |
| --------------------------------------------------- | ------------------------------------------------------------------- |
| `Setting.read(settings)`                            | reads the value among an installation's resolved settings           |
| `Setting.resolve(selection, values, chain, device)` | resolves the value for a selection from placed and device values    |
| `Setting.isUnset(selection, values, chain)`         | reports whether a required setting has no value for a selection     |
| `Setting.reference`                                 | the setting's `{ packageId, name }`, which its values refer to      |
| `Setting.action`                                    | the action changing its value, which the owner of the value handles |

### Groups

`defineSettingGroup(definition)` declares a heading and an icon, and each setting names its group.

```ts
import { t } from "@destack/locale";
import { defineSettingGroup } from "@destack/setting/declare";

// list the editor's settings under one heading
export const editor = defineSettingGroup({
    name: "editor",
    title: t`Editor`,
    icon: "text-cursor",
});
```

A setting's group belongs to its own package, and builds list each group as a `setting-group` declaration.

| Field   | What it declares                                |
| ------- | ----------------------------------------------- |
| `name`  | the name within the package                     |
| `title` | the heading                                     |
| `icon`  | the icon settings views show beside the heading |

### Scopes

Overrides narrow a value to part of the setting's scope, and a device stores its own values as `deviceSetting`s.

```ts
import type { SettingScope } from "@destack/setting";

// keep values per space, narrowed per installation
export const scope: SettingScope = { scope: "space", overrides: ["installation"] };
```

Each scope permits its own overrides.

| Scope      | Overrides it permits                                 |
| ---------- | ---------------------------------------------------- |
| `"user"`   | `"package"`, `"space"`, `"installation"`, `"device"` |
| `"space"`  | `"installation"`                                     |
| `"device"` | none: each device stores its own value               |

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

`setting.resolve` answers the effective value with its sources.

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
| highest    | the device's own values                                                                                                   |

Conflicting requirements refuse the resolution.

| Field         | What it is                                                                                                                            |
| ------------- | ------------------------------------------------------------------------------------------------------------------------------------- |
| `value`       | the effective value                                                                                                                   |
| `sources`     | the winning values or agreeing requirements, then the invalid values skipped, each a `default`, `value`, `device` or `invalid` source |
| `overridden`  | the other values that apply, lowest precedence first                                                                                  |
| `enforcement` | `"required"` when a requirement fixes the value, else `"ordinary"`                                                                    |
| `keys`        | how each key resolved, for a setting that merges keys                                                                                 |

## Conventions

### Files

A package's `setting/` folder holds one file per top-level group, named after the group.
Each file declares its groups first and its settings after them, in the order settings views show them.

```text
src/setting/
├── index.ts        re-exports only
├── editor.ts       editor, editor.cursor, editor.mode, editor.cursor.blink, …
└── sync.ts         sync, sync.interval, …
```

### Names

A setting's name is its place in the hierarchy: its group's name, a dot, then its own camel-case word.
Settings views derive pages, sections and order from names and declaration order alone.

| Declaration                         | Where settings views show it                         |
| ----------------------------------- | ---------------------------------------------------- |
| group `editor`                      | a section of the package's page, and a sidebar entry |
| group `editor.cursor`               | a subsection of `editor`                             |
| setting `editor.mode`               | a field in the `editor` section                      |
| setting `editor.cursor.blink`       | a field in the `editor.cursor` subsection            |
| setting `pageSize`, without a group | a field at the top of the package's page             |

### Copy

Settings follow the copy conventions of [`@destack/locale`](../locale#copy), and leave the default to the control.
A setting's description is at most 60 characters, which `defineSetting` checks.

| Text          | Shape                                                    | Write                                 |
| ------------- | -------------------------------------------------------- | ------------------------------------- |
| group title   | one or two nouns                                         | "Appearance"                          |
| setting title | a noun phrase                                            | "Accent color"                        |
| description   | what you decide or learn first, where the title needs it | "Make text and lines stand out more." |
| choice title  | one word, parallel with its siblings                     | "System", "Light", "Dark"             |

## Comparison

### VS Code settings

Declared settings with a schema, a default and a scope follow VS Code's configuration contributions.
Managers recommend or require values from enclosing scopes.

| VS Code                                 | `@destack/setting`         | Difference                                                               |
| --------------------------------------- | -------------------------- | ------------------------------------------------------------------------ |
| `contributes.configuration`             | `defineSetting`            | Declared in code, with a schema and `convert` for earlier values.        |
| configuration `title` and categories    | `defineSettingGroup`       | A group titles a name prefix, and groups nest by their names.            |
| `scope: "application"`, `"resource"`, … | `scope`, `overrides`       | A user, a space or a device, narrowed by package, space or installation. |
| user and workspace `settings.json`      | `setting` objects          | Rows in scopes, which enclosing scopes' values reach.                    |
| policies                                | `"recommend"`, `"require"` | Placed by an account or organization, with `require` above every value.  |
| `inspect(key)`                          | `resolve`                  | Answers the winning sources and the overridden ones.                     |
| `restartRequired`                       | `apply: "restart"`         | The same.                                                                |
