import { principal, relation, through } from "@destack/access";
import { argument, plural, t } from "@destack/locale";
import { schema, canonicalize, nth, toJsonSchema } from "@destack/schema";
import { expect, test } from "@destack/test";
import { field } from "../field/index.ts";
import { defineObject } from "./index.ts";
import { ObjectDescription, ExportIndex } from "./description.ts";
import {
    claimMethods,
    claimTable,
    invitation,
    me,
    ObjectType,
    ObjectTypePool,
    nested,
    presentable,
    provisioned,
} from "../index.ts";
import { claim } from "../../tests/fixture/claim.ts";
import * as objectRoot from "../index.ts";
import * as accessRoot from "@destack/access";
import { Execution } from "../method/execution.ts";
import { TABLE, declareState, now } from "@destack/db";
import { textChunk } from "../text/index.ts";
import { space } from "../test/space.ts";
import {
    comment,
    folder,
    label,
    note,
    task,
    taskCopy,
    taskVersion,
    team,
    user,
} from "../../tests/fixture/schema.ts";
import { defineKind } from "@destack/package";

/** Define a type of notes in some scopes. */
function notes(scope: NonNullable<Parameters<typeof defineObject>[0]["scope"]>) {
    return defineObject({
        name: "note",
        plural: "notes",
        title: t`${plural(argument("count"), { one: "Note", other: "Notes" })}`,
        scope,
        fields: { title: field.string(schema.string()) },
        access: {
            permissions: {},
        },
    });
}

test("report space-stored types", () => {
    expect(
        [
            notes([principal.space]),
            notes([principal.user, principal.space]),
            notes([principal.user]),
            notes([principal.user, principal.device]),
        ].map((type) => ObjectDescription.isInSpace(ObjectDescription.of(type))),
    ).toEqual([true, true, false, false]);
});

/** Define notes describing a permission they lack, and validate them. */
function misdescribedNotes() {
    defineObject({
        name: "note",
        plural: "notes",
        title: t`${plural(argument("count"), { one: "Note", other: "Notes" })}`,
        access: {
            permissions: { read: relation("owner") },
            descriptions: { delete: t`Delete your notes` },
        },
    }).requireValid();
}

test("describe permissions", () => {
    // define note cards whose share permission the type describes itself
    const cards = defineObject({
        name: "card",
        plural: "noteCards",
        title: t`${plural(argument("count"), { one: "Card", other: "Note cards" })}`,
        fields: { title: field.string(schema.string()) },
        access: {
            permissions: {
                read: relation("owner"),
                manage: relation("owner"),
                archive: relation("owner"),
                share: relation("owner"),
            },
            descriptions: { share: t`Share your notes with others` },
        },
    });
    const described = ObjectDescription.of(cards);

    // read the standard verbs, a custom permission's own name, and the declared message's source
    expect({
        sources: ["read", "manage", "archive", "share"].map(
            (name) => ObjectDescription.describe(described, name).source,
        ),
        id: ObjectDescription.describe(described, "read").id,
    }).toEqual({
        sources: [
            "See note cards",
            "Change note cards",
            "Archive note cards",
            "Share your notes with others",
        ],
        id: "permission.card.read",
    });
    expect(misdescribedNotes).toThrow(
        new TypeError("object 'note' describes no permission 'delete'"),
    );
});

test("index root exports", () => {
    // index the roots' namespaces as a reference, then compare every value either index records
    const reference = new ExportIndex({
        "@destack/object": objectRoot,
        "@destack/access": accessRoot,
    });
    const loaded = ExportIndex.loaded();
    const values = Object.values(objectRoot).flatMap((value): unknown[] => {
        const members: unknown[] =
            typeof value === "object" && value !== null ? Object.values(value) : [];

        return [value, ...members];
    });
    const differing = values
        .filter(
            (value) =>
                JSON.stringify(reference.locate(value)) !== JSON.stringify(loaded.locate(value)),
        )
        .map((value) => [reference.locate(value), loaded.locate(value)]);

    // compare the paths of the declarations and tables both find, in any order
    const paths = (found: readonly unknown[]) =>
        found.map((value) => JSON.stringify(reference.locate(value))).toSorted();
    expect({
        differing,
        declarations: paths(loaded.declarations()),
        tables: paths(loaded.tables()),
    }).toEqual({
        differing: [],
        declarations: paths(reference.declarations()),
        tables: paths(reference.tables()),
    });
});

