import { principal, relation } from "@destack/access";
import { Expression } from "@destack/db";
import { argument, plural, t } from "@destack/locale";
import { schema, toJsonSchema } from "@destack/schema";
import { expect, test } from "@destack/test";
import { defineObject, type Field, field, file, type ObjectScope } from "../index.ts";
import { space } from "../test/space.ts";
import { compareObject, describeObjectAccept, describeObject } from "./object.ts";
import { objectSymbols, objectVocabulary } from "./index.ts";
import { task } from "../../tests/fixture/schema.ts";

/** The release under comparison. */
const RELEASE = "2026.9.0";

/** A card type at a release: its title field's name and its conversions. */
const card = (
    title: "title" | "name",
    convert: Readonly<Record<number, Readonly<Record<string, Expression>>>>,
) =>
    defineObject(
        {
            name: "card",
            plural: "cards",
            title: t`${plural(argument("count"), { one: "card", other: "cards" })}`,
            scope: space,
            convert,
            fields: {
                owner: field.reference(principal.user).caller(),
                [title]: field.string(schema.string().min(1)),
            },
            access: {
                permissions: { read: relation("owner"), write: relation("owner") },
            },
        },
        (method) => ({
            create: method.create(),
            update: method.update(),
        }),
    );

/** A login type with a password in a scope. */
const login = (password: Field, scope: ObjectScope = space) =>
    defineObject(
        {
            name: "login",
            plural: "logins",
            title: t`${plural(argument("count"), { one: "login", other: "logins" })}`,
            scope,
            fields: { password },
            access: { permissions: { create: relation("scope") } },
        },
        (method) => ({ create: method.create() }),
    );

/** A release's entry of a card type, its description read back from JSON. */
const entry = (type: ReturnType<typeof card>, version: string) => ({
    description: schema.jsonObject().parse(JSON.parse(JSON.stringify(describeObject(type)))),
    symbol: { package: { ...type.package, version } },
});

/** The step an output breaking earlier readers plans. */
const incompatible = (method: string) => ({
    action: "update",
    detail: "incompatible values: earlier readers stay on their release",
    risk: "backward-incompatible",
    target: `method/${method}/output`,
});

/** Plan a release's steps from the earlier one, else read why no plan reaches it. */
const outcome = (later: ReturnType<typeof card>) => {
    try {
        return compareObject(entry(card("title", {}), "2026.8.0"), entry(later, RELEASE)).steps;
    } catch (error) {
        // read the refusal's message
        if (!(error instanceof Error)) {
            throw new TypeError("comparing types failed with a value that is no error", {
                cause: error,
            });
        }

        return error.message;
    }
};

test("plan method changes", () => {
    // rename the title with a conversion, without one, and change nothing, outputs carrying the new name
    const converted = card("name", { 2: { name: Expression.column("title") } });
    const unconverted = card("name", {});
    const unchanged = card("title", {});

    expect({
        unchanged: outcome(unchanged),
        converted: outcome(converted),
        unconverted: outcome(unconverted),
    }).toEqual({
        unchanged: [],
        converted: [
            {
                action: "convert",
                detail: "convert values to 2026.9.0",
                risk: "fallible",
                target: "method/create/input",
            },
            incompatible("create"),
            {
                action: "convert",
                detail: "convert values to 2026.9.0",
                risk: "fallible",
                target: "method/update/input",
            },
            ...["update", "get", "list", "detach", "attach"].map((method) => incompatible(method)),
        ],
        unconverted:
            "cannot reach the desired state: method/create/input: declare a conversion for 2026.9.0; method/update/input: declare a conversion for 2026.9.0",
    });
});

test("list a task's stored terms", () => {
    const access = "package-01a0c80b-614e-739e-a21a-66fd749e17ca";
    const user = { packageId: access, type: "user" };
    const methods = {
        archive: "custom",
        complete: "transition",
        create: "create",
        export: "custom",
        archiveAll: "custom",
        attach: "custom",
        delete: "delete",
        detach: "custom",
        get: "get",
        list: "list",
        purge: "purge",
        reopen: "transition",
        restore: "restore",
        undo: "undo",
        update: "update",
    };

    // key calls by the kind of each declared and derived method
    expect(objectVocabulary(task)).toEqual({
        task: { table: "destack__object__task" },
        ...Object.fromEntries(
            Object.entries(methods).map(([name, kind]) => [`task/method/${name}`, { kind }]),
        ),
        "task/permission/create": {},
        "task/permission/delete": {},
        "task/permission/list": {},
        "task/permission/manage": {},
        "task/permission/read": {},
        "task/permission/tidy": {},
        "task/permission/write": {},
        "task/relation/editor": { subjects: [user] },
        "task/relation/owner": { subjects: [user] },
        "task/relation/scope": {
            subjects: [
                { packageId: "package-01a0d462-1b26-7401-be27-6258e0a32141", type: "space" },
            ],
        },
        "task/relation/viewer": {
            subjects: [
                user,
                { packageId: access, type: "installation" },
                {
                    packageId: "package-01a0d462-1b26-7401-be27-6258e0a32141",
                    type: "team",
                    relation: "member",
                },
            ],
        },
    });
});

