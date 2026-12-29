import { DeclarationReference } from "@destack/package/declare";
import { expect, test, refusal } from "@destack/test";
import { schema } from "@destack/schema";
import { Expression } from "@destack/db";
import { argument, t } from "@destack/locale";
import { ActionInput } from "@destack/object";
import { PackageId } from "@destack/package";
import { defineSetting, defineSettingGroup } from "../declare/index.ts";
import {
    compareSetting,
    describeSetting,
    describeSettingGroup,
    settingVocabulary,
    SettingDescription,
} from "../inspect/index.ts";
import type { DeviceSettingValue, SettingValue } from "../object/index.ts";
import { SettingGroupDescription, SettingResolution, SettingSelection, Setting } from "./index.ts";
import {
    account,
    alice,
    chain,
    deviceSource,
    installation,
    laptop,
    named,
    personal,
    required,
    selection,
    source,
    space,
} from "../../tests/fixture/index.ts";
import {
    editor,
    editorGroup,
    keybindings,
    notes,
    signature,
} from "../../tests/fixture/setting/index.ts";
import { settingRelease } from "../test/index.ts";

/** The package whose releases the entries declare. */
const PACKAGE = {
    id: PackageId.parse("package-01996ab0-0000-7000-8000-00000000c001"),
    name: "@destack/compare-fixture",
};

/** A release's manifest entry of a declaration, its description read back from JSON. */
const entry = (description: unknown, version: string) => ({
    description: schema.jsonObject().parse(JSON.parse(JSON.stringify(description))),
    symbol: {
        package: { ...PACKAGE, version },
        symbol: { module: "src/index.ts", name: "declared" },
    },
});

/** Declare the sources a person turns on or off, merged key by key. */
const defineSources = (
    names: readonly [string, ...string[]],
    value: schema.Schema = schema.boolean(),
) =>
    defineSetting(
        {
            name: "sources",
            group: editorGroup,
            title: t`Sources`,
            schema: schema.partialRecord(schema.enum(names), value),
            default: {},
            scope: "user",
            merge: "key",
        },
        { package: notes },
    );

/** The resolution of the editor mode to its default for the fixture's selection. */
const standard = {
    setting: editor.reference,
    selection,
    value: "standard",
    sources: [{ kind: "default", package: notes }],
    overridden: [],
    enforcement: "ordinary",
};

test("resolve sources in any order", async () => {
    // take the installation's value over the personal one and a recommendation, in either order
    const recommendation: SettingValue = { ...required, mode: "recommend" };
    const narrowed: SettingValue = {
        ...personal,
        id: schema.identifier("setting").parse("setting-019f5530-8000-7000-8000-000000000017"),
        installation,
        value: "standard",
    };
    const ordinary = {
        ...standard,
        sources: [source(narrowed)],
        overridden: [{ kind: "default", package: notes }, source(recommendation), source(personal)],
    };
    expect([
        editor.resolve(selection, [personal, recommendation, narrowed], chain),
        editor.resolve(selection, [narrowed, recommendation, personal], chain),
    ]).toEqual([ordinary, ordinary]);

    // expose the personal value once the installation's value goes
    expect(editor.resolve(selection, [personal], chain)).toEqual({
        ...standard,
        value: "vim",
        sources: [source(personal)],
        overridden: [{ kind: "default", package: notes }],
    });

    // take a requirement over every ordinary value, the installation's included
    expect(editor.resolve(selection, [personal, required, narrowed], chain)).toEqual({
        ...standard,
        value: "vim",
        enforcement: "required",
        sources: [source(required)],
        overridden: [{ kind: "default", package: notes }, source(personal), source(narrowed)],
    });
});