/** Boxes a provider provisions. */
const BoxKind = defineKind({ name: "box", provisioned: { spec: schema.object({}) } });

/** A space's box: a resource of the box kind. */
const box = defineObject({
    name: "box",
    plural: "boxes",
    title: t`${plural(argument("count"), { one: "Box", other: "Boxes" })}`,
    scope: space,
    fields: {},
    traits: [provisioned({ kind: BoxKind })],
});

/** A type with every field builder, method builder and constraint kind. */
const sample = defineObject(
    {
        name: "sample",
        plural: "samples",
        title: t`${plural(argument("count"), { one: "Sample", other: "Samples" })}`,
        scope: space,
        fields: {
            title: field.string(schema.string().min(1).max(80)),
            slug: field.string().optional(),
            rank: field.integer().default(3),
            exact: field.bigint(),
            ratio: field.number().sensitive(),
            bytes: field.binary(),
            done: field.boolean().guard({ read: "audit", write: "edit" }),
            due: field.time().personal(),
            kind: field.enum(["draft", "final"]).guardWrite("edit"),
            meta: field.json(schema.object({ weight: schema.number() })),
            heading: field.message(),
            attachment: field.file({ accept: ["image/*"], size: 1024 }),
            author: field.reference(principal.user).caller().relate("author"),
            member: field.subject(principal.user, principal.installation),
            status: field.state({
                initial: "open",
                final: ["closed"],
                transitions: { close: { from: ["open"], to: "closed", permission: "edit" } },
            }),
            position: field.fractionalIndex(),
            body: field.text(),
            total: field.rollup("count", "notes"),
            largest: field.rollup("max", "notes", { column: "rank", where: { starred: true } }),
            note: field.reference(note, { delete: "cascade" }).local().relate("note"),
            later: field.reference(() => note).relate("later"),
            link: field.reference(),
            elsewhere: field.reference(note, { delete: "keep" }),
        },
        constraints: {
            rank: {
                kind: "check",
                condition: { rank: { gte: 0 }, title: { length: { lte: 80 } } },
            },
            title: {
                kind: "index",
                on: ["title"],
                where: { kind: "draft" },
                nullsNotDistinct: true,
            },
            kindTitle: { kind: "unique", on: ["kind", "title"] },
            note: {
                kind: "foreignKey",
                on: ["note"],
                references: { object: () => note, on: ["id"] },
                onDelete: "cascade",
            },
        },
        access: {
            permissions: ["read", "write", "edit", "audit", "tidy"],
        },
    },
    (method) => ({
        create: method.create("write", {
            fields: ["title", "kind"],
            variants: { kind: { draft: ["rank"], final: [] } },
            input: schema.object({
                note: schema.string().exactOptional(),
                copies: schema.int().positive().default(1),
            }),
            creator: "owner",
        }),
        update: method.update("write", { fields: ["title"], isPredicted: false }),
        updateMany: method.updateMany("write", { fields: ["title"], match: ["kind"] }),
        delete: method.delete("write", { visibility: "package" }),
        count: method.query({
            title: t`Count`,
            permission: "read",
            input: schema.discriminatedUnion("by", [
                schema.object({ by: schema.literal("kind"), kind: schema.string() }),
                schema.object({ by: schema.literal("title"), prefix: schema.string() }),
            ]),
            output: schema.object({ total: schema.int() }),
        }),
        archive: method.mutation({
            title: t`Archive`,
            permission: "write",
            prepared: schema.string(),
            audit: { details: schema.object({ reason: schema.string() }) },
            inverse: "restore",
        }),
        tidy: method.mutation({
            title: t`Tidy`,
            permission: "tidy",
            target: "scope",
            visibility: "package",
        }),
    }),
);

