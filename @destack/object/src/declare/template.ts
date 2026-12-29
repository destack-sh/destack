import { Comparable, Condition, type JsonCondition, Now, type OpenCondition } from "@destack/db";
import { type JsonObject, JsonValue, present, schema } from "@destack/schema";
import { ObjectReference } from "@destack/sync";
import type { Moment } from "@destack/db";
import { ObjectError } from "../error/error.ts";
import type { ObjectType } from "../object/object.ts";
import { INSTALLATION, ME, SPACE, Variable } from "./variable.ts";

/** The separator between an input's name and a field of its object in a variable's name. */
const FIELD_SEPARATOR = ".";

/** The fields of an object that its reference has, which need no row. */
const REFERENCE_FIELDS: ReadonlySet<string> = new Set(["packageId", "type", "scope", "id"]);

/** A variable in a template's JSON form. */
const PLACEHOLDER = schema.object({
    /** The variable's name. */
    placeholder: schema.string(),
    /** The value for each choice the variable has, absent to take the variable as it is. */
    choices: schema.record(schema.string(), schema.json()).exactOptional(),
});

/** What an action reads where it runs: who it is for, where and when. */
export interface ActionContext {
    /** Who it is for, absent while nobody is signed in. */
    readonly subject: ObjectReference | undefined;
    /** The space it runs in. */
    readonly scope: string;
    /** The installation it runs through, if any. */
    readonly installation: string | undefined;
    /** The moment times read from. */
    readonly moment: Moment;
}

/** A condition entry comparing only a reference's `id` with a variable, as in `{ id: me.id }`. */
const IDENTITY = schema.object({ id: schema.object({ placeholder: schema.string() }) });

/** Read the variables where an action runs, and bind and decide conditions over them. */
export const ActionContext = {
    /** Read a variable where an action runs: a time, the space, or the person and their fields. */
    read(context: ActionContext, variable: string): JsonValue {
        // read what the variable starts from, and the field it reads
        const time = Now.parse(variable);
        const root = Template.root(variable);
        const field = Template.field(variable);
        const { subject, installation } = context;

        // a time at the moment
        if (time !== undefined) {
            return time.at(context.moment);
        }
        // the space
        else if (root === SPACE && field === undefined) {
            return context.scope;
        }
        // read the installation
        else if (root === INSTALLATION && field === undefined && installation !== undefined) {
            return installation;
        }
        // refuse the installation outside one
        else if (root === INSTALLATION && field === undefined) {
            throw ObjectError.of(
                "INSTALLATION_REQUIRED",
                "installation is required: variable 'installation' runs outside an installation",
            );
        }
        // the person, refused while nobody is signed in
        else if (root === ME && subject === undefined) {
            throw ObjectError.of(
                "CALLER_UNAUTHENTICATED",
                "authentication required: variable 'me' has no person signed in",
            );
        }
        // the person, or a field of their reference
        else if (root === ME && (field === undefined || REFERENCE_FIELDS.has(field))) {
            const person = JsonValue.object(subject);

            return field === undefined ? person : present(person[field], `field '${field}' of me`);
        }
        // a variable nothing here reads
        else {
            throw ObjectError.of(
                "DECLARATION_INVALID",
                `variable '${variable}' is invalid: reads nothing where it runs`,
            );
        }
    },

    /** Bind a condition's variables where it runs. */
    bind(condition: OpenCondition, context: ActionContext): JsonCondition {
        return Condition.bind(condition, (name) => ActionContext.comparable(context, name));
    },

    /** Bind a condition's variables but its times, which each read of a live query binds. */
    bindVariables(condition: OpenCondition, context: () => ActionContext): JsonCondition {
        return Condition.bind(condition, (name) =>
            Now.parse(name) === undefined
                ? ActionContext.comparable(context(), name)
                : { placeholder: name },
        );
    },

    /** Bind a condition's entry on a field, with `{ id: me.id }` as the whole reference of `me`. */
    bindEntry(entry: JsonCondition[string], context: ActionContext): JsonValue {
        // read the variable of an `id` comparison
        const identity = IDENTITY.safeParse(entry).data;
        const variable = identity?.id.placeholder;
        const isIdentity = variable !== undefined && Template.field(variable) === "id";

        // take its whole reference, else bind the entry
        return isIdentity
            ? ActionContext.read(context, Template.root(variable))
            : schema.json().parse(ActionContext.bind({ entry }, context)["entry"]);
    },

    /** Decide a condition on an object's row, its rollups included, where it runs. */
    matches(
        condition: OpenCondition,
        type: Pick<ObjectType, "table" | "rollups">,
        row: JsonObject,
        context: ActionContext,
    ): boolean {
        const read = (name: string) => ActionContext.comparable(context, name);

        return Condition.matches(condition, type.table, row, read, { extras: type.rollups });
    },

    /** Read a variable a condition compares, refusing one that is no scalar. */
    comparable(context: ActionContext, variable: string): Comparable {
        const value = Comparable.safeParse(ActionContext.read(context, variable));
        if (!value.success) {
            throw ObjectError.of(
                "DECLARATION_INVALID",
                `variable '${variable}' is invalid: conditions compare scalars, such as me.id`,
            );
        }

        return value.data;
    },
};

