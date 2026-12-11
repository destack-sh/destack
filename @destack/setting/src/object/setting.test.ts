import { Subject } from "@destack/sync";
import { Duration, type JsonObject, JsonValue, schema } from "@destack/schema";
import { expect, onTestFinished, refusal, test } from "@destack/test";
import { ObjectDescription, type ObjectType } from "@destack/object";
import { compareObject } from "@destack/object/inspect";
import { deviceSetting, setting, SettingValue } from "./index.ts";
import settingPackage from "../package.ts";
import {
    alice,
    aliceUser,
    installation,
    named,
    selection,
    space,
} from "../../tests/fixture/value.ts";
import { editor, history, lineNumbers } from "../../tests/fixture/setting/index.ts";
import { followScope, openSettings } from "../../tests/fixture/store.ts";

/** The milliseconds in a day. */
const DAY = Duration.milliseconds({ days: 1 });

/** A type's description before edition 2 dropped the release, after it, or lacking it. */
type Stage = "released" | "converted" | "unconverted";

/** Give a payload with an edition a release beside it, required where the edition is. */
function released(payload: JsonObject): JsonObject {
    // leave a payload without an edition as it is
    const { properties, required } = payload;
    if (properties === undefined || !JsonValue.isObject(properties) || !("edition" in properties)) {
        return payload;
    }

    // add the release, requiring it beside a required edition
    const names = schema.array(schema.string()).catch([]).parse(required);
    const isRequired = names.includes("edition");

    return {
        ...payload,
        properties: { ...properties, release: { type: "string" } },
        ...(isRequired ? { required: [...names, "release"] } : {}),
    };
}

/** A release's entry of an object type, described at a stage of dropping its values' release. */
function entry(type: ObjectType, version: string, stage: Stage) {
    // describe the type as a release stores it, giving its payloads a release before edition 2
    const described = ObjectDescription.of(type);
    const payload = (value: JsonObject) => (stage === "released" ? released(value) : value);

    // drop the edition from every stage but the converted one
    const methods = Object.entries(described.methods).map(([name, method]) => {
        const convert = stage === "converted" ? method.convert : {};

        return [
            name,
            { ...method, input: payload(method.input), output: payload(method.output), convert },
        ] as const;
    });
    const schemas = Object.entries(described.schemas).map(
        ([name, each]) => [name, payload(each)] as const,
    );
    const description = {
        ...described,
        methods: Object.fromEntries(methods),
        schemas: Object.fromEntries(schemas),
    };

    return {
        description: schema.jsonObject().parse(JSON.parse(JSON.stringify(description))),
        symbol: { package: { ...type.package, version } },
        capabilities: [],
    };
}

