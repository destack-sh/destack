import { PermissionScope, PRESENT, WILDCARD } from "@destack/access";
import { TABLE } from "@destack/db";
import { type Message, t } from "@destack/locale";
import { PackageId, SandboxName } from "@destack/package";
import { Address, type Step } from "@destack/resource";
import { canonicalize, present, schema } from "@destack/schema";
import type { ObjectTypeReference } from "@destack/sync";
import { AccessPresentation, type Deletion, thingsOf } from "./access.ts";
import type { ObjectType } from "../object/object.ts";

/** What an ability of the sandbox lets an app use. */
type Ability = Pick<AccessPresentation, "title" | "icon" | "actions">;

/** What each ability of the sandbox lets an app use, but those listing what they allow. */
const ABILITIES: { readonly [Name in SandboxName]?: Ability } = {
    process: {
        title: t.context("label")`Programs on the computer`,
        icon: "terminal",
        actions: ["run"],
    },
    server: {
        title: t.context("label")`Connections to the computer`,
        icon: "plug",
        actions: ["receive"],
    },
    camera: { title: t.context("label")`Your camera`, icon: "camera", actions: ["use"] },
    microphone: { title: t.context("label")`Your microphone`, icon: "mic", actions: ["use"] },
    geolocation: { title: t.context("label")`Your location`, icon: "map-pin", actions: ["read"] },
    "display-capture": {
        title: t.context("label")`Your screen`,
        icon: "monitor",
        actions: ["record"],
    },
    "clipboard-read": {
        title: t.context("label")`Your clipboard`,
        icon: "clipboard",
        actions: ["read"],
    },
    fullscreen: {
        title: t.context("label")`Your whole screen`,
        icon: "maximize",
        actions: ["use"],
    },
    midi: { title: t.context("label")`Your MIDI devices`, icon: "piano", actions: ["use"] },
    usb: { title: t.context("label")`Your USB devices`, icon: "usb", actions: ["use"] },
    hid: {
        title: t.context("label")`Your input devices, such as game controllers`,
        icon: "gamepad-2",
        actions: ["use"],
    },
    serial: { title: t.context("label")`Your serial ports`, icon: "cable", actions: ["use"] },
    bluetooth: {
        title: t.context("label")`Your Bluetooth devices`,
        icon: "bluetooth",
        actions: ["use"],
    },
    "screen-wake-lock": {
        title: t.context("label")`Keeps your screen on`,
        icon: "sun",
        actions: [],
    },
    "idle-detection": {
        title: t.context("label")`Sees when you are away`,
        icon: "clock",
        actions: [],
    },
    "local-fonts": {
        title: t.context("label")`Fonts on your device`,
        icon: "type",
        actions: ["read"],
    },
    "window-management": {
        title: t.context("label")`Places windows on all your screens`,
        icon: "app-window",
        actions: [],
    },
    "xr-spatial-tracking": {
        title: t.context("label")`Your virtual and augmented reality devices`,
        icon: "glasses",
        actions: ["use"],
    },
};

/** Where a permission outside the app's own space applies. */
const SCOPES: { readonly [Scope in PermissionScope]?: Message } = {
    account: t`In the whole account`,
    universe: t`Everywhere in Destack`,
    home: t`In the home space`,
};

/** The path of an access step's permission: its package, type and name. */
const PermissionPath = schema.tuple([PackageId, schema.string(), schema.string()]);

/** The type of a column before or after a step, null where it does not exist. */
const ColumnType = schema.looseObject({ type: schema.string() }).nullable();

