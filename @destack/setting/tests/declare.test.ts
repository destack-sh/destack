import { Caller } from "@destack/access";
import { ObjectReference } from "@destack/sync";
import { expect, refusal, single, test } from "@destack/test";
import { asc, eq } from "@destack/db";
import { Stack } from "@destack/object/server";
import { Expression } from "@destack/db";
import { nth, schema, type JsonObject } from "@destack/schema";

import { defineSetting } from "../src/declare/index.ts";
import { setting } from "../src/object/index.ts";
import type { PackageId } from "@destack/package";
import { editor, notes } from "./fixture/setting/index.ts";
import { openSettings } from "./fixture/store.ts";

/** A space-wide template the space's stack selects. */
const template = defineSetting(
    { ...editor.definition, name: "template", scope: "space", overrides: ["installation"] },
    { package: notes },
);

/** The stack applying the values. */
const manager = {
    installationId: schema
        .identifier("installation")
        .parse("installation-01996ab0-0000-7000-8000-000000000001"),
    packageId: schema.identifier("package").parse("package-01996ab0-0000-7000-8000-000000000002"),
};

test("set, recommend and require declared values in the space and refuse undeclared or misplaced ones", async () => {
    // serve the space's settings, checked against the build declaring them
    await using served = await openSettings({ settings: [editor, template] });
    const spaceId = served.scope;
    const objects = served.store.objects.filter((type) => type.same(setting));
    let applied: JsonObject = {};
    const apply = async (settings: JsonObject) => {
        // apply the settings against the ones applied last
        const document = { settings };
        const plan = await new Stack({
            database: served.database,
            isHome: false,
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
        .select()
        .from(setting.table)
        .orderBy(asc(setting.table.name));
    const written = {
        ...ObjectReference.columns("createdBy", served.store.principal),
        ...ObjectReference.columns("updatedBy", served.store.principal),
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
        release: "2026.9.0",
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
            name: "editor.mode",
            mode: "recommend",
        },
        {
            ...written,
            id: templateRow.id,
            createdAt: templateRow.createdAt,
            updatedAt: templateRow.updatedAt,
            managerName: "template",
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
            .select()
            .from(setting.table)
            .where(eq(setting.table.name, "editor.mode")),
    );
    expect(requirement).toEqual({
        ...written,
        id: editorRow.id,
        createdAt: editorRow.createdAt,
        updatedAt: requirement.updatedAt,
        managerName: "editor",
        name: "editor.mode",
        mode: "require",
        revision: 2,
    });
});

test("stamp a declared value with the release of the build declaring its setting, then check it at that release", async () => {
    // apply a recommendation of a setting its build declares, recording each build the store opens
    const opened: { readonly packageId: PackageId; readonly version?: string }[] = [];
    await using served = await openSettings({ settings: [editor], opened });
    await new Stack({
        database: served.database,
        isHome: false,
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

    // stamp the value with the installed build's release, then check the write against that release
    const placed = single(await served.database.select().from(setting.table));
    const { packageId } = editor.reference;
    expect([placed.release, opened]).toEqual([
        editor.package.version,
        [{ packageId }, { packageId, version: editor.package.version }],
    ]);
});

test("keep the release of an unchanged declared value across later releases without a conversion, and stamp a changed or converted one anew", async () => {
    // apply a value of the editor setting at its first release, then at later ones
    const later = defineSetting(editor.definition, { package: { ...notes, version: "2026.10.0" } });
    const converted = defineSetting(
        { ...editor.definition, convert: { 2: Expression.column("value") } },
        { package: { ...notes, version: "2026.10.0" } },
    );
    let declared = [editor];
    await using served = await openSettings({ settings: () => declared });
    const apply = async (value: string) => {
        const document = {
            settings: { editor: { ...editor.reference, value, mode: "recommend" } },
        };
        await new Stack({
            database: served.database,
            isHome: false,
            objects: served.store.objects.filter((type) => type.same(setting)),
            store: served.store,
            as: served.store.principal,
            declarer: () => Caller.of(served.store.principal),
            manager,
            scope: served.scope,
            document,
            applied: document,
        }).apply(served.environment.clock.now());
        const { release, edition, revision } = single(
            await served.database.select().from(setting.table),
        );

        return { release, edition, revision };
    };

    // keep an unchanged value readable by the earlier release, and stamp a changed or converted one
    const first = await apply("vim");
    declared = [later];
    const unchanged = await apply("vim");
    const changed = await apply("standard");
    declared = [editor];
    await apply("vim");
    declared = [converted];
    const conversion = await apply("vim");
    expect([first, unchanged, changed, conversion]).toEqual([
        { release: "2026.9.0", edition: 1, revision: 1 },
        { release: "2026.9.0", edition: 1, revision: 1 },
        { release: "2026.10.0", edition: 1, revision: 2 },
        { release: "2026.10.0", edition: 2, revision: 4 },
    ]);
});
