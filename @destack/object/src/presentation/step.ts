import { PermissionScope, PRESENT, WILDCARD } from "@destack/access";
import { TABLE } from "@destack/db";
import { argument, Message, t } from "@destack/locale";
import { PackageId, SandboxName } from "@destack/package";
import { Address, type Step } from "@destack/resource";
import { canonicalize, schema } from "@destack/schema";
import type { ObjectTypeReference } from "@destack/sync";
import { ObjectDescription } from "../object/description.ts";
import type { ObjectType } from "../object/object.ts";

/** What a step does in the reader's words, or its own text without any. */
export const StepText = schema.union([Message, schema.string()]);
/** What a step does in the reader's words, or its own text without any. */
export type StepText = schema.Infer<typeof StepText>;

/** What each ability of the sandbox lets an app do, but those listing what they allow. */
const ABILITIES: { readonly [Name in SandboxName]?: Message } = {
    process: t`Run as a program on the computer`,
    server: t`Receive connections on the computer`,
    camera: t`Use your camera`,
    microphone: t`Use your microphone`,
    geolocation: t`See your location`,
    "display-capture": t`Record your screen`,
    "clipboard-read": t`Read your clipboard`,
    fullscreen: t`Fill your screen`,
    midi: t`Use your MIDI devices`,
    usb: t`Use your USB devices`,
    hid: t`Use your input devices, such as game controllers`,
    serial: t`Use your serial ports`,
    bluetooth: t`Use your Bluetooth devices`,
    "screen-wake-lock": t`Keep your screen on`,
    "idle-detection": t`See when you are away`,
    "local-fonts": t`See the fonts on your device`,
    "window-management": t`Place windows on all your screens`,
    "xr-spatial-tracking": t`Use your virtual and augmented reality devices`,
};

/** Where a permission outside the app's own space applies. */
const SCOPES: { readonly [Scope in PermissionScope]?: Message } = {
    account: t`${argument("permission")}, across the account`,
    universe: t`${argument("permission")}, everywhere in Destack`,
    home: t`${argument("permission")}, in the home space`,
};

/** The path of an access step's permission: its package, type and name. */
const PermissionPath = schema.tuple([PackageId, schema.string(), schema.string()]);

/** The type of a column before or after a step, null where it does not exist. */
const ColumnType = schema.looseObject({ type: schema.string() }).nullable();

/** What the steps of a plan ask for and delete, as an approver reads them. */
export const StepDescription = {
    /** Describe what a step of a package's release asks for. */
    request(
        step: Step,
        find: (reference: ObjectTypeReference) => ObjectType | undefined,
    ): StepText {
        const [kind, ...path] = Address.split(step.target);
        const text =
            kind === "access"
                ? describeAccess(step, path, find)
                : kind === "sandbox"
                  ? describeAbility(path)
                  : undefined;

        return text ?? describeStep(step);
    },

    /** Describe what a step of a resource deletes: a table, or values of its fields. */
    deletions(step: Step, types: readonly ObjectType[]): StepText[] {
        // find the type whose rows the table stores
        const [kind, table, part] = Address.split(step.target);
        const type = types.find((each) => each.table[TABLE].sqlName === table);
        if (kind !== "table" || type === undefined) {
            return [describeStep(step)];
        }
        const objects = { ...type.title, values: { count: 2 } };

        // delete every object with its table, whose constraints go first
        if (step.action === "delete" && (part === undefined || part === "constraint")) {
            return [{ ...t`Delete all ${argument("objects")}`, values: { objects } }];
        }

        // delete each removed column's values, and convert those of another type
        const texts = Object.entries(step.fields ?? {}).flatMap(([column, value]): StepText[] => {
            // skip a column that is new or of the same type
            const before = ColumnType.parse(value.before);
            const after = ColumnType.parse(value.after);
            if (before === null || before.type === after?.type) {
                return [];
            }

            // name the field by its label
            const values = { field: labelOf(type, column), objects };

            return after === null
                ? [
                      {
                          ...t`Delete the field “${argument("field")}” of all ${argument("objects")}`,
                          values,
                      },
                  ]
                : [
                      {
                          ...t`Convert the field “${argument("field")}” of all ${argument("objects")}, which can lose values`,
                          values,
                      },
                  ];
        });

        return texts.length === 0 ? [describeStep(step)] : texts;
    },

    /** Keep each text once, in order. */
    distinct(texts: readonly StepText[]): StepText[] {
        return [...new Map(texts.map((text) => [canonicalize(text), text])).values()];
    },
};

/** Describe a permission a step asks for, absent for an unknown type. */
function describeAccess(
    step: Step,
    [delegator, scope, ...path]: readonly string[],
    find: (reference: ObjectTypeReference) => ObjectType | undefined,
): StepText | undefined {
    // read the permission from the address
    const parsed = PermissionPath.safeParse(path);
    const permission = parsed.success
        ? { packageId: parsed.data[0], type: parsed.data[1], name: parsed.data[2] }
        : path[1] === PRESENT
          ? PRESENT
          : WILDCARD;
    const described = ObjectDescription.explain(permission, (reference) => {
        const type = find(reference);

        return type === undefined ? undefined : ObjectDescription.of(type);
    });
    if (described === undefined) {
        return undefined;
    }

    // limit it by its condition, each person and its scope
    const condition = step.fields?.["where"]?.after;
    const limits = [
        condition === undefined
            ? undefined
            : {
                  ...t`${argument("permission")}, where ${argument("condition")}`,
                  values: { condition: canonicalize(condition) },
              },
        delegator === "user" && typeof permission !== "string"
            ? t`${argument("permission")}, for each person`
            : undefined,
        SCOPES[PermissionScope.parse(scope)],
    ];

    return limits.reduce<Message>(
        (text, limit) =>
            limit === undefined
                ? text
                : { ...limit, values: { ...limit.values, permission: text } },
        described,
    );
}

/** Describe an ability a step asks for: a listed one with what it allows. */
function describeAbility([ability, allowed = ""]: readonly string[]): StepText | undefined {
    // describe a host, a variable, a command or the directories
    const name = SandboxName.parse(ability);
    if (name === "network") {
        return allowed === WILDCARD ? t`Connect to any address` : t`Connect to ${allowed}`;
    } else if (name === "env") {
        return t`Read the environment variable ${allowed}`;
    } else if (name === "run") {
        return t`Run the command ${allowed}`;
    } else if (name === "files") {
        return allowed === "write"
            ? t`Read and change the folders you choose`
            : t`Read the folders you choose`;
    }
    // describe any other by its name
    else {
        return ABILITIES[name];
    }
}

/** Describe a step without words by its target and its own text. */
function describeStep(step: Step): string {
    return `${step.target}: ${step.detail}`;
}

/** Read the label of the field a column stores, else the column's name. */
function labelOf(type: ObjectType, name: string): StepText {
    // read the label of the column's property, or of the reference it stores the identifier of
    const [property = name] =
        type.table[TABLE].entries.find(([, column]) => column.definition.name === name) ?? [];

    return type.label(property) ?? type.label(property.replace(/Id$/u, "")) ?? name;
}
