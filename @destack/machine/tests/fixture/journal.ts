import { Role, principal } from "@destack/access";
import { Table, TABLE } from "@destack/db";
import { t } from "@destack/locale";
import {
    comment,
    customizable,
    defineObject,
    definePackage,
    field,
    nested,
    numbered,
    preview,
    RICH_TEXT,
    searchable,
    shareable,
    tagging,
    templated,
    tracked,
    trashable,
} from "@destack/object";
import { ObjectFileClient } from "@destack/object/client";
import objectPackage from "@destack/object/package";
import { defineServer } from "@destack/object/server";
import { testBuild, testIdentity } from "@destack/object/test";
import { PackageVersion } from "@destack/package";
import registryPackage from "@destack/registry/package";
import { Identifier, present, schema } from "@destack/schema";
import settingPackage from "@destack/setting/package";
import { testHost } from "@destack/test/host";
import vaultPackage from "@destack/vault/package";
import type { TestPackage } from "../../src/test/package.ts";
import type { TestSpace } from "../../src/test/space.ts";

/** The package of the notes. */
const JOURNAL = PackageVersion.parse({
    id: "package-01996ab0-0000-7000-8000-0000000000cc",
    name: "@example/journal",
    version: "2026.10.0",
});

/** Notes with every kind of content. */
const note = defineObject(
    {
        name: "note",
        plural: "notes",
        title: t`Note`,
        scope: [principal.space],
        fields: {
            title: field.string().labeled(t.context("label")`title`),
            body: field.text(RICH_TEXT).labeled(t.context("label")`body`),
            cover: field
                .file()
                .optional()
                .labeled(t.context("label")`cover`),
        },
        attachments: [
            comment.attach({ by: "comment" }),
            preview.attach({ by: "write" }),
            tagging.attach({ by: "write" }),
            objectPackage.objects.file.attach({ by: "write" }),
        ],
        traits: [
            nested({ in: "self", optional: true, delete: "trash", add: "write", move: "write" }),
            customizable(),
            numbered({ prefix: "#" }),
            searchable({ text: ["title", "body"] }),
            shareable({}),
            templated({ by: "manage" }),
            tracked({ by: "read" }),
            trashable({ within: { days: 30 }, by: "manage" }),
        ],
    },
    (method) => ({
        create: method.create({ permission: "write" }),
        update: method.update({ permission: "write" }),
    }),
    { package: JOURNAL },
);

/** An app with notes. */
const journal = definePackage({ ...testIdentity, objects: [note] }, { package: JOURNAL });

/** The app as a space installs it. */
export const JOURNAL_PACKAGE: TestPackage = {
    handle: journal,
    build: await testBuild(journal, testHost().crypto),
    server: defineServer(journal, {}),
    connectors: [],
    providers: [],
};

/** Find a table of the object package that belongs to no type. */
function tableOf(name: string): Table {
    return present(
        objectPackage.tables.find((table) => table[TABLE].sqlName === name),
        name,
    );
}

