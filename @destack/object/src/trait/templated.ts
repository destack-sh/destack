import { identifier } from "@destack/db";
import type { TraitBehavior, TraitPermission } from "./trait.ts";
import { callableTrait } from "./trait.ts";

/** The columns of a templated object. */
export type TemplateBuilderMap<Options> = Options extends undefined ? {} : TemplateColumns;

/** Objects saved as templates, which lists leave out and each use copies. */
const templatedTrait: TraitBehavior<TraitPermission> = {
    key: "templated",
    storages: ["durable"],
    options: (definition) => definition.templated,
    columns: () => Templated.columns(),
    constraints: () => [],
    methods: () => ({}),
};

/** Let objects be saved as templates, which each use copies. */
export const templated = callableTrait("templated", templatedTrait);

/** The column between an object in use and one of a template. */
export const Templated = {
    /** Build the column of the template an object belongs to. */
    columns: templateColumns,
};

/** Build the column of the template an object belongs to. */
function templateColumns() {
    return {
        /** The template the object belongs to, null while in use. */
        templateId: identifier("template_id", "template"),
    };
}

/** The column of a templated object. */
export type TemplateColumns = ReturnType<typeof templateColumns>;