test("write declared values", async () => {
    // serve Alice's personal scope, writing as her
    await using served = await openSettings({ scope: aliceUser });
    const values = served.as(alice).client(settingPackage).setting;
    const placed = {
        scope: alice,
        ...named(editor),
        mode: "set",
        edition: 1,
    } as const;
    const create = (input: Partial<Parameters<typeof values.create>[0]> = {}) =>
        values.create({
            ...placed,
            value: "vim",
            ...input,
        });

    // write a personal value and an override in Bob's installation, and change it
    const base = await create();
    const override = await create({ installation, value: "standard" });
    const changed = await values.update({
        scope: alice,
        id: override.id,
        value: "vim",
    });
    const rows = await served.database
        .snapshot()
        .read(setting.table)
        .findMany({ orderBy: { revision: "asc", installation: "asc" } });
    const stored = {
        createdBy: Subject.object(aliceUser),
        updatedBy: Subject.object(aliceUser),
        ...placed,
        package: null,
        space: null,
        revision: 1,
        labels: {},
        managerInstallationId: null,
        managerPackageId: null,
        managerName: null,
        detachedAt: null,
        detachedFields: [],
    };
    expect(rows).toEqual([
        {
            ...stored,
            id: base.id,
            createdAt: base.createdAt,
            updatedAt: base.updatedAt,
            installation: null,
            value: "vim",
        },
        {
            ...stored,
            id: override.id,
            createdAt: override.createdAt,
            updatedAt: changed.updatedAt,
            revision: 2,
            installation: selection.installation,
            value: "vim",
        },
    ]);

    // refuse duplicate, invalid, later, undeclared and misplaced values as the client receives them
    const mismatch = [
        "BAD_REQUEST",
        "VALUE_INVALID",
        `setting 'editor.mode' value is invalid: 'invalid option: expected one of "standard"|"vim"'`,
    ];
    expect([
        await refusal(create()),
        await refusal(create({ value: "emacs" })),
        await refusal(
            values.update({
                scope: alice,
                id: base.id,
                value: "emacs",
            }),
        ),
        await refusal(create({ edition: 2 })),
        await refusal(create({ name: "editor.theme" })),
        await refusal(create({ mode: "recommend" })),
        await refusal(create({ ...named(lineNumbers), space, value: false })),
    ]).toEqual([
        [
            "CONFLICT",
            "OBJECT_EXISTS",
            "'setting' with the same 'packageId, name, scope, package, space, and installation' already exists",
        ],
        mismatch,
        mismatch,
        [
            "BAD_REQUEST",
            "VALUE_INVALID",
            "setting value is invalid: its edition '2' must be up to the declaration's edition '1'",
        ],
        [
            "NOT_FOUND",
            "SETTING_NOT_FOUND",
            `setting '${editor.reference.packageId}/editor.theme' not found`,
        ],
        [
            "BAD_REQUEST",
            "PLACEMENT_INVALID",
            "setting value is invalid: a value in its declared scope must be set",
        ],
        [
            "BAD_REQUEST",
            "PLACEMENT_INVALID",
            "setting value is invalid: its setting override must be supported",
        ],
    ]);
});

test("set values per place", async () => {
    // set Alice's editor twice, then once for one installation
    await using served = await openSettings({ scope: aliceUser });
    const values = served.as(alice).client(settingPackage).setting;
    const set = (
        value: "vim" | "standard",
        place: { readonly installation?: typeof installation },
    ) =>
        values.set({
            scope: alice,
            ...editor.write(value, place),
        });
    await set("vim", {});
    await set("standard", {});
    await set("vim", { installation });

    // keep one value per place, the second replacing the first
    const rows = await served.database
        .snapshot()
        .read(setting.table)
        .findMany({ orderBy: { revision: "asc" } });
    expect(rows.map((row) => [row.installation, row.value, row.revision])).toEqual([
        [installation, "vim", 1],
        [null, "standard", 2],
    ]);
});

test("resolve along the chain", async () => {
    // set a personal editor mode and leave line numbers unset
    await using served = await openSettings({ scope: aliceUser });
    await served
        .as(alice)
        .client(settingPackage)
        .setting.create({
            scope: alice,
            ...named(editor),
            mode: "set",
            value: "vim",
            edition: 1,
        });

    // resolve the set value and the other setting's default
    const view = served.database.snapshot();
    expect([
        await SettingValue.resolve(view, editor, { scope: alice }),
        await SettingValue.resolve(view, lineNumbers, { scope: alice }),
    ]).toEqual(["vim", true]);
});

test("refuse a person scope without its row", async () => {
    // open a space's values, which store no row of Alice's scope
    await using served = await openSettings();
    const view = served.database.snapshot();

    // refuse her scope from the stored rows alone, and derive it through the access chain
    expect([
        await refusal(SettingValue.resolve(view, editor, { scope: alice })),
        await SettingValue.resolve(
            view,
            lineNumbers,
            { scope: alice },
            served.store.authorizer.chain,
        ),
    ]).toEqual([["NOT_FOUND", "SCOPE_NOT_FOUND", `scope '${alice}' not found`], true]);
});

test("resolve for a client", async () => {
    // set a personal editor mode as Alice
    await using served = await openSettings({ scope: aliceUser });
    const values = served.as(alice).client(settingPackage).setting;
    const created = await values.create({
        scope: alice,
        ...named(editor),
        mode: "set",
        value: "vim",
        edition: 1,
    });

    // resolve it in her scope, as a terminal shows where a value comes from
    const resolved = await values.resolve({
        scope: alice,
        ...named(editor),
        selection: { scope: alice },
        device: [],
    });
    expect(resolved).toEqual({
        setting: named(editor),
        selection: { scope: alice },
        value: "vim",
        sources: [{ kind: "value", scope: alice, id: created.id, revision: 1 }],
        overridden: [{ kind: "default", package: editor.package }],
        enforcement: "ordinary",
    });
});