/** Write an object of each type a person can fill, as the owner of a space. */
export async function fill(fixture: TestSpace): Promise<void> {
    // write a note with a cover, and change it once
    const { id: scope, environment } = fixture;
    const owner = fixture.as(fixture.owner.subject);
    const objects = owner.client(objectPackage);
    const notes = owner.client(journal);
    const { url, fetch } = owner.endpoint(journal);
    const files = new ObjectFileClient({ url: schema.string().parse(url), fetch, environment });
    const picture = { name: "cover.webp", type: "image/webp" };
    const cover = await files.upload(new Blob(["cover"]), picture).done;
    const body = [{ text: "Pack the tent" }];
    const { id } = await notes.note.create({ scope, title: "Plans", body, cover });
    await notes.note.update({ scope, id, title: "Trips" });
    const at = note.reference(scope, id);

    // write what hangs on the note
    const named = await objects.tag.create({ scope, name: "Travel" });
    await objects.tagging.create({ scope, parent: at, tag: { id: named.id } });
    const question = [{ text: "Is this safe?" }];
    const said = await objects.comment.create({ scope, parent: at, body: question });
    const parent = comment.reference(scope, said.id);
    await objects.reaction.create({ scope, parent, emoji: "👍" });
    await objects.file.create({ scope, parent: at, name: "Cover", content: cover });
    await objects.preview.create({ scope, parent: at, light: cover, dark: cover });
    await objects.receipt.create({ scope, object: at });
    await objects.favorite.create({ scope, object: at });
    await objects.review.create({ scope, object: at, rating: 4, text: "Good" });
    await notes.note.saveTemplate({ scope, id, title: "Trip plan" });

    // write what belongs to the space
    await objects.availability.set({ scope, kind: "busy" });
    await objects.role.create({ scope, name: "Editor", permissions: [note.permission("read")] });
    await objects.property.create({
        scope,
        of: note.typeReference,
        key: "customer",
        name: "Customer",
        field: [{ builder: "string", arguments: [] }],
    });
    await objects.layout.create({
        scope,
        of: note.typeReference,
        name: "all",
        title: "All",
        layout: { display: { kind: "list" } },
    });

    // write a note that refers to the first one and to a person
    await notes.note.create({
        scope,
        title: "Overview",
        body: [
            { node: { type: "paragraph", value: null, depth: 0 } },
            { text: "See " },
            { node: { type: "mention", value: fixture.owner.subject } },
            {
                node: {
                    type: "embed",
                    value: { object: at, layout: null, width: null, align: "start" },
                    depth: 0,
                },
            },
        ],
    });

    // propose a note on a branch, and request access and the merge
    const { branch } = objectPackage.objects;
    const drafts = await objects.branch.create({ scope, title: "Drafts" });
    const call = note.call("create", { scope, title: "Later", body: [] });
    await objects.branch.push({ scope, id: drafts.id, calls: [call] });
    await objects.accessRequest.create({ scope, object: at, role: Role.VIEWER });
    await objects.grantRequest.create({
        scope,
        parent: branch.reference(scope, drafts.id),
        delegate: fixture.owner.subject,
        permissions: [{ permission: branch.permission("merge"), scope, objectId: drafts.id }],
        reason: t`Merge the drafts`,
    });

    // write rows that only the platform writes
    const now = environment.clock.now();
    const stamps = { scope, createdAt: now, updatedAt: now };
    const written = Identifier.create("repository", environment);
    await fixture.database.transaction(async (transaction) => {
        await transaction.insert(tableOf("destack__object__former_key")).values({
            scope,
            packageId: JOURNAL.id,
            type: note.name,
            key: "plan",
            objectId: id,
        });
        await transaction.insert(tableOf("destack__object__merge_change")).values({
            scope,
            duplicateId: id,
            position: 0,
            mergedId: id,
            packageId: JOURNAL.id,
            type: note.name,
            objectId: id,
            field: "title",
            before: "Plan",
            after: "Plans",
            edits: [],
        });
        for (const [table, row] of [
            [
                settingPackage.objects.setting.table,
                {
                    ...stamps,
                    id: Identifier.create("setting", environment),
                    packageId: JOURNAL.id,
                    name: "view",
                    mode: "set",
                    value: { note: id },
                    edition: 1,
                },
            ],
            [
                registryPackage.objects.repository.table,
                {
                    ...stamps,
                    id: written,
                    account: fixture.accountReference,
                    name: "site",
                    hosting: "git",
                    remote: "https://git.example/site.git",
                    authentication: "anonymous",
                },
            ],
            [
                registryPackage.objects.reference.table,
                {
                    ...stamps,
                    id: Identifier.create("reference", environment),
                    parent: { id: written },
                    name: "refs/heads/main",
                    object: "a".repeat(40),
                    observedAt: now,
                },
            ],
        ] as const) {
            await transaction
                .insert(table)
                .values(Table.completeRow(table, Table.values(table, row)));
        }
    });

    // write a secret in the space's vault
    const [vault] = await fixture.database.select().from(vaultPackage.objects.vault.table);
    const { secret, version } = owner.client(vaultPackage);
    const token = await secret.create({
        scope,
        parent: { id: present(vault, "the vault").id },
        name: "token",
    });
    await version.create({
        scope,
        parent: { id: token.id },
        value: { encoding: "text", value: "hidden" },
    });
    await secret.update({ scope, id: token.id, currentVersion: 1 });
}