test("refuse invalid placements", async () => {
    // refuse another user's value, and resolve the default for an anonymous visitor
    const anonymous = SettingSelection.parse({ scope: null });
    const misplaced = [
        "BAD_REQUEST",
        "PLACEMENT_INVALID",
        "setting value is invalid: the resolution got a value set in another scope",
    ];
    expect([
        await refusal(() => editor.resolve(selection, [{ ...personal, scope: "user-bob" }], chain)),
        await refusal(() => editor.resolve(anonymous, [personal], chain)),
        await refusal(() =>
            editor.resolve(selection, [{ ...required, scope: "space-elsewhere" }], chain),
        ),
    ]).toEqual([
        misplaced,
        misplaced,
        [
            "BAD_REQUEST",
            "PLACEMENT_INVALID",
            "setting value is invalid: the resolution got a value from outside the selection's scope chain",
        ],
    ]);
    expect(editor.resolve(anonymous, [], chain)).toEqual({ ...standard, selection: anonymous });

    // refuse disagreeing requirements and a selection of another scope than the setting's
    expect([
        await refusal(() =>
            editor.resolve(selection, [required, { ...required, value: "standard" }], chain),
        ),
        await refusal(() => editor.resolve(SettingSelection.parse({ scope: space }), [], chain)),
    ]).toEqual([
        [
            "BAD_REQUEST",
            "VALUES_INVALID",
            "setting values are invalid: their required values conflict",
        ],
        [
            "BAD_REQUEST",
            "PLACEMENT_INVALID",
            "setting scope is invalid: must match the selected scope",
        ],
    ]);
});

test("resolve merged keys", async () => {
    // bind one command personally, another in the installation, and require a third in the space
    const bindings = { ...personal, ...named(keybindings) };
    const mine = { ...bindings, value: { "note.archive": "mod+e", "note.pin": "mod+p" } };
    const local: SettingValue = {
        ...bindings,
        id: schema.identifier("setting").parse("setting-019f5530-8000-7000-8000-000000000018"),
        installation,
        value: { "note.search": "mod+k" },
    };
    const fixed = { ...required, ...named(keybindings), value: { "note.pin": null } };
    const resolved = keybindings.resolve(selection, [fixed, mine, local], chain);

    // take every key from the placement deciding it, the installation's leaving the personal keys
    expect(resolved).toEqual({
        setting: keybindings.reference,
        selection,
        value: { "note.archive": "mod+e", "note.pin": null, "note.search": "mod+k" },
        sources: [{ kind: "default", package: notes }, source(mine), source(local), source(fixed)],
        overridden: [],
        enforcement: "required",
        keys: {
            "note.archive": {
                source: source(mine),
                overridden: [{ kind: "default", package: notes }],
                enforcement: "ordinary",
            },
            "note.pin": {
                source: source(fixed),
                overridden: [source(mine)],
                enforcement: "required",
            },
            "note.search": { source: source(local), overridden: [], enforcement: "ordinary" },
        },
    });

    // refuse equally placed values disagreeing on a key
    expect(
        await refusal(() =>
            keybindings.resolve(
                selection,
                [mine, { ...mine, id: required.id, value: { "note.archive": "mod+r" } }],
                chain,
            ),
        ),
    ).toEqual([
        "BAD_REQUEST",
        "VALUES_INVALID",
        "setting 'note.archive' is invalid: several values have the same precedence",
    ]);
});

