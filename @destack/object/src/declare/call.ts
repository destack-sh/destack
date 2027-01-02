import { TABLE } from "@destack/db";
import { PackageError, PackageId } from "@destack/package";
import { canonicalize, type JsonObject, JsonValue, present, schema } from "@destack/schema";
import { ObjectReference, ObjectTypeReference } from "@destack/sync";
import { ObjectError, refuseInput } from "../error/error.ts";
import type { Field } from "../field/index.ts";
import type { ObjectType, PermissionOf } from "../object/object.ts";
import type { Preset } from "../object/preset.ts";
import type { ConditionOf } from "../query/index.ts";
import {
    type ActionInputs,
    type ActionTemplate,
    creating,
    type ValuesOf,
    Variable,
} from "./variable.ts";
import { REMOVAL_KINDS, RESTORATION_KINDS } from "../method/message.ts";
import { ActionInput, ActionInputDescription } from "./input.ts";
import { ActionContext, Template } from "./template.ts";
import type { Place } from "./place.ts";

/** The input field of the object a call acts on. */
const TARGET_FIELD = "id";

/** The scope and id of the row a creation answers. */
const CREATED_ROW = schema.looseObject({ scope: schema.string(), id: schema.string() });

/** An action's input as far as it resolves, and the inputs left to ask for. */
export interface ActionResolution {
    /** The inputs' values so far. */
    readonly values: JsonObject;
    /** The values a created object starts with, beyond what the action sets. */
    readonly initial: JsonObject;
    /** The inputs the person still gives. */
    readonly asked: readonly ActionInput[];
}

/** A method's input in the scope it runs in, as an action resolves one call. */
interface ScopedInput {
    /** The scope, absent for the one the action runs in. */
    readonly scope: string | undefined;
    /** The method's input. */
    readonly input: JsonObject;
}

/** The values an action runs with, and what a created object starts with beyond what it sets. */
export interface ActionArguments<Inputs extends ActionInputs = ActionInputs> {
    /** The inputs' values. */
    readonly values: ValuesOf<Inputs>;
    /** What a created object starts with. */
    readonly initial?: JsonObject;
}

/** What a side gives a call to run: its context, and how it reads an object's row. */
export interface ActionRunner {
    /** What the action reads where it runs. */
    readonly context: ActionContext;
    /** Find a type the action reads objects of, among those served where it runs. */
    readonly typeOf: (reference: ObjectTypeReference) => ObjectType;
    /** Read some objects' rows of a type, leaving out those gone or that the person cannot read. */
    readonly read: (
        type: ObjectType,
        references: readonly ObjectReference[],
    ) => Promise<readonly JsonObject[]>;
}

/** The query of an action's targets: those it applies to that the person may call it on. */
export interface ActionQuery<Object extends ObjectType> {
    /** The condition the targets meet. */
    readonly where: ConditionOf<Object, Object>;
    /** The permission the person has on each target, the method's. */
    readonly permission: PermissionOf<Object>;
}

/** The method call an action makes: a template over its inputs, the same on every side. */
export class ActionCall {
    /** The object type the action calls. */
    readonly object: ObjectType;
    /** The method the action calls. */
    readonly method: string;
    /** The name of the input with the objects it calls, absent for a call on its scope. */
    readonly target: string | undefined;
    /** The name of the input with the objects it calls under, as their attachments' parent. */
    readonly parent: string | undefined;
    /** The action's name, which its refusals give. */
    readonly #name: string;
    /** Read the inputs and the template over them, once the types they refer to exist. */
    readonly #read: () => Pick<ActionCall, "inputs" | "template">;
    /** The inputs and the template, read on first use. */
    #body: Pick<ActionCall, "inputs" | "template"> | undefined;

