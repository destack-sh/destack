import { present, schema } from "@destack/schema";
import { ObjectError } from "../error/error.ts";

import { Step } from "../method/step.ts";
import type { TextField } from "../field/field.ts";
import { defineMethod, Method, type MethodConfiguration } from "../method/method.ts";
import type { MethodCall } from "../method/call.ts";
import { type Procedure, type ReplayFields, type TargetFields } from "../method/procedure.ts";
import type { ObjectType, TextFieldName } from "../object/object.ts";
import {
    TEXT_SPANS,
    TextElement,
    TextEdit,
    TextReplacement,
    TextSpan,
    TextType,
} from "../sequence/index.ts";
import {
    intersection,
    OWN_OBJECT,
    permission,
    PRESENT,
    relationship,
    resource,
    through,
    union,
} from "@destack/access";
import { Chunk, Containment, Undo } from "../text/chunk.ts";
import { TEXT_READ, textChunkPolicy, textNodePolicy } from "../text/policy.ts";
import { textChunkTable, textNodeTable } from "../text/table.ts";
import { MEMBERS_CAPABILITY, type TraitBehavior } from "./trait.ts";
import { ObjectGuard } from "../object/guard.ts";

import { type Message, t } from "@destack/locale";

/** The text fields of an object and the permission editing them. */
export interface TextDefinition {
    /** The text fields, by name. */
    readonly fields: readonly [string, ...string[]];
    /** The permission edits need. */
    readonly permission: string | undefined;
    /** The permission reading the object, which checking its text needs. */
    readonly reading: string | undefined;
    /** The permission reading each text field, by name. */
    readonly reads: Readonly<Record<string, string>>;
    /** Whether a text field takes mentions. */
    readonly isMentioning: boolean;
}

/** The method editing an object's text fields. */
export type TextMethodMap<Fields> = {
    [Property in keyof Fields]: Fields[Property] extends TextField ? Property : never;
}[keyof Fields] extends never
    ? {}
    : {
          readonly edit: Method<{
              kind: "edit";
              permission: string;
              output: typeof Undo;
              mutates: true;
          }>;
          readonly replace: Method<{
              kind: "replace";
              permission: string;
              output: typeof Undo;
              mutates: true;
          }>;
          readonly splice: Method<{
              kind: "splice";
              permission: string;
              output: typeof Undo;
              mutates: true;
          }>;
          readonly contains: Method<{
              kind: "contains";
              permission: string;
              output: typeof Containment;
              mutates: false;
          }>;
      };

/** The procedures of the edit and contains methods. */
export type TextProcedures<Object extends ObjectType> = {
    edit: Procedure<
        schema.Object<
            TargetFields<Object> &
                ReplayFields<Object> & {
                    field: schema.Schema<
                        TextFieldName<Object["fields"]>,
                        TextFieldName<Object["fields"]>
                    >;
                    edits: schema.Schema<TextEdit[], readonly TextEdit[]>;
                }
        >,
        typeof Undo
    >;
    replace: Procedure<
        schema.Object<
            TargetFields<Object> &
                ReplayFields<Object> & {
                    field: schema.Schema<
                        TextFieldName<Object["fields"]>,
                        TextFieldName<Object["fields"]>
                    >;
                    text: schema.Schema<TextSpan[], readonly TextSpan[]>;
                    run: schema.Schema<string, string>;
                }
        >,
        typeof Undo
    >;
    splice: Procedure<
        schema.Object<
            TargetFields<Object> &
                ReplayFields<Object> & {
                    field: schema.Schema<
                        TextFieldName<Object["fields"]>,
                        TextFieldName<Object["fields"]>
                    >;
                    replacements: schema.Schema<TextReplacement[], readonly TextReplacement[]>;
                    run: schema.Schema<string, string>;
                }
        >,
        typeof Undo
    >;
    contains: Procedure<
        schema.Object<
            TargetFields<Object> & {
                field: schema.Schema<
                    TextFieldName<Object["fields"]>,
                    TextFieldName<Object["fields"]>
                >;
                elements: schema.Schema<TextElement[], readonly TextElement[]>;
            }
        >,
        typeof Containment
    >;
};

