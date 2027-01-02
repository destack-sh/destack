import { principal } from "@destack/access";
import { TABLE } from "@destack/db";
import { type DeclarationDescription, graph, PackageError } from "@destack/package";
import { Address, Plan, type Comparator } from "@destack/resource";
import { unreachablePlan } from "@destack/resource/error";
import { Edition, present, schema, type JsonValue } from "@destack/schema";
import { Scope } from "@destack/sync";
import { ObjectDescription } from "../object/description.ts";
import { ANY_MEDIA_TYPE } from "../file/file.ts";
import { file } from "../file/object.ts";
import { ObjectScope, ObjectType } from "../object/object.ts";
import { Method } from "../method/method.ts";

/** The address of an object type's methods in its release plans. */
const METHOD_TARGET = "method";

/** Describe an object type for the manifest, as the data it is declared from. */
export function describeObject(object: ObjectType): ObjectDescription {
    // refuse code in the declaration, which every page would load
    const [method] = Object.keys(object.phases);
    if (method !== undefined) {
        throw PackageError.of(
            "DEFINITION_INVALID",
            `declaration of '${object.name}' is invalid: has code for '${method}', which belongs in its handler`,
        );
    }

    // refuse a sensitive member of a field, as encryption is for the whole field
    const [member] =
        Object.entries(object.table[TABLE].columns).find(
            ([, { definition }]) =>
                definition.classification !== "sensitive" &&
                new schema.Redaction(definition.json).isSecret,
        ) ?? [];
    if (member !== undefined) {
        throw PackageError.of(
            "DEFINITION_INVALID",
            `field '${member}' of object '${object.name}' is invalid: has a sensitive member, which requires a sensitive field`,
        );
    }

    // refuse a sensitive value that a space's file lacks and an import needs
    const [name] =
        Object.entries(object.fields).find(
            ([, field]) => field.isSensitive && field.required && field.restore === "none",
        ) ?? [];
    if (name !== undefined && isInFile(object)) {
        throw PackageError.of(
            "DEFINITION_INVALID",
            `field '${name}' of object '${object.name}' is invalid: requires a value, which a file lacks without restore 'all'`,
        );
    }

    return ObjectDescription.of(object);
}

/** Report whether the file of a space has the type's objects. */
function isInFile(object: ObjectType): boolean {
    // leave out objects that no backup copies, or only with their owner
    const { restore } = object.table[TABLE];
    if (restore === "none" || restore === "owned") {
        return false;
    }

    // leave out objects that live on a device, for a moment, or outside spaces
    const isStored = object.storage !== "local" && object.storage !== "ephemeral";
    const isInSpace = [object.scope]
        .flat()
        .some(
            (scope) =>
                scope !== Scope.universe.id &&
                scope.name !== "account" &&
                !ObjectScope.isBeside(scope, principal.user),
        );

    return isStored && (object.isAnyScope || isInSpace);
}

/** Describe that a type a person creates accepts files, none for a type without files. */
export function describeObjectAccept(
    object: ObjectType,
): NonNullable<DeclarationDescription["provides"]> {
    return object.attaches(file) && object.creation() !== undefined
        ? [{ packageId: object.package.id, name: object.name, accept: [ANY_MEDIA_TYPE] }]
        : [];
}

/** List an object type's terms: its name, relations, permissions and methods. */
export function objectVocabulary(object: ObjectType): Record<string, JsonValue> {
    // define each term by the shape stored rows depend on
    const { name } = object;
    const policy = object.policy.definition;
    const terms: Record<string, JsonValue> = { [name]: { table: object.table[TABLE].sqlName } };
    for (const [relation, declared] of Object.entries(policy.relations)) {
        terms[`${name}/relation/${relation}`] = { subjects: declared.subjects };
    }
    for (const permission of Object.keys(policy.permissions)) {
        terms[`${name}/permission/${permission}`] = {};
    }
    for (const [method, declared] of Object.entries(object.methods)) {
        if (Method.isRouted(declared)) {
            terms[`${name}/method/${method}`] = { kind: declared.kind };
        }
    }

    return terms;
}

/** List an object type's methods as member symbols that read or write the type's table. */
export function objectSymbols(object: ObjectType): graph.MemberSymbol[] {
    const table = object.table[TABLE].sqlName;

    return schema.array(graph.MemberSymbol).parse(
        Object.entries(object.describeMethods().methods).map(([name, described]) => ({
            member: { kind: "method", name, description: described },
            relationships: [
                {
                    kind: described.mutates ? "writes" : "reads",
                    symbol: { kind: "table", name: table },
                },
            ],
        })),
    );
}

/** Plan an object type's method changes between releases for the callers of earlier ones. */
export const compareObject: Comparator = (earlier, later) => {
    // read both releases' methods
    const earlierType = ObjectDescription.parse(earlier.description);
    const laterType = ObjectDescription.parse(later.description);
    const before = earlierType.methods;
    const after = laterType.methods;
    const from = earlier.symbol.package.version;
    const release = later.symbol.package.version;

    // add each new method, and plan each kept one's payloads for earlier callers
    const plans: (() => Plan)[] = [];
    for (const name of Object.keys(after)) {
        const previous = before[name];
        const target = Address.join(METHOD_TARGET, name);
        if (previous === undefined) {
            const step = {
                action: "create",
                target,
                risk: "safe",
                detail: `add method ${name}`,
            } as const;
            plans.push(() => ({ steps: [step] }));
        } else {
            plans.push(...payloadPlans(earlierType, laterType, name, { from, release }));
        }
    }

    // remove the methods the later release no longer serves
    for (const name of Object.keys(before).filter((each) => !Object.hasOwn(after, each))) {
        const step = {
            action: "delete",
            target: Address.join(METHOD_TARGET, name),
            risk: "backward-incompatible",
            detail: `remove method ${name}: earlier callers stay on their release`,
        } as const;
        plans.push(() => ({ steps: [step] }));
    }

    return Plan.join(plans);
};

/** Plan a kept method's input for earlier callers' inputs, and its output for them. */
function payloadPlans(
    earlier: ObjectDescription,
    later: ObjectDescription,
    name: string,
    releases: { readonly from: string; readonly release: string },
): (() => Plan)[] {
    // read the method in both releases
    const target = Address.join(METHOD_TARGET, name);
    const previous = present(
        earlier.methods[name],
        `the method ${name} of release ${releases.from}`,
    );
    const method = present(
        later.methods[name],
        `the method ${name} of release ${releases.release}`,
    );

    // read whether the later release converts earlier callers' inputs: its edition is higher
    const isConverted = Edition.of(method.convert) > Edition.of(previous.convert);

    return [
        () => {
            // refuse a conversion of an edition the earlier release has that the later one changes
            const changed = Edition.changed(previous.convert, method.convert);
            if (changed.length > 0) {
                const detail = `changes the conversion to edition ${changed.join(", ")} that release ${releases.from} has: add a new edition`;
                throw unreachablePlan([{ target: Address.join(target, "input"), detail }]);
            }

            return { steps: [] };
        },
        () =>
            Plan.of({
                target: Address.join(target, "input"),
                before: ObjectDescription.payload(earlier, name, "input"),
                after: ObjectDescription.payload(later, name, "input"),
                release: releases.release,
                compatibility: "backward",
                isConverted,
            }),
        () =>
            Plan.of({
                target: Address.join(target, "output"),
                before: ObjectDescription.payload(earlier, name, "output"),
                after: ObjectDescription.payload(later, name, "output"),
                release: releases.release,
                compatibility: "forward",
                isConverted: false,
            }),
    ];
}
