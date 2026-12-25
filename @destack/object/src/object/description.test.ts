import { SYSTEM_TABLES } from "../stack/db.ts";
import { none, principal, relation, through } from "@destack/access";
import { defineIcon } from "@destack/icon/declare";
import { argument, plural, t } from "@destack/locale";
import {
    schema,
    canonicalize,
    Hours,
    nth,
    PlainTime,
    present,
    toJsonSchema,
} from "@destack/schema";
import { ObjectTypeReference } from "@destack/sync";
import { expect, refusal, test } from "@destack/test";
import { field } from "../field/index.ts";
import { defineObject } from "./index.ts";
import { ObjectDescription, ExportIndex } from "./description.ts";
import {
    claimMethods,
    claimTable,
    invitation,
    ObjectType,
    ObjectTypePool,
    nested,
    orderable,
    provisioned,
    relationship,
} from "../index.ts";
import { claim } from "../../tests/fixture/claim.ts";
import { TABLE, declareState } from "@destack/db";
import { textChunk } from "../text/index.ts";
import { space } from "../test/space.ts";
import { installation } from "../test/installed.ts";
import objectPackage from "../package.ts";
import {
    remark,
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
        title: t`${plural(argument("count"), { one: "note", other: "notes" })}`,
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

test("refer to every type a description refers to", () => {
    // refer to notes that live in either of two scopes
    const scopes = ["shelf", "drawer"].map((name) =>
        defineObject({
            name,
            plural: `${name}s`,
            title: t`${plural(argument("count"), { one: name, other: `${name}s` })}`,
            scope: "universe",
            fields: {},
            container: "scope",
            access: { permissions: { read: none() } },
        }),
    );
    const listed = notes(scopes);
    const pin = defineObject({
        name: "pin",
        plural: "pins",
        title: t`${plural(argument("count"), { one: "pin", other: "pins" })}`,
        fields: { note: field.reference(listed) },
        access: { permissions: {} },
    });

    // find the description references the closure lacks
    const types = [pin, ...ObjectType.dependencies([pin])];
    const keys = new Set(types.map((type) => ObjectTypeReference.key(type.typeReference)));
    const missing = types
        .flatMap((type) => ObjectTypePool.of([]).references(ObjectDescription.definition(type)))
        .filter((reference) => !keys.has(ObjectTypeReference.key(reference)));

    expect(missing).toEqual([]);
});

/** Define notes describing a permission they lack, and validate them. */
function misdescribedNotes() {
    defineObject({
        name: "note",
        plural: "notes",
        title: t`${plural(argument("count"), { one: "note", other: "notes" })}`,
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
        title: t`${plural(argument("count"), { one: "card", other: "note cards" })}`,
        fields: { title: field.string(schema.string()) },
        access: {
            permissions: {
                read: relation("owner"),
                manage: relation("owner"),
                archive: relation("owner"),
                comment: relation("owner"),
                publish: relation("owner"),
            },
            descriptions: { publish: t`Publish your notes` },
        },
    });
    const described = ObjectDescription.of(cards);

    // read the standard phrases, a custom permission's own name, and the declared message's source
    expect({
        sources: ["read", "manage", "comment", "archive", "publish"].map(
            (name) => ObjectDescription.describe(described, name).source,
        ),
        id: ObjectDescription.describe(described, "read").id,
    }).toEqual({
        sources: [
            "See note cards",
            "Manage note cards",
            "Comment on note cards",
            "Archive note cards",
            "Publish your notes",
        ],
        id: "permission.card.read",
    });
    expect(misdescribedNotes).toThrow(
        new TypeError("object 'note' describes no permission 'delete'"),
    );
});

/** Boxes a provider provisions. */
const BoxKind = defineKind({ name: "box", provisioned: { spec: schema.object({}) } });

/** A space's box: a resource of the box kind. */
const box = defineObject({
    name: "box",
    plural: "boxes",
    title: t`${plural(argument("count"), { one: "box", other: "boxes" })}`,
    scope: space,
    fields: {},
    traits: [provisioned({ kind: BoxKind })],
});