test("remove a key of a merged setting", () => {
    // turn sources on and off, and leave one out in the next release
    const before = defineSources(["tasks", "notes", "recent"]);
    const after = defineSources(["tasks", "notes"]);
    const stored: SettingValue = {
        ...personal,
        ...named(after),
        value: { tasks: false, recent: false },
    };
    const broken: SettingValue = { ...stored, value: { tasks: "off", recent: false } };

    // name unknown keys inside the known ones too
    const nested = defineSources(
        ["tasks", "notes"],
        schema.record(schema.string().regex(/^list$/u), schema.boolean()),
    );
    const strict = defineSources(["tasks", "notes"], schema.object({ list: schema.boolean() }));
    const inside = { tasks: { list: true, notes: true }, notes: { list: true } };
    const deep = [nested, strict].map((setting) =>
        setting.resolve(selection, [{ ...stored, value: inside }], chain),
    );

    // read the person's other choice, and refuse a value of the wrong type
    const known = after.resolve(selection, [stored], chain);
    const refused = after.resolve(selection, [broken], chain);
    const standing = { kind: "default", package: notes };
    const invalid = [{}, [standing, source({ ...stored, value: inside }, "invalid")]];
    expect({
        known: [known.value, known.sources],
        refused: [refused.value, refused.sources],
        deep: deep.map(({ value, sources }) => [value, sources]),
        steps: compareSetting(
            entry(describeSetting(before), "2026.8.0"),
            entry(describeSetting(after), "2026.9.0"),
        ).steps,
    }).toEqual({
        known: [{ tasks: false }, [standing, source(stored)]],
        refused: [{}, [standing, source(broken, "invalid")]],
        deep: [invalid, invalid],
        steps: [],
    });
});

test("compare required values", async () => {
    const layout = defineSetting(
        {
            ...editor.definition,
            group: editorGroup,
            name: "layout",
            schema: schema.object({ width: schema.number(), compact: schema.boolean() }),
            default: { width: 80, compact: false },
        },
        { package: notes },
    );
    const requirement: SettingValue = {
        ...required,
        ...named(layout),
        value: { width: 80, compact: true },
    };
    const equivalent: SettingValue = {
        ...requirement,
        id: schema.identifier("setting").parse("setting-019f5530-8000-7000-8000-000000000010"),
        scope: account,
        value: { compact: true, width: 80 },
    };
    expect(layout.resolve(selection, [equivalent, requirement], chain)).toEqual({
        ...standard,
        setting: layout.reference,
        value: { width: 80, compact: true },
        sources: [source(requirement), source(equivalent)],
        overridden: [{ kind: "default", package: notes }],
        enforcement: "required",
    });
});

test("describe settings", async () => {
    // describe the value schema as JSON Schema, its fields in the key order a build stores
    const layout = defineSetting(
        {
            ...editor.definition,
            group: editorGroup,
            name: "layout",
            schema: schema.object({
                compact: schema.boolean(),
                width: schema.number().int().min(1),
            }),
            default: { width: 80, compact: false },
        },
        { package: notes },
    );
    expect(SettingDescription.parse(JSON.parse(JSON.stringify(describeSetting(editor))))).toEqual({
        package: notes,
        name: "editor.mode",
        title: editor.definition.title,
        description: editor.definition.description,
        group: "editor",
        schema: {
            $schema: "https://json-schema.org/draft/2020-12/schema",
            type: "string",
            enum: ["standard", "vim"],
        },
        default: "standard",
        scope: "user",
        overrides: ["space", "installation"],
        apply: "immediate",
    });
    expect(settingVocabulary(editor)).toEqual({
        "editor.mode": { scope: "user" },
    });

    // read both settings back, validating values by their described schemas
    const settings = Setting.list(await (await settingRelease([editor, layout])).declarations());
    const read = Setting.find(settings, layout.reference);
    const [first] = settings;
    if (first === undefined) {
        throw new TypeError("the build declares no settings");
    }
    expect([
        settings.map(describeSetting),
        first.definition.schema.safeParse("vim").success,
        first.definition.schema.safeParse("emacs").success,
        read.definition.schema.safeParse({ width: 100, compact: true }).success,
        read.definition.schema.safeParse({ width: 0, compact: true }).success,
    ]).toEqual([[describeSetting(editor), describeSetting(layout)], true, false, true, false]);

    // refuse a setting the build does not declare
    expect(
        await refusal(() => Setting.find(settings, { ...editor.reference, name: "theme" })),
    ).toEqual(["NOT_FOUND", "SETTING_NOT_FOUND", `setting '${notes.id}/theme' not found`]);
});