/** What the steps of a plan ask for and delete, as an approver reads them. */
export const StepDescription = {
    /** Describe what a step of a package's release asks for. */
    access(
        step: Step,
        find: (reference: ObjectTypeReference) => ObjectType | undefined,
    ): AccessPresentation {
        const [kind, ...path] = Address.split(step.target);

        // describe a permission or an ability
        if (kind === "access") {
            return describeAccess(step, path, find);
        } else if (kind === "sandbox") {
            return { ...describeAbility(path), asks: [] };
        }
        // write any other as it is
        else {
            return { title: describeStep(step), actions: [], asks: [], limits: [] };
        }
    },

    /** Describe what a step of a resource deletes. */
    deletions(step: Step, types: readonly ObjectType[]): Deletion[] {
        // find the type whose rows the table stores
        const [kind, table, part] = Address.split(step.target);
        const type = types.find((each) => each.table[TABLE].sqlName === table);
        if (kind !== "table" || type === undefined) {
            return [{ title: describeStep(step), isPartial: false }];
        }
        const things = thingsOf(type);

        // delete every object with its table, whose constraints go first
        if (step.action === "delete" && (part === undefined || part === "constraint")) {
            return [{ ...things, isPartial: false }];
        }

        // delete each removed column's values, and convert those of another type
        const deletions = Object.entries(step.fields ?? {}).flatMap(([column, value]) => {
            // skip a column that is new or of the same type
            const before = ColumnType.parse(value.before);
            const after = ColumnType.parse(value.after);

            return before === null || before.type === after?.type
                ? []
                : [{ ...things, field: labelOf(type, column), isPartial: after !== null }];
        });

        return deletions.length === 0
            ? [{ title: describeStep(step), isPartial: false }]
            : deletions;
    },

    /** List each deletion once, in order. */
    distinct(deletions: readonly Deletion[]): Deletion[] {
        return [...new Map(deletions.map((each) => [canonicalize(each), each])).values()];
    },
};

/** Describe a permission a step asks for. */
function describeAccess(
    step: Step,
    [delegator, scope, ...path]: readonly string[],
    find: (reference: ObjectTypeReference) => ObjectType | undefined,
): AccessPresentation {
    // read the permission from the address
    const parsed = PermissionPath.safeParse(path);
    const permission = parsed.success
        ? { packageId: parsed.data[0], type: parsed.data[1], name: parsed.data[2] }
        : path[1] === PRESENT
          ? PRESENT
          : WILDCARD;
    const described = AccessPresentation.of({ permission }, find);

    // limit it by its condition, each person and its scope
    const condition = step.fields?.["where"]?.after;
    const place = SCOPES[PermissionScope.parse(scope)];
    const limits = [
        ...(condition === undefined ? [] : [AccessPresentation.condition(condition)]),
        ...(delegator === "user" && typeof permission !== "string" ? [t`For each person`] : []),
        ...(place === undefined ? [] : [place]),
    ];

    return { ...described, limits: [...described.limits, ...limits] };
}

/** Describe an ability a step asks for: a listed one with what it allows. */
function describeAbility([ability, allowed = ""]: readonly string[]): Omit<
    AccessPresentation,
    "asks"
> {
    // describe a host, a variable, a command or the directories
    const name = SandboxName.parse(ability);
    if (name === "network") {
        const title = allowed === WILDCARD ? t.context("label")`Any address` : allowed;

        return { title, icon: "globe", actions: ["connect"], limits: [] };
    } else if (name === "env") {
        const limits = [t.context("label")`Environment variable`];

        return { title: allowed, icon: "variable", actions: ["read"], limits };
    } else if (name === "run") {
        const limits = [t.context("label")`Command`];

        return { title: allowed, icon: "terminal", actions: ["run"], limits };
    } else if (name === "files") {
        const title = t.context("label")`The folders you choose`;
        const actions = allowed === "write" ? ["read", "write"] : ["read"];

        return { title, icon: "folder", actions, limits: [] };
    }
    // describe any other by its name
    else {
        return { ...present(ABILITIES[name], `the description of '${name}'`), limits: [] };
    }
}

/** Describe a step without words by its target and its own text. */
function describeStep(step: Step): string {
    return `${step.target}: ${step.detail}`;
}

/** Read the label of the field a column stores, else the column's name. */
function labelOf(type: ObjectType, name: string): Message | string {
    // read the label of the column's property, or of the reference it stores the identifier of
    const [property = name] =
        type.table[TABLE].entries.find(([, column]) => column.definition.name === name) ?? [];

    return type.label(property) ?? type.label(property.replace(/Id$/u, "")) ?? name;
}
