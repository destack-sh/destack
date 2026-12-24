import { Caller } from "@destack/access";
import { Subject } from "@destack/sync";
import { expect, refusal, single, test } from "@destack/test";
import { Stack } from "@destack/object/server";
import { Expression } from "@destack/db";
import { nth, schema, type JsonObject } from "@destack/schema";
import { defineSetting } from "../declare/index.ts";
import { setting } from "../object/index.ts";
import type { PackageId } from "@destack/package";
import { editor, editorGroup, notes } from "../../tests/fixture/setting/index.ts";
import { openSettingStore } from "../test/index.ts";

/** A space-wide template a space selects. */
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

/** The stack applying the values. */
const manager = {
    installationId: schema
        .identifier("installation")
        .parse("installation-01996ab0-0000-7000-8000-000000000001"),
    packageId: schema.identifier("package").parse("package-01996ab0-0000-7000-8000-000000000002"),
};

test("declare space values", async () => {
    // serve the space's settings, checked against the build declaring them
    await using served = await openSettingStore({ settings: [editor, template] });
    const spaceId = served.scope;
    const objects = served.store.objects.filter((type) => type.same(setting));
    let applied: JsonObject = {};
    const apply = async (settings: JsonObject) => {
        // apply the settings against the ones applied last
        const document = { settings };
        const plan = await new Stack({
            database: served.database,
            objects,
            store: served.store,
            as: served.store.principal,
            declarer: () => Caller.of(served.store.principal),
            manager,
            scope: spaceId,
            document,
            applied,
        }).apply(served.environment.clock.now());
        applied = document;

        return plan;
    };

    // set the space template and recommend the editor mode to the space's users
    await apply({
        template: { ...template.reference, value: "vim", mode: "set" },
        editor: { ...editor.reference, value: "vim", mode: "recommend" },
    });
    const rows = await served.database
        .snapshot()
        .read(setting.table)
        .findMany({ orderBy: { name: "asc" } });
    const written = {
        createdBy: Subject.object(served.store.principal),
        updatedBy: Subject.object(served.store.principal),
        scope: spaceId,
        revision: 1,
        labels: {},
        managerInstallationId: manager.installationId,
        managerPackageId: manager.packageId,
        detachedAt: null,
        detachedFields: [],
        packageId: notes.id,
        package: null,
        space: null,
        installation: null,
        value: "vim",
        edition: 1,
    };
    const editorRow = nth(rows, 0);
    const templateRow = nth(rows, 1);
    expect(rows).toEqual([
        {
            ...written,
            id: editorRow.id,
            createdAt: editorRow.createdAt,
            updatedAt: editorRow.updatedAt,
            managerName: "editor",
            managerObject: null,
            name: "editor.mode",
            mode: "recommend",
        },
        {
            ...written,
            id: templateRow.id,
            createdAt: templateRow.createdAt,
            updatedAt: templateRow.updatedAt,
            managerName: "template",
            managerObject: null,
            name: "template",
            mode: "set",
        },
    ]);

    // refuse values outside the setting's schema, undeclared settings,
    //  and a user's value set in the space, which may only recommend or require it
    const unknown = { ...editor.reference, name: "editor.theme" };
    expect([
        await refusal(
            apply({
                template: { ...template.reference, value: "emacs", mode: "set" },
            }),
        ),
        await refusal(apply({ theme: { ...unknown, value: "vim", mode: "recommend" } })),
        await refusal(apply({ editor: { ...editor.reference, value: "vim", mode: "set" } })),
    ]).toEqual([
        [
            "BAD_REQUEST",
            "VALUE_INVALID",
            `setting 'template' value is invalid: 'invalid option: expected one of "standard"|"vim"'`,
        ],
        ["NOT_FOUND", "SETTING_NOT_FOUND", `setting '${notes.id}/editor.theme' not found`],
        [
            "BAD_REQUEST",
            "PLACEMENT_INVALID",
            "setting value is invalid: a value outside its declared scope must be a recommendation or a requirement",
        ],
    ]);

    // turn the recommendation into a requirement of the space's users
    await apply({
        template: { ...template.reference, value: "vim", mode: "set" },
        editor: { ...editor.reference, value: "vim", mode: "require" },
    });
    const requirement = single(
        await served.database
            .snapshot()
            .read(setting.table)
            .findMany({ where: { name: "editor.mode" } }),
    );
    expect(requirement).toEqual({
        ...written,
        id: editorRow.id,
        createdAt: editorRow.createdAt,
        updatedAt: requirement.updatedAt,
        managerName: "editor",
        managerObject: null,
        name: "editor.mode",
        mode: "require",
        revision: 2,
    });
});

test("check declared values against the release their scope runs", async () => {
    // apply a recommendation of a setting its build declares, recording each build the store opens
    const opened: { readonly packageId: PackageId; readonly version?: string }[] = [];
    await using served = await openSettingStore({ settings: [editor], opened });
    await new Stack({
        database: served.database,
        objects: served.store.objects.filter((type) => type.same(setting)),
        store: served.store,
        as: served.store.principal,
        declarer: () => Caller.of(served.store.principal),
        manager,
        scope: served.scope,
        document: {
            settings: { editor: { ...editor.reference, value: "vim", mode: "recommend" } },
        },
        applied: {},
    }).apply(served.environment.clock.now());

    // read the installed build's release for the edition, then check the write against it
    const placed = single(await served.database.snapshot().read(setting.table).findMany());
    const { packageId } = editor.reference;
    expect([placed.edition, opened]).toEqual([1, [{ packageId }, { packageId }]]);
});

test("stamp declared editions", async () => {
    // apply a value of the editor setting at its first release, then at later ones
    const later = defineSetting(
        { ...editor.definition, group: editorGroup },
        { package: { ...notes, version: "2026.10.0" } },
    );
    const converted = defineSetting(
        { ...editor.definition, group: editorGroup, convert: { 2: Expression.column("value") } },
        { package: { ...notes, version: "2026.10.0" } },
    );
    let declared = [editor];
    await using served = await openSettingStore({ settings: () => declared });
    const apply = async (value: string) => {
        const document = {
            settings: { editor: { ...editor.reference, value, mode: "recommend" } },
        };
        await new Stack({
            database: served.database,
            objects: served.store.objects.filter((type) => type.same(setting)),
            store: served.store,
            as: served.store.principal,
            declarer: () => Caller.of(served.store.principal),
            manager,
            scope: served.scope,
            document,
            applied: document,
        }).apply(served.environment.clock.now());
        const { edition, revision } = single(await served.database.select().from(setting.table));

        return { edition, revision };
    };

    // keep an unchanged value, and stamp the running edition on a changed or converted one
    const first = await apply("vim");
    declared = [later];
    const unchanged = await apply("vim");
    const changed = await apply("standard");
    declared = [editor];
    await apply("vim");
    declared = [converted];
    const conversion = await apply("vim");
    expect([first, unchanged, changed, conversion]).toEqual([
        { edition: 1, revision: 1 },
        { edition: 1, revision: 1 },
        { edition: 1, revision: 2 },
        { edition: 2, revision: 4 },
    ]);
});