test("resolve per installation and machine", async () => {
    // resolve one space setting independently for two installations
    const template = defineSetting(
        {
            ...editor.definition,
            group: editorGroup,
            name: "template",
            scope: "space",
            overrides: ["installation"],
        },
        { package: notes },
    );
    const placed = schema
        .identifier("installation")
        .parse("installation-019f5530-8000-7000-8000-000000000004");
    const first = SettingSelection.parse({ scope: space, installation: placed });
    const second = SettingSelection.parse({
        scope: space,
        installation: "installation-019f5530-8000-7000-8000-000000000014",
    });
    const value: SettingValue = {
        ...personal,
        ...named(template),
        scope: space,
        installation: placed,
    };
    expect([
        template.resolve(first, [value], chain),
        template.resolve(second, [value], chain),
    ]).toEqual([
        {
            ...standard,
            setting: template.reference,
            selection: first,
            value: "vim",
            sources: [source(value)],
            overridden: [{ kind: "default", package: notes }],
        },
        { ...standard, setting: template.reference, selection: second },
    ]);

    // resolve a device setting from the value its device stores, and refuse a value placed in a scope
    const cache = defineSetting(
        {
            ...editor.definition,
            group: editorGroup,
            name: "cacheDirectory",
            scope: "device",
            overrides: [],
            schema: schema.string().min(1),
            default: "/cache",
            apply: "restart",
        },
        { package: notes },
    );
    const device = "device-019f5530-8000-7000-8000-000000000015";
    const path: DeviceSettingValue = {
        ...laptop,
        ...named(cache),
        value: "/Users/alice/cache",
    };
    const elsewhere: SettingValue = { ...personal, ...named(cache), scope: device };
    const onDevice = SettingSelection.parse({ scope: device });
    expect(cache.resolve(onDevice, [], [device], [path])).toEqual({
        setting: cache.reference,
        selection: onDevice,
        value: "/Users/alice/cache",
        sources: [deviceSource(path)],
        overridden: [{ kind: "default", package: notes }],
        enforcement: "ordinary",
    });
    expect(
        await refusal(() =>
            cache.resolve(
                SettingSelection.parse({ scope: "device-019f5530-8000-7000-8000-000000000016" }),
                [elsewhere],
                [device],
            ),
        ),
    ).toEqual([
        "BAD_REQUEST",
        "PLACEMENT_INVALID",
        "setting value is invalid: the resolution got a value set in another scope",
    ]);
});

test("resolve the narrowest value first", () => {
    // declare a setting that takes every override, with a value at each level
    const levels = defineSetting(
        {
            name: "levels",
            group: editorGroup,
            title: t`Levels`,
            schema: schema.string(),
            default: "default",
            scope: "user",
            overrides: ["package", "space", "installation"],
        },
        { package: notes },
    );
    const consumer = PackageId.parse("package-019f5530-8000-7000-8000-000000000020");
    const chosen = SettingSelection.parse({ ...selection, package: consumer });
    const place = (value: string, placed: Partial<SettingValue>): SettingValue => ({
        ...personal,
        ...named(levels),
        ...placed,
        value,
    });
    const values = [
        place("space requires", { scope: space, mode: "require" }),
        place("installation", { installation }),
        place("space", { space }),
        place("package", { package: consumer }),
        place("everywhere", {}),
        place("space recommends for the installation", {
            scope: space,
            mode: "recommend",
            installation,
        }),
        place("space recommends", { scope: space, mode: "recommend" }),
        place("account recommends", { scope: account, mode: "recommend" }),
    ];

    // remove the narrowest value each time, down to the default
    const resolved = [...values, undefined].map(
        (_, index) => levels.resolve(chosen, values.slice(index), chain).value,
    );
    expect(resolved).toEqual([...values.map(({ value }) => value), "default"]);
});

