import { asc } from "@destack/db";
import { ObjectReference, RequestId } from "@destack/sync";
import { Duration } from "@destack/schema";
import { expect, onTestFinished, refusal, test } from "@destack/test";
import { setting, SettingValue } from "../src/object/index.ts";
import settingPackage from "../src/package.ts";
import { alice, aliceUser, installation, named, selection, space } from "./fixture/value.ts";
import { editor, history, lineNumbers } from "./fixture/setting/index.ts";
import { followScope, openSettings } from "./fixture/store.ts";

/** The milliseconds in a day. */
const DAY = Duration.milliseconds({ days: 1 });

test("write declared values at their placements and refuse invalid, undeclared and misplaced ones", async () => {
    // serve Alice's personal scope, writing as her
    await using served = await openSettings({ scope: aliceUser });
    const values = served.as(alice).client(settingPackage).setting;
    const placed = {
        scope: alice,
        ...named(editor),
        mode: "set",
        release: editor.package.version,
        edition: 1,
    } as const;
    const create = (input: Partial<Parameters<typeof values.create>[0]> = {}) =>
        values.create({
            ...placed,
            value: "vim",
            requestId: RequestId.create(served.environment),
            ...input,
        });

    // write a personal value and an override in Bob's installation, and change it
    const base = await create();
    const override = await create({ installation, value: "standard" });
    const changed = await values.update({
        scope: alice,
        id: override.id,
        value: "vim",
        requestId: RequestId.create(served.environment),
    });
    const rows = await served.database
        .select()
        .from(setting.table)
        .orderBy(asc(setting.table.revision), asc(setting.table.installation));
    const stored = {
        ...ObjectReference.columns("createdBy", aliceUser),
        ...ObjectReference.columns("updatedBy", aliceUser),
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
                requestId: RequestId.create(served.environment),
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

test("set a value at its place over the one there, apart from the values of other places", async () => {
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
            requestId: RequestId.create(served.environment),
        });
    await set("vim", {});
    await set("standard", {});
    await set("vim", { installation });

    // keep one value per place, the second replacing the first
    const rows = await served.database
        .select()
        .from(setting.table)
        .orderBy(asc(setting.table.revision));
    expect(rows.map((row) => [row.installation, row.value, row.revision])).toEqual([
        [installation, "vim", 1],
        [null, "standard", 2],
    ]);
});

test("resolve a setting from the values placed along a scope's chain, and its default without one", async () => {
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
            release: editor.package.version,
            edition: 1,
            requestId: RequestId.create(served.environment),
        });

    // resolve the set value and the other setting's default
    const view = served.database.snapshot();
    expect([
        await SettingValue.resolve(view, editor, { scope: alice }),
        await SettingValue.resolve(view, lineNumbers, { scope: alice }),
    ]).toEqual(["vim", true]);
});

test("resolve a setting for a client with the value deciding it and the default it overrides", async () => {
    // set a personal editor mode as Alice
    await using served = await openSettings({ scope: aliceUser });
    const values = served.as(alice).client(settingPackage).setting;
    const created = await values.create({
        scope: alice,
        ...named(editor),
        mode: "set",
        value: "vim",
        release: editor.package.version,
        edition: 1,
        requestId: RequestId.create(served.environment),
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

test("read the retention a package's setting of days gives a space that sets it, and its default in a space that does not and in another scope type", async () => {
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
            release: history.package.version,
            edition: 1,
            requestId: RequestId.create(kept.environment),
        });

    // read the space's week, the default in the other space, and the default in Alice's personal scope
    const { definition } = history;
    expect([
        await SettingValue.retention(kept.database)(definition, history.package, kept.scope),
        await SettingValue.retention(other.database)(definition, history.package, other.scope),
        await SettingValue.retention(personal.database)(definition, history.package, alice),
    ]).toEqual([7 * DAY, 30 * DAY, 30 * DAY]);
});

test("refuse reading the retention of a days setting declared without a default", async () => {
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
        `cannot apply retention setting '${history.definition.name}' of '${history.package.name}': it has no default`,
    ]);
});

test("follow a scope's values for a setting and yield them again after a change", async () => {
    // set Alice's editor mode
    await using served = await openSettings({ scope: aliceUser });
    const values = served.as(alice).client(settingPackage).setting;
    const created = await values.create({
        scope: alice,
        ...named(editor),
        mode: "set",
        value: "vim",
        release: editor.package.version,
        edition: 1,
        requestId: RequestId.create(served.environment),
    });

    // read the values before and after a change, stopping the follower with the test
    const stopping = new AbortController();
    onTestFinished(() => stopping.abort());
    const followed = SettingValue.follow(
        await followScope(served, alice),
        [editor.reference],
        { scope: alice },
        stopping.signal,
    );
    // take the first read holding the row: the local read comes first, the synced one after
    let first = await followed.next();
    while (first.done !== true && first.value.values.length === 0) {
        first = await followed.next();
    }
    const changed = await values.update({
        scope: alice,
        id: created.id,
        value: "standard",
        requestId: RequestId.create(served.environment),
    });
    const second = await followed.next();

    // yield the stored row, then its change
    expect([first, second].map((step) => (step.done === true ? [] : step.value.values))).toEqual([
        [created],
        [changed],
    ]);
});