/** Text fields stored in chunks, written at creation and by edits after. */
export const text: TraitBehavior<TextDefinition> = {
    options: (definition) => {
        // collect the text fields and the update and reading permissions
        const texts = Object.entries(definition.fields ?? {}).filter(
            ([, declared]) => declared.type === "text",
        );
        const [first, ...others] = texts.map(([name]) => name);
        const { methods = {} } = definition;
        const update = Object.values(methods).find(({ kind }) => kind === "update")?.permission;

        // read each field at its own permission, as its type's guard decides
        const fields = first === undefined ? [] : [first, ...others];
        const reads = Object.fromEntries(
            fields.flatMap((name) => {
                const read = ObjectGuard.field(definition, methods, name);

                return read === undefined ? [] : [[name, read]];
            }),
        );

        return first === undefined
            ? undefined
            : {
                  fields: [first, ...others],
                  permission: update,
                  reading: ObjectGuard.reading(methods),
                  reads,
                  isMentioning: texts.some(
                      ([, declared]) =>
                          declared.textSchema?.nodes.has(TextType.mention.name) === true,
                  ),
              };
    },
    // ask for mentions where a text field takes them
    capabilities: (options) =>
        options.isMentioning
            ? [
                  {
                      name: "mentions",
                      reason: t`Find and show who and what you mention`,
                      on: "install",
                      grants: {
                          user: {
                              space: [
                                  PRESENT,
                                  {
                                      permission: relationship.permission("read"),
                                      where: OWN_OBJECT,
                                  },
                              ],
                          },
                      },
                  },
                  MEMBERS_CAPABILITY,
              ]
            : [],
    columns: () => ({}),
    constraints: () => [],
    // delete chunks and nodes with their owner
    table: (_options, object) => ({
        dependents: [textChunkTable, textNodeTable].map((table) => ({
            from: () => table,
            key: "parentId",
            where: { parentPackageId: object.packageId, parentType: object.name },
            onDelete: "cascade" as const,
        })),
    }),
    policy: (options, object, permissions) => {
        // derive the text permission from the reading one
        if (permissions.includes(TEXT_READ)) {
            throw new TypeError(
                `object ${object.name} cannot declare permission '${TEXT_READ}': its text fields derive it`,
            );
        }

        // join the text types' parent relations, reading each field's rows at its permission
        const terms = Object.entries(options.reads).map(([field, granted]) =>
            intersection(
                resource({
                    "parent-package": object.packageId,
                    "parent-type": object.name,
                    field,
                }),
                through("parent", granted),
            ),
        );
        const contributes = [textChunkPolicy, textNodePolicy].map((policy) => ({
            policy,
            relation: "parent",
            ...(terms.length === 0 ? {} : { permissions: { read: union(...terms) } }),
        }));

        return options.reading === undefined
            ? { contributes }
            : { permissions: { [TEXT_READ]: permission(options.reading) }, contributes };
    },
    methods: (options): Record<string, Method> =>
        options.permission === undefined
            ? {}
            : {
                  edit: Text.edit(options.permission, options.fields),
                  replace: Text.replace(options.permission, options.fields),
                  splice: Text.splice(options.permission, options.fields),
                  contains: Text.contains(options.fields),
              },
    validate: (options, object) => {
        // require durable objects with an update permission
        if (object.storage === "ephemeral") {
            throw new TypeError(`ephemeral object ${object.name} has no text`);
        } else if (options.permission === undefined) {
            throw new TypeError(`object ${object.name} has text but no update method to edit it`);
        } else if (options.reading === undefined) {
            throw new TypeError(
                `object ${object.name} has text but no get or list method to read it`,
            );
        }

        // refuse a sensitive text, whose chunks nothing encrypts
        const sensitive = options.fields.find((name) => object.fields[name]?.isSensitive === true);
        if (sensitive !== undefined) {
            throw new TypeError(
                `object ${object.name} is invalid: text '${sensitive}' cannot be sensitive`,
            );
        }

        // refuse methods writing text fields, other than creations
        for (const [name, declared] of Object.entries(object.methods)) {
            const written = declared.fields?.find((field) => options.fields.includes(field));
            if (written !== undefined && declared.kind !== "create") {
                throw new TypeError(
                    `method '${name}' of ${object.name} cannot write text field ${written}: only creations and edit write it`,
                );
            }
        }
    },
};