test("refuse disallowed writes", async () => {
    // refuse overrides the setting does not declare, and set values outside its scope
    const plain = defineSetting(
        { ...editor.definition, group: editorGroup, overrides: [] },
        { package: notes },
    );
    const unsupported = [
        "BAD_REQUEST",
        "PLACEMENT_INVALID",
        "setting value is invalid: its setting override must be supported",
    ];
    expect([
        await refusal(() => plain.requirePlacement({ installation, mode: "set" }, "declared")),
        await refusal(() => plain.resolve(selection, [], chain, [laptop])),
        await refusal(() => editor.requirePlacement({ mode: "set" }, "enclosing")),
        await refusal(() => editor.requirePlacement({ mode: "recommend" }, "declared")),
        await refusal(() =>
            editor.requirePlacement({ space, installation, mode: "set" }, "declared"),
        ),
    ]).toEqual([
        unsupported,
        [
            "BAD_REQUEST",
            "PLACEMENT_INVALID",
            `setting '${DeclarationReference.key(plain.reference)}' is invalid: devices cannot store its values`,
        ],
        [
            "BAD_REQUEST",
            "PLACEMENT_INVALID",
            "setting value is invalid: a value outside its declared scope must be a recommendation or a requirement",
        ],
        [
            "BAD_REQUEST",
            "PLACEMENT_INVALID",
            "setting value is invalid: a value in its declared scope must be set",
        ],
        [
            "BAD_REQUEST",
            "PLACEMENT_INVALID",
            "setting value is invalid: must have either an installation or its space",
        ],
    ]);

    // accept a current write in its scope, and refuse one of a later edition or with an invalid value
    const write = { mode: "set" as const, value: "vim", edition: 1 };
    expect([
        await refusal(() => editor.requireWrite(write, alice)),
        await refusal(() => editor.requireWrite({ ...write, edition: 2 }, alice)),
        await refusal(() => editor.requireWrite({ ...write, value: "emacs" }, alice)),
        await refusal(() => editor.requireWrite({ ...write, mode: "recommend" }, space)),
    ]).toEqual([
        "done",
        [
            "BAD_REQUEST",
            "VALUE_INVALID",
            "setting value is invalid: its edition '2' must be up to the declaration's edition '1'",
        ],
        [
            "BAD_REQUEST",
            "VALUE_INVALID",
            `setting 'editor.mode' value is invalid: 'invalid option: expected one of "standard"|"vim"'`,
        ],
        "done",
    ]);
});

test("skip rejected values", () => {
    // skip Alice's value for the recommendation and the default, listing it as invalid
    const upgraded = defineSetting(
        {
            ...editor.definition,
            group: editorGroup,
            schema: schema.enum(["standard", "emacs"]),
            default: "standard",
        },
        { package: { ...notes, version: "2026.10.0" } },
    );
    const recommendation: SettingValue = { ...required, mode: "recommend", value: "emacs" };
    expect([
        upgraded.resolve(selection, [personal, recommendation], chain),
        upgraded.resolve(selection, [personal], chain),
    ]).toEqual([
        {
            ...standard,
            setting: upgraded.reference,
            value: "emacs",
            sources: [source(recommendation), source(personal, "invalid")],
            overridden: [{ kind: "default", package: { ...notes, version: "2026.10.0" } }],
        },
        {
            ...standard,
            setting: upgraded.reference,
            sources: [
                { kind: "default", package: { ...notes, version: "2026.10.0" } },
                source(personal, "invalid"),
            ],
        },
    ]);

    // find the invalid value at its placement, and nothing where no value is placed
    const resolution = upgraded.resolve(selection, [personal], chain);
    expect([
        SettingResolution.observed(resolution, { scope: alice }),
        SettingResolution.observed(resolution, { scope: alice, installation }),
    ]).toEqual([{ id: personal.id, revision: personal.revision }, null]);
});

