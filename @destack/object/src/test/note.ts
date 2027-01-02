import { presentable } from "../trait/presentable.ts";
import { searchable } from "../trait/searchable.ts";
import { testIdentity } from "./index.ts";
import { schema } from "@destack/schema";
import { defineDatabase } from "@destack/db";
import { defineScenario } from "@destack/scenario";
import { PackageVersion } from "@destack/package";
import {
    addressable,
    archivable,
    defineObject,
    definePackage,
    field,
    nested,
    trashable,
    shareable,
    tablesOf,
} from "../index.ts";
import { space } from "./space.ts";
import { relation, through } from "@destack/access";
import objectPackage from "../package.ts";
import { argument, plural, t } from "@destack/locale";

/** The notes package the fixture spaces serve beside the object package. */
const NOTES = PackageVersion.parse({
    id: "package-01996ab0-0000-7000-8000-0000000000a7",
    name: "@example/notes",
    version: "2026.9.0",
});

/** A collection of notes, shared with everyone who works on them, archived once done. */
export const notebook = defineObject(
    {
        name: "notebook",
        plural: "notebooks",
        title: t`${plural(argument("count"), { one: "notebook", other: "notebooks" })}`,
        scope: space,
        fields: {
            name: field.string(schema.string().min(1).max(200)).labeled(t.context("label")`name`),
            noteCount: field
                .rollup("count", "notes", { where: { deletedAt: { isNull: true } } })
                .hidden(),
        },
        traits: [
            shareable({}),
            archivable({ by: "manage" }),
            presentable({ title: "name" }),
            searchable({ text: ["name"] }),
        ],
    },
    (method) => ({
        create: method.create({ permission: "manage" }),
        update: method.update({ permission: "manage" }),
        delete: method.delete({ permission: "manage" }),
    }),
    { package: NOTES },
);

/** A plain-text note, private to its owner until shared. */
export const note = defineObject(
    {
        name: "note",
        plural: "notes",
        title: t`${plural(argument("count"), { one: "note", other: "notes" })}`,
        scope: space,
        fields: {
            title: field
                .string(schema.string().max(500))
                .default("")
                .labeled(t.context("label")`title`),
            text: field.string(schema.string().max(100_000)).default(""),
            starred: field.boolean().default(false),
            words: field.integer().default(0),
        },
        traits: [
            nested({
                in: notebook,
                delete: "cascade",
                optional: true,
                add: "write",
                move: "manage",
            }),
            trashable({ by: "manage" }),
            shareable({}),
        ],
    },
    (method) => ({ create: method.create(), update: method.update() }),
    { package: NOTES },
);

/** An edit of a note, recorded once as an event and readable by its editor. */
export const edit = defineObject(
    {
        name: "edit",
        plural: "edits",
        title: t`${plural(argument("count"), { one: "edit", other: "edits" })}`,
        scope: space,
        storage: {
            kind: "events",
            flush: { maxAge: { hours: 1 }, maxRows: 1000 },
            retention: { days: 30 },
            delivery: "at-most-once",
        },
        fields: {
            /** The principal who edited the note. */
            editor: field.subject().caller(),
            /** The note edited. */
            note: field.reference(note),
            /** The note's title after the edit. */
            title: field.string(),
            /** Nothing beyond the keys. */
            data: field.json(schema.object({})),
        },
        access: {
            permissions: { read: relation("editor"), create: relation("editor") },
            reserved: ["read", "create"],
        },
    },
    (method) => ({
        list: method.list(),
        record: method.create({ fields: ["note", "title", "data"] }),
    }),
    { package: NOTES },
);

/** A reader of the notes, found by an email address. */
export const reader = defineObject(
    {
        name: "reader",
        plural: "readers",
        title: t`${plural(argument("count"), { one: "reader", other: "readers" })}`,
        scope: space,
        fields: { email: field.string() },
        constraints: { email: { kind: "unique", on: ["scope", "email"] } },
        access: { permissions: { read: through("scope", "read") } },
        traits: [addressable({ key: "email" })],
    },
    (method) => ({ list: method.list() }),
    { package: NOTES },
);

/** Notebooks and notes, with their sharing, trash and sync. */
export const notesPackage = definePackage(
    {
        ...testIdentity,
        objects: [notebook, note, edit, reader],
    },
    { package: NOTES },
);

/** The database of one space's notebooks and notes. */
export const notesDatabase = defineDatabase({
    name: "main",
    ...tablesOf({
        packages: [objectPackage, notesPackage],
        follows: [],
        tables: [],
    }),
});

/** The notes package served on its own, as object scenarios are given it. */
export const notesExample = defineScenario({
    of: notesPackage,
    name: "notes",
    render: () => notesPackage,
});
