import { boolean, identifier } from "@destack/db";
import { argument, t } from "@destack/locale";
import { schema, Timing } from "@destack/schema";
import { ObjectReference } from "@destack/sync";
import { field } from "../field/field.ts";
import { method } from "../method/builder.ts";
import type { InputOf } from "../method/input.ts";
import type { Method } from "../method/method.ts";
import { ActionInput, type InputPresence } from "../declare/input.ts";
import type { ObjectType } from "../object/object.ts";
import type { TraitBehavior, TraitPermission, TraitPermissionOf } from "./trait.ts";
import { callableTrait } from "./trait.ts";
import { Undoable } from "./undoable.ts";

/** The name of the type of templates, declared in this package. */
export const TEMPLATE = "template";

/** The longest template title, as long as a short phrase such as Weekly review. */
export const TEMPLATE_TITLE_LENGTH = 100;

/** The input of saving an object as a template. */
const SAVE_TEMPLATE_INPUT = {
    /** What people pick the template by. */
    title: field
        .string(schema.string().min(1).max(TEMPLATE_TITLE_LENGTH))
        .labeled(t.context("label")`title`),
    /** The fields each use computes, as an input with variables. */
    values: field.json(schema.record(schema.string(), schema.json())).optional(),
};

/** The input of repeating an object from a template of it. */
const REPEAT_INPUT = {
    /** What people pick the template by. */
    title: SAVE_TEMPLATE_INPUT.title,
    /** When the template creates the object again. */
    timing: field.json(Timing).labeled(t.context("label")`schedule`, "repeat"),
};

/** The input of creating a template over a new root. */
const CREATE_TEMPLATE_INPUT = { title: SAVE_TEMPLATE_INPUT.title };

/** The columns of a templated object. */
export type TemplateBuilderMap<Options> = Options extends undefined ? {} : TemplateColumns;

/** The methods templated objects take, none without the trait. */
export type TemplatedMethodMap<Definition> = {
    readonly [Name in "saveTemplate" as Definition extends TraitPermission ? Name : never]: Method<{
        kind: "custom";
        permission: NonNullable<TraitPermissionOf<Definition>>;
        input: InputOf<typeof SAVE_TEMPLATE_INPUT>;
        output: typeof ObjectReference;
        mutates: true;
    }>;
} & {
    readonly [Name in "repeat" as Definition extends TraitPermission ? Name : never]: Method<{
        kind: "custom";
        permission: NonNullable<TraitPermissionOf<Definition>>;
        input: InputOf<typeof REPEAT_INPUT>;
        output: typeof ObjectReference;
        mutates: true;
    }>;
} & {
    readonly [
        Name in "createTemplate" as Definition extends TraitPermission ? Name : never
    ]: Method<{
        kind: "custom";
        permission: NonNullable<TraitPermissionOf<Definition>>;
        target: "scope";
        input: InputOf<typeof CREATE_TEMPLATE_INPUT>;
        output: typeof ObjectReference;
        mutates: true;
    }>;
};

/** Objects saved as templates, which lists leave out and each use copies. */
const templatedTrait: TraitBehavior<TraitPermission> = {
    key: "templated",
    storages: ["durable"],
    options: (definition) => definition.templated,
    columns: () => Templated.columns(),
    constraints: () => [],
    methods: (options) => ({
        saveTemplate: Templated.saveTemplate(options.by),
        repeat: Templated.repeat(options.by),
        createTemplate: Templated.createTemplate(options.by),
    }),
};

/** Let objects be saved as templates, which each use copies. */
export const templated = callableTrait("templated", templatedTrait);

/** The column between an object in use and one of a template, and the method saving one. */
export const Templated = {
    /** Build the column of the template an object belongs to. */
    columns: templateColumns,

    /** Build the input of a creation picking one of the type's templates to copy. */
    input(object: ObjectType, presence: InputPresence): ActionInput {
        return new ActionInput({
            name: "template",
            label: t.context("label")`template`,
            icon: "layout-template",
            presence,
            type: {
                kind: "object",
                types: [{ packageId: import.meta.destack.package.id, type: TEMPLATE }],
                source: "picked",
                where: { of: object.typeReference },
                within: undefined,
                isSeveral: false,
                typesByChoice: undefined,
                under: undefined,
                initial: { of: object.typeReference, isDefault: true },
                permission: undefined,
            },
        });
    },

    /** Declare creating a template over a new root, in the scope. */
    createTemplate<const Permission extends string>(permission: Permission) {
        return method
            .mutation({
                title: t.context("action")`New template`,
                success: t`Template of ${argument("objects")} created`,
                failure: t`Could not create a template of ${argument("objects")}`,
                icon: "layout-template",
                permission,
                target: "scope",
                authorization: "create",
                isPredicted: false,
                input: CREATE_TEMPLATE_INPUT,
                output: ObjectReference,
            })
            .replace((call) => call.createTemplate(call.input.title));
    },

    /** Declare repeating an object: a template of it, created again on a timing. */
    repeat<const Permission extends string>(permission: Permission) {
        return method
            .mutation({
                title: t.context("action")`Repeat`,
                success: t`${argument("objects")} now repeats`,
                failure: t`Could not repeat ${argument("objects")}`,
                icon: "repeat",
                permission,
                isPredicted: false,
                inverse: Undoable.nested,
                input: REPEAT_INPUT,
                output: ObjectReference,
            })
            .replace((call) => call.repeat(call.input.title, call.input.timing));
    },

    /** Declare saving a copy of an object as a new template's root. */
    saveTemplate<const Permission extends string>(permission: Permission) {
        return method
            .mutation({
                title: t.context("action")`Save as template`,
                success: t`${argument("objects")} saved as a template`,
                failure: t`Could not save ${argument("objects")} as a template`,
                icon: "layout-template",
                permission,
                isPredicted: false,
                inverse: Undoable.nested,
                input: SAVE_TEMPLATE_INPUT,
                output: ObjectReference,
            })
            .replace((call) => {
                // save the target under the given title and values
                const { title, values } = call.input;

                return call.saveTemplate(title, values ?? {});
            });
    },
};

/** Build the column of the template an object belongs to. */
function templateColumns() {
    return {
        /** The template the object belongs to, null while in use. */
        templateId: identifier("template_id", "template"),
        /** Whether the object is its template's root. */
        isTemplateRoot: boolean("is_template_root").notNull().default(false),
    };
}

/** The column of a templated object. */
export type TemplateColumns = ReturnType<typeof templateColumns>;