test("convert earlier editions", () => {
    // convert the editor mode to a named keymap in the setting's second edition
    const keymap = defineSetting(
        {
            ...editor.definition,
            group: editorGroup,
            schema: schema.object({ keymap: schema.enum(["standard", "vim"]) }),
            default: { keymap: "standard" },
            convert: { 2: Expression.object({ keymap: Expression.column("value") }) },
        },
        { package: notes },
    );
    const unconverted = new Setting(notes, { ...keymap.definition, convert: {} });
    const earlier: SettingValue = { ...personal, edition: 1 };
    const current: SettingValue = { ...personal, value: { keymap: "vim" }, edition: 2 };
    const expected = {
        ...standard,
        setting: keymap.reference,
        value: { keymap: "vim" },
        sources: [source(earlier)],
        overridden: [{ kind: "default", package: notes }],
    };
    expect([
        keymap.resolve(selection, [earlier], chain),
        keymap.resolve(selection, [{ ...earlier, edition: 3 }], chain).sources,
        unconverted.resolve(selection, [earlier], chain).sources,
        keymap.resolve(selection, [current], chain).value,
    ]).toEqual([
        expected,
        [{ kind: "default", package: notes }, source({ ...earlier, edition: 3 }, "invalid")],
        [{ kind: "default", package: notes }, source(earlier, "invalid")],
        { keymap: "vim" },
    ]);

    // refuse a conversion keyed by the first edition, which no conversion leads to
    expect(() =>
        defineSetting(
            {
                ...editor.definition,
                group: editorGroup,
                convert: { 1: Expression.column("value") },
            },
            { package: notes },
        ),
    ).toThrow(new TypeError("conversion key of 'editor.mode' is no edition after 1: '1'"));
});

test("rank recommendations", async () => {
    // apply a value for the consuming package in any space, and nowhere else
    const shared = defineSetting(
        {
            ...editor.definition,
            group: editorGroup,
            scope: "user",
            overrides: ["package", "space", "installation"],
        },
        { package: notes },
    );
    const homeId = PackageId.parse("package-019f5530-8000-7000-8000-000000000020");
    const home = SettingSelection.parse({ ...selection, package: homeId });
    const elsewhere = SettingSelection.parse({
        scope: alice,
        package: homeId,
        space: "space-019f5530-8000-7000-8000-000000000021",
    });
    const app: SettingValue = { ...personal, package: homeId };
    const applied = {
        ...standard,
        setting: shared.reference,
        value: "vim",
        sources: [source(app)],
        overridden: [{ kind: "default", package: notes }],
    };
    expect([
        shared.resolve(home, [app], chain),
        shared.resolve(elsewhere, [app], chain),
        shared.resolve(selection, [app], chain),
    ]).toEqual([
        { ...applied, selection: home },
        { ...applied, selection: elsewhere },
        { ...standard, setting: shared.reference },
    ]);

    // take the space's recommendation over the account's disagreeing one
    const nearer: SettingValue = { ...required, mode: "recommend" };
    const farther: SettingValue = {
        ...nearer,
        id: schema.identifier("setting").parse("setting-019f5530-8000-7000-8000-000000000022"),
        scope: account,
        value: "standard",
    };
    expect(shared.resolve(home, [farther, nearer], chain)).toEqual({
        ...applied,
        selection: home,
        sources: [source(nearer)],
        overridden: [{ kind: "default", package: notes }, source(farther)],
    });

    // refuse disagreeing recommendations of one scope
    const sibling: SettingValue = {
        ...nearer,
        id: schema.identifier("setting").parse("setting-019f5530-8000-7000-8000-000000000024"),
        value: "standard",
    };
    expect(await refusal(() => shared.resolve(home, [nearer, sibling], chain))).toEqual([
        "BAD_REQUEST",
        "VALUES_INVALID",
        "setting values are invalid: several have the same precedence",
    ]);
});