/** What a template's variables read: the inputs' values, their objects' rows, and the context. */
export interface TemplateContext {
    /** The inputs' values, by name. */
    readonly values: JsonObject;
    /** The rows of the inputs' objects, by the key of their reference. */
    readonly rows: ReadonlyMap<string, JsonObject>;
    /** What is always there. */
    readonly context: ActionContext;
}

/** A method's input with variables in place of some values, as plain JSON. */
export class Template {
    /** The input, each variable as `{ placeholder }`. */
    readonly value: JsonObject;

    /** Create a template from its JSON form. */
    constructor(value: JsonObject) {
        this.value = value;
    }

    /** Write a template from an input with variables and times. */
    static of(input: Readonly<Record<string, unknown>>): Template {
        return new Template(JsonValue.object(Template.#encoded(input)));
    }

    /** Report whether a name is one the template reads for itself: the person's, or a time's. */
    static isReserved(name: string): boolean {
        return (
            name === ME ||
            name === SPACE ||
            name.includes(FIELD_SEPARATOR) ||
            Now.parse(name) !== undefined
        );
    }

    /** List the names of the variables the template reads, times included. */
    get variables(): string[] {
        return Template.#variables(this.value);
    }

    /** List the names of the inputs the template reads. */
    get inputs(): string[] {
        const names = this.variables
            .filter((variable) => Now.parse(variable) === undefined)
            .map((variable) => Template.root(variable));

        return [...new Set(names)].filter((name) => name !== ME && name !== SPACE);
    }

    /** List the names of the inputs whose objects' rows the template reads. */
    get reads(): string[] {
        const names = this.variables
            .filter((variable) => {
                const field = Template.field(variable);

                return field !== undefined && !REFERENCE_FIELDS.has(field);
            })
            .map((variable) => Template.root(variable));

        return [...new Set(names)].filter((name) => name !== ME);
    }

    /** List the paths of the fields the template writes, as `properties.size`. */
    get fields(): string[] {
        return Template.#paths(this.value).map(([path]) => path);
    }

    /** Read the name of the input a field's path takes as it is, absent for another value. */
    inputAt(path: string): string | undefined {
        const value = Template.#paths(this.value).find(([each]) => each === path)?.[1];
        const variable = Template.#taken(value);

        return variable === undefined || Template.isReserved(variable) ? undefined : variable;
    }

    /** Read the path of the field taking an input or its object's identifier, absent for none. */
    fieldOf(input: string): string | undefined {
        return Template.#paths(this.value).find(([path, value]) => {
            const variable = Template.#taken(value);
            const isTop = !path.includes(FIELD_SEPARATOR);

            return variable === input || (isTop && variable === `${input}${FIELD_SEPARATOR}id`);
        })?.[0];
    }

    /** Read the variable a value takes as it is, absent for another value. */
    static #taken(value: JsonValue | undefined): string | undefined {
        const variable = PLACEHOLDER.safeParse(value).data;