/** The test types, in declaration order. */
const TYPES = [
    space,
    user,
    note,
    label,
    team,
    task,
    comment,
    taskVersion,
    taskCopy,
    folder,
    box,
    sample,
];

/** A mark nested in any object, counted on it. */
const mark = defineObject(
    {
        name: "mark",
        plural: "marks",
        title: t`${plural(argument("count"), { one: "Mark", other: "Marks" })}`,
        scope: space,
        fields: {
            /** The mark's label. */
            label: field.string(),
        },
        access: {
            permissions: { read: through("parent", "read") },
        },
        traits: [nested({ in: "any", add: "mark" })],
    },
    () => ({ update: false }),
);

/** A host the marks attach to. */
const host = defineObject({
    name: "host",
    plural: "hosts",
    title: t`${plural(argument("count"), { one: "Host", other: "Hosts" })}`,
    scope: space,
    fields: {
        /** The number of marks. */
        markCount: field.rollup("count", "marks"),
    },
    attachments: [mark.attach({ by: "mark" })],
    access: {
        permissions: ["read", "mark"],
    },
});
test("roundtrip fields and methods", () => {
    // describe the type, declare it again and describe that
    const described = ObjectDescription.of(sample);
    const declared = nth(ObjectTypePool.of(TYPES).declare([described]), 0);
    expect(ObjectDescription.of(declared)).toEqual(described);

    // fill a declared input's default as the written type does
    expect(declared.method("create").input?.parse({})).toEqual({ copies: 1 });

    // read the routes, schemas and tables a manifest and a migration read
    expect([
        readProcedures(declared),
        declareState(declared.tables, "sqlite"),
        declareState(declared.tables, "postgresql"),
    ]).toEqual([
        readProcedures(sample),
        declareState(sample.tables, "sqlite"),
        declareState(sample.tables, "postgresql"),
    ]);
});

test("describe as written calls", () => {
    // read the calls of a few fields and methods
    const { definition } = ObjectDescription.of(sample);
    const fields = schema.jsonObject().parse(definition["fields"]);
    const methods = schema.jsonObject().parse(definition["methods"]);
    expect([
        fields["title"],
        fields["rank"],
        fields["done"],
        fields["author"],
        fields["later"],
        fields["attachment"],
        fields["heading"],
        methods["update"],
        methods["tidy"],
        ObjectDescription.of(box).definition["provisioned"],
    ]).toEqual([
        {
            $field: [
                {
                    builder: "string",
                    arguments: [
                        {
                            $schema: {
                                $schema: "https://json-schema.org/draft/2020-12/schema",
                                type: "string",
                                minLength: 1,
                                maxLength: 80,
                            },
                        },
                    ],
                },
            ],
        },
        {
            $field: [
                { builder: "integer", arguments: [] },
                { builder: "default", arguments: [3] },
            ],
        },
        {
            $field: [
                { builder: "boolean", arguments: [] },
                { builder: "guard", arguments: [{ read: "audit", write: "edit" }] },
            ],
        },
        {
            $field: [
                { builder: "reference", arguments: [{ $policy: principal.user.typeReference }] },
                { builder: "caller", arguments: [] },
                { builder: "relate", arguments: ["author"] },
            ],
        },
        {
            $field: [
                {
                    builder: "reference",
                    arguments: [{ $lazy: { $object: note.typeReference } }],
                },
                { builder: "relate", arguments: ["later"] },
            ],
        },
        {
            $field: [
                {
                    builder: "file",
                    arguments: [{ accept: ["image/*"], size: 1024 }],
                },
            ],
        },
        { $field: [{ builder: "message", arguments: [] }] },
        {
            $method: [
                {
                    builder: "update",
                    arguments: ["write", { fields: ["title"], isPredicted: false }],
                },
            ],
        },
        {
            $method: [
                {
                    builder: "mutation",
                    arguments: [
                        {
                            // keep the written order of keys beside them, as sorted keys would lose it
                            $order: ["title", "permission", "target", "visibility"],
                            title: { ...t`Tidy`, $order: ["package", "id", "source", "values"] },
                            permission: "tidy",
                            target: "scope",
                            visibility: "package",
                        },
                    ],
                },
            ],
        },
        {
            kind: {
                $kind: {
                    packageId: box.package.id,
                    name: "box",
                    provisioned: {
                        spec: toJsonSchema(BoxKind.provisioned.spec),
                        state: null,
                        management: "internal",
                    },
                },
            },
        },
    ]);
});