test("read retention days", async () => {
    // set one space's history to a week as its owner, beside a space and Alice's scope setting nothing
    await using kept = await openSettings();
    await using other = await openSettings();
    await using personal = await openSettings({ scope: aliceUser });
    await kept
        .as(kept.scope)
        .client(settingPackage)
        .setting.create({
            scope: kept.scope,
            ...named(history),
            mode: "set",
            value: 7,
            edition: 1,
        });

    // read the space's week, the default in the other space, and the default in Alice's personal scope
    const { definition } = history;
    expect([
        await SettingValue.retention(kept.database)(definition, history.package, kept.scope),
        await SettingValue.retention(other.database)(definition, history.package, other.scope),
        await SettingValue.retention(personal.database)(definition, history.package, alice),
    ]).toEqual([7 * DAY, 30 * DAY, 30 * DAY]);
});

test("refuse defaultless retention", async () => {
    // describe the history setting as required, with no default to resolve to
    await using kept = await openSettings();
    const { default: _default, ...required } = history.definition;

    expect(
        await refusal(
            SettingValue.retention(kept.database)(
                { ...required, required: true },
                history.package,
                kept.scope,
            ),
        ),
    ).toEqual([
        "PRECONDITION_FAILED",
        "DEFAULT_BLOCKED",
        `cannot apply retention setting '${history.definition.name}' of '${history.package.name}': missing default`,
    ]);
});

test("follow scope values", async () => {
    // set Alice's editor mode
    await using served = await openSettings({ scope: aliceUser });
    const values = served.as(alice).client(settingPackage).setting;
    const created = await values.create({
        scope: alice,
        ...named(editor),
        mode: "set",
        value: "vim",
        edition: 1,
    });

    // read the values before and after a change, stopping the follower with the test
    const stopping = new AbortController();
    onTestFinished(() => stopping.abort());
    const followed = SettingValue.values(await followScope(served, alice), [editor.reference], {
        scope: alice,
    }).watch(stopping.signal);
    // take the first read holding the row: the local read comes first, the synced one after
    let first = await followed.next();
    while (first.done !== true && first.value.values.length === 0) {
        first = await followed.next();
    }
    const changed = await values.update({
        scope: alice,
        id: created.id,
        value: "standard",
    });
    const second = await followed.next();

    // yield the stored row, then its change
    expect([first, second].map((step) => (step.done === true ? [] : step.value.values))).toEqual([
        [created],
        [changed],
    ]);
});

test("convert earlier inputs carrying a release", async () => {
    // compare each type's release before edition 2 with this one, and with one lacking the edition
    const types = [
        { type: setting, writes: ["create", "set", "update"] },
        { type: deviceSetting, writes: ["set", "update"] },
    ];
    const compared = types.map(async ({ type }) => {
        const earlier = entry(type, "2026.9.0", "released");
        const { steps } = compareObject(earlier, entry(type, "2026.10.0", "converted"));
        const later = entry(type, "2026.10.0", "unconverted");

        return {
            converted: steps.filter((step) => step.action === "convert"),
            unconverted: await refusal(() => compareObject(earlier, later)),
        };
    });

    // convert the earlier inputs of each writing method, and refuse the drop without the edition
    const expected = types.map(({ writes }) => {
        const targets = writes.map((method) => `method/${method}/input`);
        const details = targets.map((target) => `${target}: declare a conversion for 2026.10.0`);
        const detail = "convert values to 2026.10.0";

        return {
            converted: targets.map((target) => ({
                action: "convert",
                target,
                risk: "fallible",
                detail,
            })),
            unconverted: [
                "PRECONDITION_FAILED",
                "PLAN_BLOCKED",
                `cannot reach the desired state: ${details.join("; ")}`,
            ],
        };
    });
    expect(await Promise.all(compared)).toEqual(expected);
});