test("list methods as symbols", () => {
    const archive = objectSymbols(task).find((symbol) => symbol.member?.name === "archive");

    expect(archive).toEqual({
        member: {
            kind: "method",
            name: "archive",
            description: task.describeMethods().methods["archive"],
        },
        relationships: [
            { kind: "writes", symbol: { kind: "table", name: "destack__object__task" } },
        ],
    });
});

test("describe callable methods", () => {
    // define a gauge measured by a query and reset by a mutation
    const gauge = defineObject(
        {
            name: "gauge",
            plural: "gauges",
            title: t`${plural(argument("count"), { one: "gauge", other: "gauges" })}`,
            scope: "universe",
            fields: { level: field.number() },
            access: {
                permissions: ["read", "reset"],
            },
        },
        (method) => ({
            measure: method.query({
                title: t`Measure`,
                permission: "read",
                input: schema.object({ unit: schema.enum(["percent", "ratio"]) }),
                output: schema.object({ value: schema.number() }),
            }),
            reset: method.mutation({
                title: t`Reset`,
                permission: "reset",
                output: schema.object({}),
            }),
            tidy: method.mutation({ title: t`Tidy`, permission: "reset", visibility: "package" }),
        }),
    );
    const { methods, schemas } = gauge.describeMethods();
    const { $schema: _schema, ...identifier } = toJsonSchema(gauge.idSchema);

    // describe each method but the package one, a mutation's input without its request
    const call = { target: "object", convert: {} };
    expect({
        names: Object.keys(methods),
        measure: methods["measure"],
        reset: methods["reset"],
        shared: { get: methods["get"]?.output, parts: Object.keys(schemas) },
    }).toEqual({
        names: ["measure", "reset", "get", "list"],
        measure: {
            ...call,
            kind: "custom",
            permission: "read",
            mutates: false,
            route: { method: "POST", path: "/gauges/{id}/measure" },
            input: {
                type: "object",
                properties: {
                    id: identifier,
                    unit: { type: "string", enum: ["percent", "ratio"] },
                },
                required: ["id", "unit"],
                additionalProperties: false,
            },
            output: {
                type: "object",
                properties: { value: { type: "number" } },
                required: ["value"],
                additionalProperties: false,
            },
        },
        reset: {
            ...call,
            kind: "custom",
            permission: "reset",
            mutates: true,
            route: { method: "POST", path: "/gauges/{id}/reset" },
            input: {
                type: "object",
                properties: { id: identifier },
                required: ["id"],
                additionalProperties: false,
            },
            output: { type: "object", properties: {}, additionalProperties: false },
        },
        // share the row get and list answer, and keep the list filter's own parts by name
        shared: {
            get: { $ref: "#/$defs/1" },
            parts: [
                "0",
                "1",
                "2",
                "list.input.__schema0",
                "list.input.__schema1",
                "list.input.__schema2",
            ],
        },
    });
});

test("refuse code in a declaration", () => {
    // attach a handler to the type a package would declare
    const coded = task.implement({ methods: { update: async (_call, next) => next() } });

    expect(() => describeObject(coded)).toThrow(
        "declaration of 'task' is invalid: has code for 'update', which belongs in its handler",
    );
});

test("refuse a required value that a file lacks", () => {
    // refuse it in a space
    expect(() => describeObject(login(field.string().sensitive()))).toThrow(
        "field 'password' of object 'login' is invalid: requires a value, which a file lacks without restore 'all'",
    );

    // accept one that a file has, one without a value, and one outside spaces
    const accepted = [
        login(field.string().sensitive("randomized", { restore: "all" })),
        login(field.string().sensitive().optional()),
        login(field.string().sensitive(), "universe"),
    ];
    expect(accepted.map((type) => describeObject(type).name)).toEqual(["login", "login", "login"]);
});

test("refuse a sensitive member of a field", () => {
    // refuse it in a field that is not sensitive
    const member = schema.object({ code: schema.sensitive(schema.string()) });
    expect(() => describeObject(login(field.json(member)))).toThrow(
        "field 'password' of object 'login' is invalid: has a sensitive member, which requires a sensitive field",
    );

    // accept it in a sensitive one, and personal data
    const personal = schema.object({ name: schema.sensitive(schema.string(), "personal") });
    const accepted = [
        login(field.json(member).sensitive("randomized", { restore: "all" })),
        login(field.json(personal)),
    ];
    expect(accepted.map((type) => describeObject(type).name)).toEqual(["login", "login"]);
});

test("describe the files a type accepts", () => {
    // declare a type with files beside one without
    const report = defineObject(
        {
            name: "report",
            plural: "reports",
            title: t`${plural(argument("count"), { one: "report", other: "reports" })}`,
            scope: space,
            fields: { title: field.string(schema.string().min(1)) },
            attachments: [file.attach({ by: "write" })],
            access: { permissions: { read: relation("owner"), write: relation("owner") } },
        },
        (method) => ({ create: method.create({ title: t`New report` }) }),
    );

    expect([describeObjectAccept(report), describeObjectAccept(card("title", {}))]).toEqual([
        [{ packageId: report.package.id, name: "report", accept: ["*/*"] }],
        [],
    ]);
});