/** The methods of text fields: editing them and checking what they contain. */
export const Text = {
    /** Edit one text field of an object by an editor's edits. */
    edit(
        required: string,
        fields: readonly [string, ...string[]],
    ): Method<{ kind: "edit"; permission: string; output: typeof Undo; mutates: true }> {
        const input = { edits: schema.array(TextEdit).min(1) };

        return textMethod("edit", t.context("action")`Edit text`, required, fields, input, {
            handler: (context) => Chunk.edit(context),
            compose: (previous, next) => Chunk.compose(previous, next),
        });
    },

    /** Replace one text field of an object by its whole new text, written into one run. */
    replace(
        required: string,
        fields: readonly [string, ...string[]],
    ): Method<{ kind: "replace"; permission: string; output: typeof Undo; mutates: true }> {
        const input = { text: schema.array(TextSpan).max(TEXT_SPANS), run: schema.string().min(1) };

        return textMethod("replace", t.context("action")`Replace text`, required, fields, input, {
            handler: (context) => Chunk.replace(context),
        });
    },

    /** Replace passages of one text field at once, else append to it. */
    splice(
        required: string,
        fields: readonly [string, ...string[]],
    ): Method<{ kind: "splice"; permission: string; output: typeof Undo; mutates: true }> {
        const input = {
            replacements: schema.array(TextReplacement).min(1).max(TEXT_SPANS),
            run: schema.string().min(1),
        };

        return textMethod("splice", t.context("action")`Splice text`, required, fields, input, {
            handler: (context) => Chunk.splice(context),
        });
    },

    /** Decide whether one text field of an object has some elements, as its text readers may. */
    contains(fields: readonly [string, ...string[]]): Method<{
        kind: "contains";
        permission: string;
        output: typeof Containment;
        mutates: false;
    }> {
        return defineMethod<{
            kind: "contains";
            permission: string;
            output: typeof Containment;
            mutates: false;
        }>({
            title: t.context("action")`Check containment`,
            kind: "contains",
            permission: TEXT_READ,
            mutates: false,
            target: "object",
            result: "value",
            procedure: (_name, schemas) => ({
                route: { method: "POST", path: "/{id}/contains" },
                input: schemas.target.extend({
                    field: schema.enum(fields),
                    elements: schema.array(TextElement).min(1),
                }),
                output: Containment,
            }),
            handler: async (context) => {
                // require the field's read permission
                const field = schema.string().parse(context.input["field"]);
                await requireGuard(context, field, context.object.guards[field], "readable");

                // look the elements up among the field's runs in the call's view
                const elements = schema.array(TextElement).parse(context.input["elements"]);
                const isContained = await Chunk.contains(
                    context.snapshot,
                    context.reference(),
                    field,
                    elements,
                );

                return { isContained };
            },
        });
    },
};

/** Build a method writing one text field, undone by the edits that invert it. */
function textMethod<const Kind extends "edit" | "replace" | "splice">(
    kind: Kind,
    title: Message,
    required: string,
    fields: readonly [string, ...string[]],
    shape: Readonly<Record<string, schema.Schema>>,
    behavior: {
        /** Write the text, answering the edits that undo it. */
        readonly handler: (context: MethodCall) => Promise<Undo>;
        /** Compose a call into the previous one, absent for calls that never compose. */
        readonly compose?: (previous: Step, next: Step) => Step | undefined;
    },
): Method<{ kind: Kind; permission: string; output: typeof Undo; mutates: true }> {
    return defineMethod<{ kind: Kind; permission: string; output: typeof Undo; mutates: true }>({
        title,
        kind,
        permission: required,
        mutates: true,
        target: "object",
        result: "value",
        procedure: (_name, schemas) => ({
            route: { method: "POST", path: `/{id}/${kind}` },
            input: schemas.target.extend({
                ...schemas.replay,
                field: schema.enum(fields),
                ...shape,
            }),
            output: Undo,
        }),
        ...behavior,
        inverse: (step) => {
            // apply the recorded inverse edits
            if (step.result === undefined) {
                return undefined;
            }
            const result = Undo.parse(step.result);

            return result.inverse.length === 0
                ? []
                : [
                      Step.record(step, "edit", {
                          ...Step.target(step),
                          field: schema.string().parse(step.input["field"]),
                          edits: result.inverse,
                      }),
                  ];
        },
        async execute(context) {
            // refuse the text of a managed object, as its manager writes it
            const field = schema.string().parse(context.input["field"]);
            context.requireUnmanagedFields([field]);

            // require the field's write permission, and its read, as an edit answers what it replaces
            const declared = present(
                context.object.fields[field],
                `the text field ${field} of ${context.object.name}`,
            );
            await requireGuard(context, field, declared.access?.write, "writable");
            await requireGuard(context, field, context.object.guards[field], "readable");

            return Method.handle(this, context);
        },
    });
}

/** Refuse a caller without a permission guarding a text field, but not a prediction. */
async function requireGuard(
    context: MethodCall<MethodConfiguration, unknown, string>,
    field: string,
    guard: string | undefined,
    ability: "readable" | "writable",
): Promise<void> {
    // pass a prediction, and a field without the guard
    if (context.isPredicted || guard === undefined) {
        return;
    }

    // check the guard on the object
    const { isAllowed } = await context.check(
        context.object.permission(guard),
        context.reference(),
    );
    if (!isAllowed) {
        throw ObjectError.of(
            "FIELD_DENIED",
            ability === "readable"
                ? `field '${field}' is forbidden: not readable`
                : `field '${field}' is forbidden: not writable`,
        );
    }
}