/** A type with every field builder, method builder and constraint kind. */
const sample = defineObject(
    {
        name: "sample",
        plural: "samples",
        title: t`${plural(argument("count"), { one: "sample", other: "samples" })}`,
        scope: space,
        fields: {
            title: field.string(schema.string().min(1).max(80)),
            slug: field.string().optional(),
            rank: field.integer().default(3),
            exact: field.bigint(),
            ratio: field.number().sensitive(),
            bytes: field.binary(),
            done: field.boolean().guard({ read: "audit", write: "publish" }),
            due: field.time().personal(),
            seenAt: field.time().now(),
            kind: field.enum(["draft", "final"]).guardWrite("publish"),
            meta: field.json(schema.object({ weight: schema.number() })),
            heading: field.message(),
            attachment: field.file({ accept: ["image/*"], size: 1024 }),
            author: field.reference(principal.user).caller().relate("author"),
            member: field.subject(principal.user, principal.installation),
            status: field.state({
                initial: "open",
                final: ["closed"],
                transitions: { close: { from: ["open"], to: "closed", permission: "publish" } },
            }),
            position: field.fractionalIndex(),
            body: field.text(),
            total: field.rollup("count", "notes"),
            largest: field.rollup("max", "notes", { column: "rank", where: { starred: true } }),
            note: field
                .reference(note, { delete: "cascade" })
                .local()
                .inverse("entries")
                .relate("note"),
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
            permissions: ["read", "write", "publish", "audit", "tidy"],
        },
    },
    (method) => ({
        create: method.create({
            fields: ["title", "kind"],
            variants: { kind: { draft: ["rank"], final: [] } },
            input: schema.object({
                note: schema.string().exactOptional(),
                copies: schema.int().positive().default(1),
            }),
            creator: "owner",
        }),
        update: method.update({ fields: ["title"], isPredicted: false }),
        updateMany: method.updateMany({ fields: ["title"], match: ["kind"] }),
        delete: method.delete({ visibility: "package" }),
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
    remark,
    taskVersion,
    taskCopy,
    folder,
    box,
    sample,
];

/** A mark nested in any object, counted on it. */
const mark = defineObject({
    name: "mark",
    plural: "marks",
    title: t`${plural(argument("count"), { one: "mark", other: "marks" })}`,
    scope: space,
    fields: {
        /** The mark's label. */
        label: field.string(),
    },
    access: {
        permissions: { read: through("parent", "read") },
    },
    traits: [nested({ in: "any", add: "mark" })],
});

/** A host the marks attach to. */
const host = defineObject({
    name: "host",
    plural: "hosts",
    title: t`${plural(argument("count"), { one: "host", other: "hosts" })}`,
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
    // declare the type again and describe its copy, as the declared one returns the description given
    const described = ObjectDescription.of(sample);
    const declared = nth(ObjectTypePool.of(TYPES).declare([described]), 0);
    expect(ObjectDescription.of(declared.with({}))).toEqual(described);

    // fill a declared input's default as the written type does
    expect(declared.method("create").input?.parse({})).toEqual({ copies: 1 });

    // read the routes, schemas and tables a manifest and a migration read
    expect([
        readProcedures(declared),
        declareState([...SYSTEM_TABLES, ...declared.tables], "sqlite"),
        declareState([...SYSTEM_TABLES, ...declared.tables], "postgresql"),
    ]).toEqual([
        readProcedures(sample),
        declareState([...SYSTEM_TABLES, ...sample.tables], "sqlite"),
        declareState([...SYSTEM_TABLES, ...sample.tables], "postgresql"),
    ]);
});

test("describe a declared type by its description", () => {
    // take the same description, and describe the type anew once a member changes
    const described = ObjectDescription.of(sample);
    const declared = nth(ObjectTypePool.of(TYPES).declare([described]), 0);
    const changed = ObjectDescription.of(declared.with({}));
    expect([ObjectDescription.of(declared) === described, changed === described]).toEqual([
        true,
        false,
    ]);
});

test("read one host as earlier releases wrote it", () => {
    // describe a type of attachments with its one host alone
    const footnote = defineObject({
        name: "footnote",
        plural: "footnotes",
        title: t`${plural(argument("count"), { one: "footnote", other: "footnotes" })}`,
        scope: space,
        fields: { label: field.string() },
        access: { permissions: { read: through("parent", "read") } },
        on: [{ trait: "authored", by: "read" }],
        traits: [nested({ in: "any", add: "read" })],
    });
    const described = ObjectDescription.of(footnote);
    const [on] = schema.array(schema.jsonObject()).parse(described.definition["on"]);
    const earlier = {
        ...described,
        definition: { ...described.definition, on: present(on, "the host") },
    };

    // declare the same type from either, and describe it as this release does
    const declared = nth(ObjectTypePool.of(TYPES).declare([earlier]), 0);
    expect(ObjectDescription.of(declared.with({}))).toEqual(described);
});

test("describe an attachment without kinds as before kinds", () => {
    // declare a host again whose attachment adds no kinds, as an app built earlier describes it
    const pool = ObjectTypePool.of([...TYPES, mark]);
    const declared = nth(pool.declare([ObjectDescription.of(host)]), 0);

    // expect no kinds to read, and the types it refers to found without them
    expect(
        [host, declared].map((type) => ({
            hasKinds: "kinds" in nth(type.attachments, 0),
            dependencies: type.dependencies.map((each) => each.name),
        })),
    ).toEqual([
        { hasKinds: false, dependencies: ["space", "mark"] },
        { hasKinds: false, dependencies: ["space", "mark"] },
    ]);
});

test("roundtrip write modes", () => {
    // describe a type with a field written once and a stamped field, and declare it again
    const card = defineObject(
        {
            name: "card",
            plural: "cards",
            title: t`${plural(argument("count"), { one: "card", other: "cards" })}`,
            scope: space,
            fields: {
                code: field.reference(note).immutable(),
                title: field.string().labeled(t`title`),
                seen: field.time().optional().readOnly(),
            },
            access: { permissions: ["read", "create", "write"] },
        },
        (method) => ({ create: method.create(), update: method.update() }),
    );
    const declared = nth(ObjectTypePool.of(TYPES).declare([ObjectDescription.of(card)]), 0);

    // take the same inputs and setters as the written type
    expect(readInputs(declared)).toEqual(readInputs(card));
    expect(readInputs(card)).toEqual({
        create: ["code", "title", "labels"],
        update: ["title", "labels"],
        setters: ["card.setTitle"],
    });
});

test("roundtrip hidden fields", () => {
    // describe a type with a hidden field, and declare it again
    const card = defineObject(
        {
            name: "card",
            plural: "cards",
            title: t`${plural(argument("count"), { one: "card", other: "cards" })}`,
            scope: space,
            fields: {
                title: field.string().labeled(t`title`),
                rank: field.integer().default(0).hidden(),
            },
            access: { permissions: ["read", "create", "write"] },
        },
        (method) => ({ create: method.create() }),
    );
    const declared = nth(ObjectTypePool.of(TYPES).declare([ObjectDescription.of(card)]), 0);

    // keep the hidden field hidden, and the labeled one shown
    expect(readShown(declared)).toEqual(readShown(card));
    expect(readShown(card)).toEqual([
        ["title", false, true],
        ["rank", true, false],
    ]);
});

test("roundtrip a field's revision lines", () => {
    // describe a type whose field phrases its changes, and declare it again
    const revisions = { set: t`marked as duplicate of ${argument("after")}` };
    const card = defineObject(
        {
            name: "card",
            plural: "cards",
            title: t`${plural(argument("count"), { one: "card", other: "cards" })}`,
            scope: space,
            fields: {
                duplicateOf: field
                    .reference(box)
                    .optional()
                    .labeled(t`duplicate of`)
                    .labeledRevisions(revisions),
            },
            access: { permissions: ["read", "create", "write"] },
        },
        (method) => ({ create: method.create() }),
    );
    const declared = nth(ObjectTypePool.of(TYPES).declare([ObjectDescription.of(card)]), 0);

    // keep the field's own words
    expect(declared.fields["duplicateOf"]?.revisions).toEqual(revisions);
});

test("roundtrip integer choices", () => {
    // describe a type with an integer chosen from numbers, one drawn by a declared icon
    const bar = defineIcon({ name: "bar", drawing: { body: '<rect width="3" height="9"/>' } });
    const urgent = { title: t`Urgent`, icon: "circle-exclamation-point", color: "red" } as const;
    const flag = defineObject(
        {
            name: "flag",
            plural: "flags",
            title: t`${plural(argument("count"), { one: "flag", other: "flags" })}`,
            scope: space,
            fields: {
                priority: field.integer({ 0: { title: t`None`, icon: bar }, 1: urgent }),
            },
            access: { permissions: ["read"] },
        },
        () => ({}),
    );
    const declared = nth(ObjectTypePool.of(TYPES).declare([ObjectDescription.of(flag)]), 0);

    // take the written choices, each by its number, the declared icon by its reference
    expect(declared.fields["priority"]?.choices).toEqual([
        { value: 0, title: t`None`, icon: { package: bar.package, name: "bar" } },
        { value: 1, ...urgent },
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
                { builder: "guard", arguments: [{ read: "audit", write: "publish" }] },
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
                    arguments: [{ fields: ["title"], isPredicted: false }],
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

test("roundtrip a named schema in two fields", () => {
    // declare hours by weekday and by date, both with the same named time
    const hours = defineObject({
        name: "hours",
        plural: "hours",
        title: t`hours`,
        scope: space,
        fields: {
            weekly: field.json(schema.array(Hours)),
            days: field.json(schema.array(schema.object({ from: PlainTime, to: PlainTime }))),
        },
        access: { permissions: ["write"] },
    });

    // store its description, declare it again and describe that
    const described = ObjectDescription.of(hours);
    const stored = ObjectDescription.parse(JSON.parse(canonicalize(described)));
    const declared = nth(ObjectTypePool.of([space]).declare([stored]), 0);
    expect(ObjectDescription.of(declared.with({}))).toEqual(described);
});

test("encode message fields", () => {
    // read a message and a person's text back from their JSON forms, refusing empty text
    const heading = t`Meet Destack.`;
    const column = sample.table.heading.definition;

    expect({
        decoded: column.fromJson(JSON.parse(JSON.stringify(heading))),
        text: column.fromJson("Meet Destack."),
        isEmpty: column.json.safeParse("").success,
    }).toEqual({
        decoded: { package: note.package.id, id: heading.id, source: "Meet Destack.", values: {} },
        text: "Meet Destack.",
        isEmpty: false,
    });
});

test("roundtrip test types", () => {
    // describe each type, store the descriptions as a build does, with sorted keys, and declare them all again
    const described = TYPES.map((type) => ObjectDescription.of(type));
    const stored = described.map((description) =>
        ObjectDescription.parse(JSON.parse(canonicalize(description))),
    );
    const declared = ObjectTypePool.of([]).declare(stored);
    expect(declared.map((type) => ObjectDescription.of(type.with({})))).toEqual(described);

    // read the routes, schemas and tables a manifest and a migration read
    expect([
        declared.map((type) => readProcedures(type)),
        declareState([...SYSTEM_TABLES, ...declared.flatMap((type) => type.tables)], "sqlite"),
        declareState([...SYSTEM_TABLES, ...declared.flatMap((type) => type.tables)], "postgresql"),
    ]).toEqual([
        TYPES.map((type) => readProcedures(type)),
        declareState([...SYSTEM_TABLES, ...TYPES.flatMap((type) => type.tables)], "sqlite"),
        declareState([...SYSTEM_TABLES, ...TYPES.flatMap((type) => type.tables)], "postgresql"),
    ]);
});

test("describe the package's own types", () => {
    // describe each type the package ships, and store it as a build does
    const descriptions = Object.values(objectPackage.objects).map((type) =>
        ObjectDescription.of(type),
    );
    const roundtrips = descriptions.map((description) =>
        ObjectDescription.parse(JSON.parse(canonicalize(description))),
    );

    // read each description back alike
    expect(roundtrips).toEqual(descriptions);
});

test("declare against each other", () => {
    // describe a host attaching marks, the host first, into a pool that already knows both
    const declared = ObjectTypePool.of([space, mark, host]).declare([
        ObjectDescription.of(host),
        ObjectDescription.of(mark),
    ]);

    // read one complete table state from the declared types alone, the host's mark dependents among them
    expect(
        declareState([...SYSTEM_TABLES, ...declared.flatMap((type) => type.tables)], "sqlite"),
    ).toEqual(declareState([...SYSTEM_TABLES, ...host.tables, ...mark.tables], "sqlite"));
});

test("refuse code declarations", async () => {
    // a method's inverse written as code, and a reference to a type the reader does not know
    const coded = defineObject(
        {
            name: "coded",
            plural: "codeds",
            title: t`${plural(argument("count"), { one: "coded", other: "codeds" })}`,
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
    const referred = ObjectTypeReference.key({ packageId: note.package.id, type: "note" });
    const key = ObjectDescription.key(ObjectDescription.of(sample));
    expect(
        await refusal(() => ObjectTypePool.of([space]).declare([ObjectDescription.of(sample)])),
    ).toEqual([
        "BAD_REQUEST",
        "DECLARATION_INVALID",
        `object type '${key}' is invalid: a description refers to unknown object type '${referred}'`,
    ]);
});

test("roundtrip destructive mutations", () => {
    // describe a type with a mutation that removes for good, and one that asks for nothing
    const asked = { title: t`Wipe`, permission: "write", question: t`Wipe the card?` } as const;
    const card = defineObject(
        {
            name: "card",
            plural: "cards",
            title: t`${plural(argument("count"), { one: "card", other: "cards" })}`,
            scope: space,
            fields: {},
            access: { permissions: ["read", "write"] },
        },
        (method) => ({
            wipe: method.mutation({ ...asked, isDestructive: true }),
            earlier: method.mutation(asked),
        }),
    );
    const declared = nth(ObjectTypePool.of(TYPES).declare([ObjectDescription.of(card)]), 0);

    // read the one of an earlier release, whose question nobody was asked, by its kind
    expect([
        ObjectDescription.of(declared.with({})),
        [card, declared].map((type) => ["wipe", "earlier"].map((name) => type.isDestructive(name))),
    ]).toEqual([
        ObjectDescription.of(card),
        [
            [true, false],
            [true, false],
        ],
    ]);
});

test("refuse a description this engine's types reject", async () => {
    // describe a branch whose ordering declares move
    const branch = defineObject({
        name: "branch",
        plural: "branches",
        title: t`${plural(argument("count"), { one: "branch", other: "branches" })}`,
        scope: space,
        fields: { name: field.string() },
        access: { permissions: ["write"] },
        traits: [nested({ in: "self", optional: true, add: "write", move: "write" }), orderable()],
    });
    const described = ObjectDescription.of(branch);
    const stale = {
        ...described,
        definition: { ...described.definition, orderable: { move: "write" } },
    };

    // refuse it as an invalid declaration
    const key = ObjectDescription.key(described);
    expect(await refusal(() => ObjectTypePool.of([space]).declare([stale]))).toEqual([
        "BAD_REQUEST",
        "DECLARATION_INVALID",
        `object type '${key}' is invalid: object 'branch' nests, so its nesting declares move, not its ordering`,
    ]);
});

test("reference a type by the principal it represents", () => {
    // describe an own type and a principal type
    const own = ObjectDescription.reference(ObjectDescription.of(space));
    const represented = ObjectDescription.reference(ObjectDescription.of(installation));

    // expect each reference
    expect({ own, represented }).toEqual({
        own: space.typeReference,
        represented: principal.installation.typeReference,
    });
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
        isSame: ExportIndex.root().resolve(path) === invitation.methods.create,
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
            title: t`${plural(argument("count"), { one: "handled", other: "handleds" })}`,
            scope: space,
            fields: { title: field.string() },
            access: {
                permissions: ["write"],
            },
        },
        (method) => ({
            update: method.update({ fields: ["title"] }).replace(async (call) => call.target),
        }),
    );

    // refuse describing it, and refuse resolving a path no module exports
    expect(() => ObjectDescription.of(handled)).toThrow(
        new TypeError("'handled.methods.update' has code; declare it with defineHandler"),
    );
    expect(() =>
        ExportIndex.root().resolve({ package: "@destack/object", path: ["nothing"] }),
    ).toThrow("the export @destack/object#nothing");
});

/** Read the names of a type's create and update inputs and of its setters. */
function readInputs(type: ObjectType) {
    return {
        create: type.inputs("create").map((each) => each.name),
        update: type.inputs("update").map((each) => each.name),
        setters: type.setters().map((each) => each.name),
    };
}

/** List a type's procedures as clients read them: each route, and its input as JSON Schema. */
function readProcedures(type: ObjectType) {
    return Object.entries(type.procedures).map(([name, procedure]) => {
        const { route, inputSchema } = procedure["~orpc"];

        return [name, route, inputSchema === undefined ? null : toJsonSchema(inputSchema)];
    });
}

test("report the inputs a method has", () => {
    // ask an update for a field, for what its calls fill, and for a name it lacks
    const names = ["title", "id", "spaceId", "requestId", "revision", "absent"];
    const found = names.filter((name) => note.hasInput("update", name));

    expect([found, note.inputs("update").some(({ name }) => name === "title")]).toEqual([
        ["title"],
        true,
    ]);
});

test("take a named schema's input with its definitions", () => {
    // read the subject a relationship takes, which is a named schema
    const subject = relationship.inputs("create").find((each) => each.name === "subject");

    // take every person as the subject, so a share action runs
    const everyone = { ...principal.user.typeReference, scope: "*", id: "*" };
    expect(subject?.accepts(everyone)).toBe(true);
});

/** Read whether a type's title and rank fields are hidden and shown. */
function readShown(type: ObjectType): (string | boolean)[][] {
    return ["title", "rank"].map((name) => {
        const declared = present(type.fields[name], `the field '${name}'`);

        return [name, declared.isHidden, declared.isShown];
    });
}
