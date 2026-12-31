import { Subject } from "@destack/sync";
import { expect, onTestFinished, refusal, test } from "@destack/test";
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
import { editor, lineNumbers, SETTINGS } from "../../tests/fixture/setting/index.ts";
import { openSettingStore } from "../test/index.ts";
import { revision } from "@destack/object";
import { PackageId } from "@destack/package";
import { schema } from "@destack/schema";

test("write declared values", async () => {
    // serve Alice's personal scope, writing as her
    await using served = await openSettingStore({ settings: SETTINGS, scope: aliceUser });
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
        managerObject: null,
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
    await using served = await openSettingStore({ settings: SETTINGS, scope: aliceUser });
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

test("record the values of a space alone", async () => {
    // set, change and delete a value of a space, and set one of Alice's
    await using served = await openSettingStore({ settings: SETTINGS, owners: [aliceUser] });
    const values = served.as(alice).client(settingPackage).setting;
    const { scope } = served;
    const placed = { scope, ...named(editor), mode: "recommend", edition: 1 } as const;
    const { id } = await values.create({ ...placed, value: "vim" });
    await values.delete({ scope, id });
    await using personal = await openSettingStore({ settings: SETTINGS, scope: aliceUser });
    await personal
        .as(alice)
        .client(settingPackage)
        .setting.create({ ...placed, scope: alice, mode: "set", value: "vim" });

    // read the revisions of both
    const read = async (store: typeof served) =>
        await store.database
            .snapshot()
            .read(revision.table)
            .findMany({ where: { parent: { type: "setting" } }, orderBy: { id: "asc" } });
    const last = { ...named(editor), mode: "recommend", value: "vim" };
    const recorded = await read(served);
    expect([
        recorded.map(({ kind, caller, fields }) => ({ kind, caller, fields })),
        await read(personal),
    ]).toEqual([
        [
            {
                kind: "create",
                caller: Subject.object(aliceUser),
                fields: Object.fromEntries(
                    Object.entries(last).map(([name, after]) => [name, { before: null, after }]),
                ),
            },
            {
                kind: "update",
                caller: Subject.object(aliceUser),
                fields: {
                    ...Object.fromEntries(
                        Object.entries(last).map(([name, before]) => [
                            name,
                            { before, after: null },
                        ]),
                    ),
                    deletedAt: { before: null, after: recorded[1]?.removedAt },
                },
            },
        ],
        [],
    ]);
});

test("resolve along the chain", async () => {
    // set a personal editor mode and leave line numbers unset
    await using served = await openSettingStore({ settings: SETTINGS, scope: aliceUser });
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
        (await SettingValue.resolve(view, editor, { scope: alice })).value,
        (await SettingValue.resolve(view, lineNumbers, { scope: alice })).value,
    ]).toEqual(["vim", true]);
});

test("resolve for a client", async () => {
    // set a personal editor mode as Alice
    await using served = await openSettingStore({ settings: SETTINGS, scope: aliceUser });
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

test("follow scope values", async () => {
    // set Alice's editor mode
    await using served = await openSettingStore({ settings: SETTINGS, scope: aliceUser });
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
    const followed = SettingValue.values(
        await served.replicate({ setting, deviceSetting }, { scope: alice, caller: aliceUser }),
        editor.reference.packageId,
        {
            scope: alice,
        },
    ).watch(stopping.signal);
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

test("read the values of one place and package alone", async () => {
    // set the editor mode everywhere, in two installations, in two spaces and for another package
    await using served = await openSettingStore({ settings: SETTINGS, scope: aliceUser });
    const values = served.as(alice).client(settingPackage).setting;
    const otherInstallation = schema
        .identifier("installation")
        .parse("installation-019f5530-8000-7000-8000-000000000014");
    const otherSpace = schema
        .identifier("space")
        .parse("space-019f5530-8000-7000-8000-000000000021");
    const placed = { scope: alice, ...named(editor), mode: "set", edition: 1 } as const;
    const everywhere = await values.create({ ...placed, value: "vim" });
    const inSpace = await values.create({ ...placed, space, value: "vim" });
    const inInstallation = await values.create({ ...placed, installation, value: "vim" });
    await values.create({ ...placed, space: otherSpace, value: "vim" });
    await values.create({ ...placed, installation: otherInstallation, value: "vim" });
    const replica = await served.replicate(
        { setting, deviceSetting },
        { scope: alice, caller: aliceUser },
    );

    // read as the page of one installation, then as one of another package
    const read = async (packageId: PackageId) => {
        const live = SettingValue.values(replica, packageId, {
            scope: alice,
            space,
            installation,
        }).subscribe();
        onTestFinished(() => live.close());
        await live.ready;

        return (await live.read()).values.map(({ id }) => id).toSorted();
    };
    const other = PackageId.parse("package-019f5530-8000-7000-8000-000000000020");

    expect([await read(editor.reference.packageId), await read(other)]).toEqual([
        [everywhere.id, inSpace.id, inInstallation.id].toSorted(),
        [],
    ]);
});