        return variable?.choices === undefined ? variable?.placeholder : undefined;
    }

    /** Bind each field, leaving out those no value gives. */
    bind(context: TemplateContext): JsonObject {
        return Object.fromEntries(
            Object.entries(this.value).flatMap(([name, value]) => {
                const bound = value === undefined ? undefined : Template.#bound(value, context);

                return bound === undefined ? [] : [[name, bound]];
            }),
        );
    }

    /** Write a value in JSON form, each variable by its name. */
    static #encoded(value: unknown): unknown {
        // write a variable or a time by its name, and each entry of a list or an object
        if (value instanceof Variable) {
            return { placeholder: value.placeholder };
        } else if (value instanceof Now) {
            return { placeholder: value.placeholder };
        } else if (Array.isArray(value)) {
            return value.map((each: unknown) => Template.#encoded(each));
        } else if (typeof value === "object" && value !== null) {
            return Object.fromEntries(
                Object.entries(value).map(([key, each]) => [key, Template.#encoded(each)]),
            );
        }

        return value;
    }

    /** List the fields an object writes by path, entering plain objects, stopping at variables. */
    static #paths(value: JsonObject, prefix = ""): [string, JsonValue][] {
        return Object.entries(value).flatMap(([key, each]): [string, JsonValue][] => {
            // stop at a variable, a list or a scalar, and enter a plain object
            const path = `${prefix}${key}`;
            if (each === undefined) {
                return [];
            } else if (JsonValue.isObject(each) && !PLACEHOLDER.safeParse(each).success) {
                return Template.#paths(each, `${path}${FIELD_SEPARATOR}`);
            }

            return [[path, each]];
        });
    }

    /** List the names of the variables a value reads. */
    static #variables(value: JsonValue): string[] {
        // read a variable, else those of each entry
        const name = PLACEHOLDER.safeParse(value).data?.placeholder;
        if (name !== undefined) {
            return [name];
        } else if (typeof value !== "object" || value === null) {
            return [];
        }

        return Object.values(value).flatMap((each: JsonValue | undefined) =>
            each === undefined ? [] : Template.#variables(each),
        );
    }

    /** Bind a value, absent where a variable's input has none. */
    static #bound(value: JsonValue, context: TemplateContext): JsonValue | undefined {
        // read a variable, or what its choice gives, and bind each entry of a list or an object
        const variable = PLACEHOLDER.safeParse(value).data;
        if (variable?.choices !== undefined) {
            const given = Template.#read(variable.placeholder, context);
            const choice = given === undefined ? undefined : schema.string().parse(given);

            return choice === undefined
                ? undefined
                : present(variable.choices[choice], `the choice '${choice}'`);
        } else if (variable !== undefined) {
            return Template.#read(variable.placeholder, context);
        } else if (Array.isArray(value)) {
            return value.flatMap((each: JsonValue) => {
                const bound = Template.#bound(each, context);

                return bound === undefined ? [] : [bound];
            });
        } else if (typeof value === "object" && value !== null) {
            return new Template(JsonValue.object(value)).bind(context);
        }

        return value;
    }

    /** Read a variable: a time, the person, an input's value, or a field of its object. */
    static #read(variable: string, context: TemplateContext): JsonValue | undefined {
        // read a time, the person or the space where the action runs
        const root = Template.root(variable);
        if (root === ME || root === SPACE || Now.parse(variable) !== undefined) {
            return ActionContext.read(context.context, variable);
        }

        // read an input's value, or a field of it
        const value = context.values[root];
        const field = Template.field(variable);
        if (value === undefined || field === undefined) {
            return value;
        }

        // read a field of a plain value
        const reference = ObjectReference.safeParse(value).data;
        if (reference === undefined) {
            return JsonValue.object(value)[field];
        }

        // read a field of the object, from its reference or its row
        if (REFERENCE_FIELDS.has(field)) {
            return JsonValue.object(reference)[field];
        }
        const row = context.rows.get(ObjectReference.key(reference));
        if (row === undefined) {
            throw new TypeError(
                `variable '${variable}' has no row of ${reference.type} '${reference.id}'`,
            );
        }

        return row[field];
    }

    /** Read the name of the input a variable reads. */
    static root(variable: string): string {
        return variable.split(FIELD_SEPARATOR, 1)[0] ?? variable;
    }

    /** Read the name of the field a variable reads of its input's object, absent for the input. */
    static field(variable: string): string | undefined {
        const separator = variable.indexOf(FIELD_SEPARATOR);

        return separator === -1 ? undefined : variable.slice(separator + 1);
    }
}