    /** Create a call, whose inputs and template are read and checked on first use. */
    constructor(
        name: string,
        definition: Pick<ActionCall, "object" | "method" | "target" | "parent"> & {
            readonly read: () => Pick<ActionCall, "inputs" | "template">;
        },
    ) {
        // take the method, and how to read its inputs and template
        this.object = definition.object;
        this.method = definition.method;
        this.target = definition.target;
        this.parent = definition.parent;
        this.#name = name;
        this.#read = definition.read;
    }

    /** The inputs the template reads. */
    get inputs(): readonly ActionInput[] {
        return this.#resolve().inputs;
    }

    /** The method's input over the inputs. */
    get template(): Template {
        return this.#resolve().template;
    }

    /** Read and check the inputs and template once, as their types may come after the action. */
    #resolve(): Pick<ActionCall, "inputs" | "template"> {
        // read them on first use, refusing inputs the template cannot read
        if (this.#body === undefined) {
            const body = this.#read();
            this.#check(body);
            this.#body = body;
        }

        return this.#body;
    }

    /** Read and check the inputs and template now, returning the call. */
    check(): ActionCall {
        this.#resolve();

        return this;
    }

    /** Refuse inputs the template cannot read. */
    #check({ inputs, template }: Pick<ActionCall, "inputs" | "template">): void {
        // refuse a reserved name, a variable of no input, several objects for one value, and acting on and under objects
        const name = this.#name;
        const names = inputs.map((each) => each.name);
        const reserved = names.find((each) => Template.isReserved(each));
        const unknown = template.inputs.find((each) => !names.includes(each));
        const several = inputs.find(
            (each) =>
                each.objects?.source === "selected" &&
                each.name !== this.target &&
                each.name !== this.parent,
        );
        if (reserved !== undefined) {
            throw PackageError.of(
                "DEFINITION_INVALID",
                `action '${name}' is invalid: its input '${reserved}' has a name calls read for themselves`,
            );
        } else if (unknown !== undefined) {
            throw PackageError.of(
                "DEFINITION_INVALID",
                `action '${name}' is invalid: unknown call input '${unknown}'`,
            );
        } else if (several !== undefined) {
            throw PackageError.of(
                "DEFINITION_INVALID",
                `action '${name}' is invalid: its input '${several.name}' takes several objects, but the call acts on others`,
            );
        } else if (this.target !== undefined && this.parent !== undefined) {
            throw PackageError.of(
                "DEFINITION_INVALID",
                `action '${name}' is invalid: its call must act on its objects or under them, not both`,
            );
        }
    }

    /** The name of the text input titling the object it creates, absent for one without. */
    get title(): string | undefined {
        // read the inputs only for a creation of titled objects
        const { title } = this.object.presentation;

        return this.isCreation && title !== undefined
            ? this.inputs.find(({ name, type }) => name === title && type.kind === "text")?.name
            : undefined;
    }

    /** Whether the call deletes its objects, to the trash or for good. */
    get isDeletion(): boolean {
        return this.object.method(this.method).kind === "delete";
    }

    /** Whether the call takes its objects out of view, so a person may undo its success. */
    get isRemoval(): boolean {
        const { isRemoval } = this.object.method(this.method);

        return isRemoval ?? REMOVAL_KINDS.has(this.object.messageKind(this.method));
    }

    /** Whether the call brings its objects back into view. */
    get isRestoration(): boolean {
        return RESTORATION_KINDS.has(this.object.messageKind(this.method));
    }

    /** Build an action's call from its inputs and the call its definition prepares. */
    static prepared(name: string, inputs: ActionInputs, prepared: ActionTemplate): ActionCall {
        // check a declared action now, so its definition fails where it is written
        return new ActionCall(name, {
            object: prepared.object,
            method: prepared.method,
            read: () => ({
                inputs: Object.entries(inputs).map(([input, definition]) =>
                    ActionInput.of(input, definition),
                ),
                template: Template.of(prepared.input),
            }),
            target: prepared.target,
            parent: undefined,
        }).check();
    }

    /** Reference the objects the call's answers created, none for a call that creates none. */
    created(results: readonly unknown[]): readonly ObjectReference[] {
        // read each answered row of a creation as its object's reference
        const { object } = this;
        if (object.method(this.method).kind !== "create") {
            return [];
        }

        // leave out a creation only the home decides, which a channel answers as null
        const isPredicted = object.method(this.method).isPredicted ?? true;
        const rows = isPredicted
            ? results
            : results.filter((result) => result !== undefined && result !== null);

        return rows.map((result) => {
            const { scope, id } = CREATED_ROW.parse(result);

            return object.reference(scope, id);
        });
    }

    /** Build the call of a method's own action: its objects, and every input it takes. */
    static of(object: ObjectType, method: string): ActionCall {
        // take the selected objects where it acts on them, also by a key with their identifier,
        //  but find those of any other key by its fields
        const { kind, target: acted, key = [TARGET_FIELD] } = object.method(method);
        const isCreation = kind === "create";
        const isTargeted = acted !== "scope" && key.includes(TARGET_FIELD);
        const keyed = isTargeted ? key.filter((name) => name !== TARGET_FIELD) : [];
        const target = new ActionInput({
            name: TARGET_FIELD,
            label: object.title,
            presence: "required",
            type: {
                kind: "object",
                types: [object.typeReference],
                source: "selected",
                where: undefined,
                within: undefined,
                isSeveral: false,
                typesByChoice: undefined,
                under: undefined,
                initial: undefined,
                permission: undefined,
            },
        });

        return new ActionCall(method, {
            object,
            method,
            read: () => {
                // take every input a template can read, but no guarded field of a creation,
                //  whose write permission needs the object to exist
                const inputs = object
                    .inputs(method)
                    .filter(
                        ({ name }) =>
                            !Template.isReserved(name) &&
                            !keyed.includes(name) &&
                            (!isCreation || object.fields[name]?.access?.write === undefined),
                    );

                // read the other fields of the key from each object
                const input = Object.fromEntries([
                    ...inputs.map(({ name }) => [name, new Variable(name)] as const),
                    ...keyed.map(
                        (name) => [name, new Variable(`${TARGET_FIELD}.${name}`)] as const,
                    ),
                ]);

                return {
                    inputs: isTargeted ? [target, ...inputs] : inputs,
                    template: Template.of(input),
                };
            },
            target: isTargeted ? TARGET_FIELD : undefined,
            parent: undefined,
        });
    }

    /** Build the call setting one field of the selected objects through an update method. */
    static field(object: ObjectType, method: string, field: string): ActionCall {
        // take the selected objects and the one field's value
        const target = new ActionInput({
            name: TARGET_FIELD,
            label: object.title,
            presence: "required",
            type: {
                kind: "object",
                types: [object.typeReference],
                source: "selected",
                where: undefined,
                within: undefined,
                isSeveral: false,
                typesByChoice: undefined,
                under: undefined,
                initial: undefined,
                permission: undefined,
            },
        });

        return new ActionCall(method, {
            object,
            method,
            read: () => {
                // take the one field's input, which only a nullable field leaves empty
                const found = present(
                    object.inputs(method).find(({ name }) => name === field),
                    `field '${field}' of ${object.name}'s method '${method}'`,
                );
                const input = found.isNullable ? found : found.required();

                return {
                    inputs: [target, input],
                    template: Template.of({ [input.name]: new Variable(input.name) }),
                };
            },
            target: TARGET_FIELD,
            parent: undefined,
        });
    }

    /** Build the call setting the fields of a preset on the selected objects it fits. */
    static preset(object: ObjectType, method: string, preset: Preset): ActionCall {
        // take the selected objects with the preset's kinds, and the choice
        const { name, definition, choices, template, kinds } = preset;
        const target = new ActionInput({
            name: TARGET_FIELD,
            label: object.title,
            presence: "required",
            type: {
                kind: "object",
                types: [object.typeReference],
                source: "selected",
                where: Object.keys(kinds).length === 0 ? undefined : kinds,
                within: undefined,
                isSeveral: false,
                typesByChoice: undefined,
                under: undefined,
                initial: undefined,
                permission: undefined,
            },
        });
        const choice = new ActionInput({
            name,
            label: definition.label,
            icon: definition.icon,
            presence: "required",
            type: { kind: "choice", choices, machine: undefined },
        });

        return new ActionCall(method, {
            object,
            method,
            read: () => ({ inputs: [target, choice], template }),
            target: TARGET_FIELD,
            parent: undefined,
        });
    }

    /** Build the call setting one property of the selected objects through an update. */
    static property(object: ObjectType, method: string, key: string, field: Field): ActionCall {
        // take the selected objects and the property's value, written under the object's properties
        const target = new ActionInput({
            name: TARGET_FIELD,
            label: object.title,
            presence: "required",
            type: {
                kind: "object",
                types: [object.typeReference],
                source: "selected",
                where: undefined,
                within: undefined,
                isSeveral: false,
                typesByChoice: undefined,
                under: undefined,
                initial: undefined,
                permission: undefined,
            },
        });

        return new ActionCall(method, {
            object,
            method,
            read: () => ({
                inputs: [target, field.actionInput(key, "optional")],
                template: Template.of({ properties: { [key]: new Variable(key) } }),
            }),
            target: TARGET_FIELD,
            parent: undefined,
        });
    }

    /** Whether the call removes its target for good, which people confirm first. */
    get isDestructive(): boolean {
        return this.object.isDestructive(this.method);
    }

    /** Whether the call creates an object, rather than acting on objects there are. */
    get isCreation(): boolean {
        return this.target === undefined && this.object.method(this.method).kind === "create";
    }

    /** Whether the call creates one object for a parent and an input's value, such as a tagging. */
    isPairing(input: ActionInput): boolean {
        // find the key a repeated creation answers its object by
        const { onConflict } = this.object.method(this.method);
        const path = this.template.fieldOf(input.name);
        if (this.parent === undefined || path === undefined || onConflict === undefined) {
            return false;
        }

        // compare its columns with those of the parent and the input
        const key = new Set(this.object.uniqueKey(onConflict.key).on);
        const paired = this.object.table[TABLE].stored(["parent", path]);

        return paired.length === key.size && paired.every((column) => key.has(column));
    }

    /** Whether the call writes a value of its own, such as the caller as a task's assignee. */
    get isPresetting(): boolean {
        return this.template.fields.some((path) => this.template.inputAt(path) === undefined);
    }

    /** The path of the one field an update sets to an input as it is, absent for other calls. */
    get field(): string | undefined {
        const [path, ...others] = this.template.fields;
        const isSetter =
            path !== undefined &&
            others.length === 0 &&
            this.object.method(this.method).kind === "update" &&
            this.template.inputAt(path) !== undefined;

        return isSetter ? path : undefined;
    }

    /** Whether the call takes everything its method takes, presetting nothing. */
    get isWhole(): boolean {
        const taken = this.object.inputs(this.method);

        return taken.every(({ name }) => this.template.inputAt(name) !== undefined);
    }

    /** Report whether the call applies to a row where it runs, by its target's condition. */
    applies(row: JsonObject, context: ActionContext): boolean {
        // leave out a change of what something manages
        const { object, method, field } = this;
        if (!object.isChangeable(row, field === undefined ? { method } : { field })) {
            return false;
        }
        // leave out a row whose phase or fields the method refuses
        else if (!object.meets(method, row, context.moment.now)) {
            return false;
        }
        const where = this.#where(this.target);

        return where === undefined || ActionContext.matches(where, object, row, context);
    }

    /** Read an object's value for an input: null while empty, absent where it sets no field. */
    current(input: ActionInput, row: JsonObject, type: ObjectType): JsonValue | undefined {
        // find the field the input sets
        const isPreset = this.object.presets.has(input.name);
        const path = isPreset ? input.name : this.template.fieldOf(input.name);
        const rollup = type.fields[input.name]?.valueRollup;

        // leave an input only its method declares, such as where a campaign's tasks move
        const { inputFields = {} } = this.object.method(this.method);
        const isOwn =
            Object.hasOwn(inputFields, input.name) &&
            !Object.hasOwn(this.object.fields, input.name);
        if (path === undefined || isOwn) {
            return undefined;
        }
        // read a target's own field, or that of an object the call created for a parent
        else if (this.target !== undefined || type.same(this.object)) {
            return this.object.value(row, path) ?? null;
        }
        // read a parent's value rollup
        else if (
            this.parent !== undefined &&
            rollup?.column === path &&
            type.attaches(this.object)
        ) {
            return type.value(row, input.name) ?? null;
        }
        // skip other objects
        else {
            return undefined;
        }
    }

    /** List the values some rows have for an input, each once, absent where it sets no field. */
    values(
        input: ActionInput,
        rows: readonly JsonObject[],
        type: ObjectType,
    ): readonly JsonValue[] | undefined {
        // read each row's value, leaving out rows without the field
        const values = rows
            .map((row) => this.current(input, row, type))
            .filter((value) => value !== undefined);
        const distinct = new Map(values.map((value) => [canonicalize(value), value]));

        return distinct.size === 0 ? undefined : [...distinct.values()];
    }

    /** Query the targets the call applies to: every one, or those among some objects. */
    query(ids?: readonly string[]): ActionQuery<ObjectType> {
        // match the condition, and the given objects alone when some are given
        const target = ids === undefined ? {} : { id: { in: [...ids] } };
        const condition = this.#where(this.target);
        const where = condition === undefined ? target : { AND: [target, condition] };

        // require the method's permission on each target
        const { permission } = this.object.method(this.method);
        if (permission === undefined || !this.object.isPermission(permission)) {
            throw new TypeError(`'${this.object.name}.${this.method}' declares no permission`);
        }

        return { where, permission };
    }

    /** Resolve the inputs from what is given and the places around, the nearest first. */
    resolve(places: readonly Place[], given: JsonObject): ActionResolution {
        // give the values of the groups around to the inputs setting them, and the rest to the object
        const starting = Object.entries(
            this.target === undefined ? creating(this.object).read(places) : {},
        );
        const initial = starting.filter(([field]) => !(field in this.template.value));
        const started = starting.flatMap(([field, value]): [string, JsonValue | undefined][] => {
            const input = this.template.inputAt(field);

            return input === undefined ? [] : [[input, value]];
        });

        // take what places show, such as the selected objects an attachment goes under
        const shown = this.inputs.flatMap((each): [string, JsonValue][] => {
            const value = each.shown(places);

            return value === undefined ? [] : [[each.name, value]];
        });
        const taken = new Set(
            shown.flatMap(([, value]) => {
                const listed = Array.isArray(value) ? value : [value];
                const references = schema.array(ObjectReference).safeParse(listed).data ?? [];

                return references.map((reference) => ObjectReference.key(reference));
            }),
        );

        // start a created object in the objects the person is at, such as a task in its project,
        //  skipping objects of its own type and objects another input shows
        const at = (this.target === undefined ? this.inputs : []).flatMap(
            (each): [string, JsonValue][] => {
                // read the current object of the input's types, but none of the created type
                const types = each.objects?.types ?? "any";
                const isOwn = types !== "any" && types.some((type) => this.object.isTypeOf(type));
                const value = isOwn ? undefined : each.current(places);
                const reference = ObjectReference.safeParse(value).data;
                const isTaken =
                    reference !== undefined && taken.has(ObjectReference.key(reference));

                return value === undefined || isTaken ? [] : [[each.name, value]];
            },
        );

        // take what places show over that, what is given over both, and defaults for the rest
        const found = { ...Object.fromEntries([...at, ...started, ...shown]), ...given };
        const defaults = this.inputs.flatMap((each): [string, JsonValue][] => {
            const value = each.filled(found[each.name]);

            return value === undefined ? [] : [[each.name, value]];
        });
        const values = { ...found, ...Object.fromEntries(defaults) };

        return {
            values,
            initial: Object.fromEntries(initial),
            asked: ActionInput.asked(this.inputs, values),
        };
    }

    /** Read an input with the state a new object of some values starts in as its default. */
    starting(input: ActionInput, values: JsonObject, context: ActionContext): ActionInput {
        // leave the inputs of a call on an existing object
        if (this.object.method(this.method).kind !== "create") {
            return input;
        }
        const state = this.object.starts(values, context)[input.name];

        return state === undefined ? input : input.withDefault(state);
    }

    /** Whether the call moves its objects. */
    get #isMove(): boolean {
        return this.object.method(this.method).kind === "move";
    }

    /** Place each moved object after the one before it, the first where its input says. */
    static #chain(called: readonly ScopedInput[]): ScopedInput[] {
        return called.map((each, index) => {
            // keep the first one's place, and a move that takes no place
            const before = called[index - 1];
            if (before === undefined || each.input["after"] === undefined) {
                return each;
            }

            return { ...each, input: { ...each.input, after: before.input[TARGET_FIELD] ?? null } };
        });
    }

    /** Write the calls of resolved inputs, refusing objects the action does not apply to. */
    async calls(resolved: ActionArguments, runner: ActionRunner): Promise<ScopedInput[]> {
        // refuse a missing input or a value it does not take
        const { values, initial = {} } = resolved;
        const { object, method } = this;
        const isUpdate = object.method(method).kind === "update";
        for (const input of this.inputs) {
            const value = values[input.name];

            // check an update's patch as its method does
            const field = isUpdate ? object.fields[input.name] : undefined;
            const patch = field?.required === true ? field.patch : field?.patch?.nullable();
            const isTaken =
                value === undefined ||
                (patch === undefined ? input.accepts(value) : patch.safeParse(value).success);
            if (value === undefined && input.presence === "required") {
                throw ObjectError.of(
                    "CALL_BLOCKED",
                    `cannot call '${object.name}.${method}': input '${input.name}' is missing`,
                );
            } else if (!isTaken) {
                throw refuseInput(values, [
                    {
                        path: [input.name],
                        message: `it takes ${input.expected()}, not ${ActionInput.kindOf(value)}`,
                    },
                ]);
            }
        }

        // read the rows the template and the conditions need
        const { context } = runner;
        const rows = new Map<string, JsonObject>();
        for (const input of this.inputs) {
            await this.#load(input, values, rows, runner);
        }

        // call the method once for each target, once under each parent, else once for its scope
        const { target, parent } = this;
        if (target !== undefined) {
            const called = ActionCall.#references(values[target]).map((reference) => {
                const given = { values: { ...values, [target]: reference }, rows, context };

                return {
                    scope: reference.scope,
                    input: {
                        ...this.#spans(this.template.bind(given)),
                        [TARGET_FIELD]: reference.id,
                    },
                };
            });

            // move several objects after one another, keeping their order, the first after the anchor
            return this.#isMove ? ActionCall.#chain(called) : called;
        } else if (parent !== undefined) {
            return ActionCall.#references(values[parent]).map((reference) => {
                // give the attachment's method its host
                const given = { values: { ...values, [parent]: reference }, rows, context };
                const { packageId, type, scope, id } = reference;
                const input = {
                    ...initial,
                    ...this.#spans(this.template.bind(given)),
                    [this.object.host]: { packageId, type, scope, id },
                };

                // call a locating method at its own scope, else at the host's
                const locate = this.object.method(this.method).locate;

                return { scope: locate === undefined ? scope : locate(input), input };
            });
        } else {
            const input = this.#spans(this.template.bind({ values, rows, context }));

            return [{ scope: undefined, input: { ...initial, ...input } }];
        }
    }

    /** Write each text field people give as plain text as one span of that text. */
    #spans(input: JsonObject): JsonObject {
        return Object.fromEntries(
            Object.entries(input).map(([name, value]) =>
                this.object.fields[name]?.type === "text" && typeof value === "string"
                    ? [name, [{ text: value }]]
                    : [name, value],
            ),
        );
    }

    /** Describe the call by its type, method, inputs and template. */
    describe(): ActionCallDescription {
        return {
            packageId: this.object.package.id,
            type: this.object.name,
            method: this.method,
            input: this.template.value,
            ...(this.target === undefined ? {} : { target: this.target }),
            ...(this.parent === undefined ? {} : { parent: this.parent }),
            inputs: this.inputs.map((each) => each.describe()),
        };
    }

    /** Read a call from its description. */
    static from(name: string, object: ObjectType, description: ActionCallDescription): ActionCall {
        const { method, input, target, parent, inputs } = description;

        return new ActionCall(name, {
            object,
            method,
            read: () => ({
                inputs: inputs.map((each) => ActionInput.from(each)),
                template: new Template(input),
            }),
            target,
            parent,
        });
    }

    /** Read the rows of an input's objects, refusing those its condition leaves out. */
    async #load(
        input: ActionInput,
        values: JsonObject,
        rows: Map<string, JsonObject>,
        runner: ActionRunner,
    ): Promise<void> {
        // leave an input without objects, or whose rows nothing reads, alone
        const { objects, name } = input;
        const where = this.#where(name);
        const isRead = where !== undefined || this.template.reads.includes(name);
        if (objects === undefined || !isRead || values[name] === undefined) {
            return;
        }

        // read each type's rows at once, and refuse one that is gone or does not meet the condition
        const references = ActionCall.#references(values[name]);
        const keys = new Set(
            objects.types === "any"
                ? []
                : objects.types.map((each) => ObjectTypeReference.key(each)),
        );
        const typeOf = (reference: ObjectReference) => {
            // refuse an object of a type the input does not take
            if (!keys.has(ObjectTypeReference.key(reference))) {
                throw new TypeError(
                    `the input '${name}' takes no ${reference.type} '${reference.id}'`,
                );
            }

            return runner.typeOf(reference);
        };
        for (const [type, group] of Map.groupBy(references, typeOf)) {
            const read = await runner.read(type, group);
            for (const reference of group) {
                const row = read.find((each) => each["id"] === reference.id);
                if (
                    row === undefined ||
                    (where !== undefined &&
                        !ActionContext.matches(where, type, row, runner.context))
                ) {
                    throw ObjectError.of(
                        "CALL_BLOCKED",
                        `cannot call '${this.object.name}.${this.method}': does not apply to ${reference.type} '${reference.id}'`,
                    );
                }
                rows.set(ObjectReference.key(reference), row);
            }
        }
    }

    /** Read the condition an input's objects meet, none for another input. */
    #where(name: string | undefined) {
        return this.inputs.find((each) => each.name === name)?.objects?.where;
    }

    /** Read the references a value holds, one or several. */
    static #references(value: JsonValue | undefined): ObjectReference[] {
        return schema.array(ObjectReference).parse(Array.isArray(value) ? value : [value]);
    }
}

/** The method call an action makes, as its declaration describes it. */
export const ActionCallDescription = schema.object({
    /** The package declaring the object type. */
    packageId: PackageId,
    /** The object type the action calls. */
    type: schema.string().min(1),
    /** The method the action calls. */
    method: schema.string().min(1),
    /** The method's input, each variable by its name. */
    input: schema.jsonObject(),
    /** The name of the input with the objects it calls, absent for a call on its scope. */
    target: schema.string().min(1).exactOptional(),
    /** The name of the input with the objects it calls under, as their attachments' parent. */
    parent: schema.string().min(1).exactOptional(),
    /** The inputs the call reads. */
    inputs: schema.array(ActionInputDescription),
});
/** The method call an action makes, as its declaration describes it. */
export type ActionCallDescription = schema.Infer<typeof ActionCallDescription>;