test("encode message fields", () => {
    // read a message back from its JSON form, and check plain text against the column
    const heading = t`Meet Destack.`;
    const column = sample.table.heading.definition;

    expect({
        decoded: column.fromJson(JSON.parse(JSON.stringify(heading))),
        isText: column.json.safeParse("Meet Destack.").success,
    }).toEqual({
        decoded: { package: note.package.id, id: heading.id, source: "Meet Destack.", values: {} },
        isText: false,
    });
});

test("roundtrip test types", () => {
    // describe each type, store the descriptions as a build does, with sorted keys, and declare them all again
    const described = TYPES.map((type) => ObjectDescription.of(type));
    const stored = described.map((description) =>
        ObjectDescription.parse(JSON.parse(canonicalize(description))),
    );
    const declared = ObjectTypePool.of([]).declare(stored);
    expect(declared.map((type) => ObjectDescription.of(type))).toEqual(described);

    // read the routes, schemas and tables a manifest and a migration read
    expect([
        declared.map((type) => readProcedures(type)),
        declareState(
            declared.flatMap((type) => type.tables),
            "sqlite",
        ),
        declareState(
            declared.flatMap((type) => type.tables),
            "postgresql",
        ),
    ]).toEqual([
        TYPES.map((type) => readProcedures(type)),
        declareState(
            TYPES.flatMap((type) => type.tables),
            "sqlite",
        ),
        declareState(
            TYPES.flatMap((type) => type.tables),
            "postgresql",
        ),
    ]);
});

test("declare against each other", () => {
    // describe a host attaching marks, the host first, into a pool that already knows both
    const declared = ObjectTypePool.of([space, mark, host]).declare([
        ObjectDescription.of(host),
        ObjectDescription.of(mark),
    ]);

    // read one complete table state from the declared types alone, the host's mark dependents among them
    expect(
        declareState(
            declared.flatMap((type) => type.tables),
            "sqlite",
        ),
    ).toEqual(declareState([...host.tables, ...mark.tables], "sqlite"));
});

test("refuse code declarations", () => {
    // a method's inverse written as code, and a reference to a type the reader does not know
    const coded = defineObject(
        {
            name: "coded",
            plural: "codeds",
            title: t`${plural(argument("count"), { one: "Coded", other: "Codeds" })}`,
            scope: space,
            fields: { title: field.string() },
            access: {
                permissions: ["write"],
            },
        },
        (method) => ({
            rename: method.mutation({ title: t`Rename`, permission: "write", inverse: () => [] }),
        }),
    );
    expect(() => ObjectDescription.of(coded)).toThrow(
        new TypeError(
            "a description cannot store 'coded.methods.rename.mutation[0].inverse': no loaded package exports it",
        ),
    );
    const key = JSON.stringify([note.package.id, "note"]);
    expect(() => ObjectTypePool.of([space]).declare([ObjectDescription.of(sample)])).toThrow(
        new TypeError(`a description refers to unknown object type '${key}'`),
    );
});

test("describe foreign tables", () => {
    // describe the chunk type, which maps the text module's table
    const chunked = textChunk;
    const description = ObjectDescription.of(chunked);
    const declared = ObjectTypePool.of([sample, space]).declare([description]);

    // set the table in the description, and declare the type over the very table
    expect({
        table: schema
            .looseObject({ mapping: schema.looseObject({ table: schema.unknown() }) })
            .parse(description.definition).mapping.table,
        isSameTable: declared[0]?.table === chunked.table,
    }).toEqual({ table: { $table: chunked.table[TABLE].sqlName }, isSameTable: true });
});

