import { principal, through } from "@destack/access";
import { argument, plural, t } from "@destack/locale";
import { JsonValue, present, schema } from "@destack/schema";
import { ObjectReference } from "@destack/sync";
import { Template } from "../declare/template.ts";
import { ObjectError } from "../error/error.ts";
import { field } from "../field/field.ts";
import type { MethodCall } from "../method/call.ts";
import { defineObject } from "../object/object.ts";
import { presentable, searchable } from "../trait/index.ts";

/** The longest template title, as long as a short phrase such as Weekly review. */
const TITLE_LENGTH = 100;

/** The input of saving an object as a template. */
const SaveInput = schema.object({
    /** The object to save. */
    object: ObjectReference,
    /** What people pick the template by. */
    title: schema.string().min(1).max(TITLE_LENGTH),
    /** The fields each use computes, as an input with variables. */
    values: schema.record(schema.string(), schema.json()).exactOptional(),
});

/** The input of using a template. */
const UseInput = schema.object({
    /** The values of the template's variables, by name. */
    values: schema.record(schema.string(), schema.json()).exactOptional(),
});

/** A saved object people create copies of, such as a bug report with its checklist. */
export const template = defineObject(
    {
        name: "template",
        plural: "templates",
        title: t`${plural(argument("count"), { one: "Template", other: "Templates" })}`,
        scope: [principal.space],
        fields: {
            /** What people pick the template by. */
            title: field
                .string(schema.string().min(1).max(TITLE_LENGTH))
                .labeled(t.context("label")`Title`),
            /** The object each use copies, which belongs to the template. */
            root: field.reference().immutable(),
            /** The fields each use computes, as an input with variables. */
            values: field.json(schema.record(schema.string(), schema.json())),
        },
        access: {
            permissions: { read: through("scope", "read"), write: through("scope", "write") },
        },
        traits: [presentable({ icon: true }), searchable({ text: ["title"], sort: ["title"] })],
    },
    (method) => ({
        save: method.mutation({
            title: t.context("action")`Save as template`,
            permission: "write",
            target: "scope",
            isPredicted: false,
            input: SaveInput,
            output: ObjectReference,
        }),
        use: method.mutation({
            title: t.context("action")`Use template`,
            permission: "read",
            isPredicted: false,
            input: UseInput,
            output: ObjectReference,
        }),
        create: method.create({ visibility: "package" }),
        update: method.update({ fields: ["title", "values"] }),
        delete: method.delete(),
    }),
).implement({ methods: { save: (call) => save(call), use: (call) => use(call) } });

/** Save a copy of an object as a new template's root. */
async function save(call: MethodCall): Promise<ObjectReference> {
    // read the object as the caller copies it
    const input = SaveInput.parse(call.input);
    const { type, row } = await source(call, input.object);

    // copy it into the new template, then write the template over the copy
    const templateId = schema.identifier("template").parse(await call.generateId(template));
    const root = await call.copy(type, row, { templateId });
    const reference = type.reference(call.scope, schema.string().parse(root["id"]));
    await call.insert(template, {
        id: templateId,
        title: input.title,
        root: reference,
        values: input.values ?? {},
    });

    return template.reference(call.scope, templateId);
}

/** Create a live copy of a template's root, its values bound for the caller. */
async function use(call: MethodCall): Promise<ObjectReference> {
    // read the root as the caller copies it
    const input = UseInput.parse(call.input);
    const target = present(call.target, "the template");
    const { type, row } = await source(call, ObjectReference.parse(target["root"]));

    // bind the template's values, then copy the root over them
    const values = new Template(JsonValue.object(target["values"])).bind({
        values: input.values ?? {},
        rows: new Map(),
        context: call.action,
    });
    const copy = await call.copy(type, row, values);

    return type.reference(call.scope, schema.string().parse(copy["id"]));
}

/** Read the object of a reference as its copy method does, if its type is templated. */
async function source(call: MethodCall, reference: ObjectReference) {
    // find the served type, refusing one without templates
    const type = call.objects.find((each) => each.policy.is(reference));
    if (type === undefined || type.lifecycle.templated === undefined) {
        throw ObjectError.of(
            "TEMPLATE_INVALID",
            `template object ${reference.type} is invalid: its type must be templated`,
        );
    }

    // read it under the caller's permission on the copy method
    const copy = call.with({ object: type, name: "copy", method: type.method("copy") });
    const row = await copy.authorization.read(copy, reference.id);

    return { type, row };
}