test("plan value changes", () => {
    // describe the editor mode, a wider mode, and a keymap narrowing it
    const version = "2026.9.0";
    const before = describeSetting(editor);
    const wider = describeSetting(
        defineSetting(
            {
                ...editor.definition,
                group: editorGroup,
                schema: schema.enum(["standard", "vim", "emacs"]),
            },
            { package: notes },
        ),
    );
    const narrower = defineSetting(
        { ...editor.definition, group: editorGroup, schema: schema.enum(["vim"]), default: "vim" },
        { package: notes },
    );
    const converted = describeSetting(
        defineSetting(
            {
                ...narrower.definition,
                group: editorGroup,
                convert: { 2: Expression.literal("vim") },
            },
            { package: notes },
        ),
    );
    const outcome = (after: SettingDescription) => {
        try {
            return compareSetting(entry(before, "2026.8.0"), entry(after, version)).steps;
        } catch (error) {
            if (!(error instanceof Error)) {
                throw error;
            }

            return error.message;
        }
    };

    // widen safely, convert a narrowing with a conversion, and refuse one without
    expect([
        outcome(before),
        outcome(wider),
        outcome(converted),
        outcome(describeSetting(narrower)),
    ]).toEqual([
        [],
        [
            {
                action: "update",
                target: "setting/editor.mode",
                risk: "safe",
                detail: "wider values",
            },
        ],
        [
            {
                action: "convert",
                target: "setting/editor.mode",
                risk: "fallible",
                detail: `convert values to ${version}`,
            },
        ],
        "cannot reach the desired state: setting/editor.mode: declare a conversion for 2026.9.0",
    ]);
});

test("refuse changed conversions", () => {
    // describe the keymap converted to edition 2, and a later release rewriting that conversion
    const narrowed = defineSetting(
        { ...editor.definition, group: editorGroup, schema: schema.enum(["vim"]), default: "vim" },
        { package: notes },
    );
    const describe = (convert: Record<number, Expression>) =>
        describeSetting(
            defineSetting(
                { ...narrowed.definition, group: editorGroup, convert },
                { package: notes },
            ),
        );
    const earlier = describe({ 2: Expression.literal("vim") });
    const rewritten = describe({ 2: Expression.literal("other") });
    const extended = describe({ 2: Expression.literal("vim"), 3: Expression.literal("vim") });

    // keep a release adding an edition, and refuse the rewritten one
    expect(compareSetting(entry(earlier, "2026.9.0"), entry(extended, "2026.10.0")).steps).toEqual(
        [],
    );
    expect(() => compareSetting(entry(earlier, "2026.9.0"), entry(rewritten, "2026.10.0"))).toThrow(
        "cannot reach the desired state: setting/editor.mode: changes the conversion to edition 2 that release 2026.9.0 has: add a new edition",
    );
});

test("read resolved settings", async () => {
    // read the resolved value by the setting's key
    const key = DeclarationReference.key(editor.reference);
    const read = editor.read({ [key]: "vim" });

    // refuse a value the schema rejects and a setting the host left out
    expect(read).toBe("vim");
    expect(() => editor.read({ [key]: "emacs" })).toThrow(schema.Error);
    expect(await refusal(() => editor.read({}))).toEqual([
        "NOT_FOUND",
        "SETTING_NOT_FOUND",
        `setting '${key}' on the installation's machine not found`,
    ]);
});

test("describe required settings", () => {
    // describe the signature and rebuild it from its description
    const described = describeSetting(signature);
    const rebuilt = Setting.of(SettingDescription.parse(JSON.parse(JSON.stringify(described))));

    // refuse a declaration with a default beside its requirement
    const both = { ...signature.definition, group: editorGroup, default: "Alice", required: true };

    expect({
        described: { required: described.required, hasDefault: "default" in described },
        rebuilt: {
            required: rebuilt.definition.required,
            hasDefault: "default" in rebuilt.definition,
        },
        both: (() => {
            try {
                Reflect.apply(defineSetting, undefined, [both, { package: notes }]);

                return "declared";
            } catch (error) {
                return error instanceof TypeError ? error.message : "other";
            }
        })(),
    }).toEqual({
        described: { required: true, hasDefault: false },
        rebuilt: { required: true, hasDefault: false },
        both: "setting 'editor.signature' needs either a default or required",
    });
});