test("describe exported code", () => {
    // describe the claims, whose methods and table are object's exports
    const description = ObjectDescription.of(claim);
    const declared = ObjectTypePool.of([]).declare([description]);

    // write the methods as export paths and the table by name, and declare the very methods and table
    const written = schema
        .looseObject({
            mapping: schema.looseObject({ table: schema.unknown() }),
            methods: schema.unknown(),
        })
        .parse(description.definition);
    expect({
        table: written.mapping.table,
        methods: written.methods,
        isSameReserve: declared[0]?.methods["reserve"] === claimMethods.reserve,
        isSameTable: declared[0]?.table === claimTable,
    }).toEqual({
        table: { $table: claimTable[TABLE].sqlName },
        methods: {
            ...Object.fromEntries(
                Object.keys(claimMethods).map((name) => [
                    name,
                    { $export: { package: "@destack/object", path: ["claimMethods", name] } },
                ]),
            ),
            $order: Object.keys(claimMethods),
        },
        isSameReserve: true,
        isSameTable: true,
    });
});

test("describe handled methods", () => {
    // describe object's invitations, whose create method runs object's code
    const written = schema
        .looseObject({ methods: schema.record(schema.string(), schema.unknown()) })
        .parse(ObjectDescription.of(invitation).definition).methods["create"];
    const path = { package: "@destack/object", path: ["invitation", "methods", "create"] };

    // write the method as its path, which resolves to the type's method
    expect({
        written,
        isSame: ExportIndex.loaded().resolve(path) === invitation.methods.create,
    }).toEqual({
        written: { $export: path },
        isSame: true,
    });
});

test("refuse unexported handled methods", () => {
    // declare notes whose update runs code that is no package's export
    const handled = defineObject(
        {
            name: "handled",
            plural: "handleds",
            title: t`${plural(argument("count"), { one: "Handled", other: "Handleds" })}`,
            scope: space,
            fields: { title: field.string() },
            access: {
                permissions: ["write"],
            },
        },
        (method) => ({
            update: Execution.handle(
                method.update("write", { fields: ["title"] }),
                async (call) => call.target,
            ),
        }),
    );

    // refuse describing it, and refuse resolving a path no module exports
    expect(() => ObjectDescription.of(handled)).toThrow(
        new TypeError(
            "'handled.methods.update' has a handler; attach it with .implement({ methods })",
        ),
    );
    expect(() =>
        ExportIndex.loaded().resolve({ package: "@destack/object", path: ["nothing"] }),
    ).toThrow("the export @destack/object#nothing");
});

/** List a type's procedures as clients read them: each route, and its input as JSON Schema. */
function readProcedures(type: ObjectType) {
    return Object.entries(type.procedures).map(([name, procedure]) => {
        const { route, inputSchema } = procedure["~orpc"];

        return [name, route, inputSchema === undefined ? null : toJsonSchema(inputSchema)];
    });
}

test("describe placeholders in views", () => {
    // declare a view of one's own boards due before today, read by its person and its time
    const today = now.start("day");
    const board = defineObject({
        name: "board",
        plural: "boards",
        title: t`${plural(argument("count"), { one: "Board", other: "Boards" })}`,
        scope: space,
        fields: { owner: field.reference(principal.user).caller(), dueAt: field.integer() },
        access: { permissions: { read: relation("owner") } },
        traits: [
            presentable({
                views: [
                    {
                        name: "mine",
                        title: t`Mine`,
                        layout: { kind: "table" },
                        where: { owner: { id: me.id }, dueAt: { lt: today } },
                    },
                ],
            }),
        ],
    });

    // describe it, declare it again, and read the view's condition in JSON form
    const described = ObjectDescription.of(board);
    const declared = nth(ObjectTypePool.of([space]).declare([described]), 0);
    expect({ where: declared.views[0]?.where, again: ObjectDescription.of(declared) }).toEqual({
        where: {
            owner: { id: { placeholder: "me.id" } },
            dueAt: { lt: { placeholder: today.placeholder } },
        },
        again: described,
    });
});