test("refuse a place the overrides do not permit", () => {
    // place a setting of the space alone in the installation
    expect(() =>
        defineSetting(
            {
                name: "editor.folds",
                group: editorGroup,
                title: t`Folds`,
                schema: schema.string(),
                default: "none",
                scope: "user",
                overrides: ["space"],
                place: "installation",
            },
            { package: notes },
        ),
    ).toThrow(
        new TypeError(
            "setting 'editor.folds' is invalid: its overrides do not permit its place 'installation'",
        ),
    );
});

test("require a set value", async () => {
    // set alice's signature as her own value, and once as a value its schema rejects
    const signed: SettingValue = { ...personal, ...named(signature), value: "Alice" };
    const invalid: SettingValue = { ...signed, value: 42 };
    const key = DeclarationReference.key(signature.reference);

    // refuse it unset and set invalidly, and take her value once set
    expect([
        await refusal(() => signature.resolve(selection, [], chain)),
        await refusal(() => signature.resolve(selection, [invalid], chain)),
        signature.resolve(selection, [signed], chain).value,
    ]).toEqual([
        [
            "PRECONDITION_FAILED",
            "SETTING_BLOCKED",
            `cannot read setting '${key}': missing default and value`,
        ],
        [
            "PRECONDITION_FAILED",
            "SETTING_BLOCKED",
            `cannot read setting '${key}': missing default and valid value`,
        ],
        "Alice",
    ]);
});

test("change a setting by its own action", () => {
    expect(editor.action.describe()).toEqual({
        package: editor.package,
        title: {
            ...t.context("action")`Change ${argument("setting")}`,
            values: { setting: editor.definition.title },
        },
        name: "editor.mode.set",
        icon: "sliders-horizontal",
        focus: "page",
        inputs: [ActionInput.of("value", editor.definition.schema).describe()],
    });
});

test("refuse a group of another package", () => {
    // declare a group in another package, then a notes setting under it
    const other = {
        ...notes,
        id: PackageId.parse("package-019f5530-8000-7000-8000-000000000009"),
        name: "@bob/other",
    };
    const foreign = defineSettingGroup({ name: "editor", title: t`Editor` }, { package: other });
    expect(() =>
        defineSetting({ ...editor.definition, group: foreign }, { package: notes }),
    ).toThrow(
        new TypeError(
            "setting 'editor.mode' is invalid: its group 'editor' belongs to '@bob/other'",
        ),
    );
});

test("refuse a description past one line", () => {
    // describe the editor's mode in 83 characters, past the limit of 60
    const description = t`Edit notes as plain text, rich text or as both side by side in a split editor pane.`;
    expect(() =>
        defineSetting(
            { ...editor.definition, group: editorGroup, description },
            { package: notes },
        ),
    ).toThrow(
        new TypeError(
            "setting 'editor.mode' is invalid: its description is longer than 60 characters",
        ),
    );
});

test("describe setting groups", () => {
    // list a setting under its group by name, and describe the group as a build lists it
    const described = JSON.stringify(describeSettingGroup(editorGroup, "app"));
    expect({
        group: describeSetting(editor).group,
        described: SettingGroupDescription.parse(JSON.parse(described)),
    }).toEqual({
        group: "editor",
        described: {
            package: notes,
            name: "editor",
            title: editorGroup.definition.title,
        },
    });
});

test("refuse an engine's page to an app's group", () => {
    // put a group of the engine and of an app on the display page
    const group = defineSettingGroup(
        { name: "look", title: t`Look`, page: "display" },
        { package: notes },
    );
    expect(describeSettingGroup(group, "library").page).toBe("display");
    expect(() => describeSettingGroup(group, "app")).toThrow(
        new TypeError(
            "setting group 'look' is invalid: a group of an app stands on the app's page, not on 'display'",
        ),
    );
});
