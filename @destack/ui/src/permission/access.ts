import { type RolePermission, WILDCARD } from "@destack/access";
import { AccessLevel, type ObjectType } from "@destack/object";

/** What a role gives on some types: on all of them, on each, and by permission. */
export class TypeAccess {
    /** The object types. */
    readonly types: readonly ObjectType[];
    /** The package a level on all types covers whole, null where it covers these types alone. */
    readonly packageId: RolePermission["packageId"];
    /** Every permission of the role, other apps' included. */
    readonly value: readonly RolePermission[];

    /** Read what some permissions give on some types. */
    constructor(
        types: readonly ObjectType[],
        packageId: RolePermission["packageId"],
        value: readonly RolePermission[],
    ) {
        this.types = types;
        this.packageId = packageId;
        this.value = value;
    }

    /** Report whether some permissions give everything at once, on every type of every package. */
    static isEverything(value: readonly RolePermission[]): boolean {
        return value.some(
            ({ packageId, type, name, mode }) =>
                packageId === null && type === null && name === WILDCARD && mode !== "approval",
        );
    }

    /** Read the level of the app or one of its types, none without access, custom between two. */
    level(type?: ObjectType): AccessLevel | "none" | "custom" {
        // take the level every type has
        const types = type === undefined ? this.types : [type];
        if (types.every((each) => this.#given(each).length === 0)) {
            return "none";
        }

        return (
            AccessLevel.names.find((level) => types.every((each) => this.#isAt(each, level))) ??
            "custom"
        );
    }

    /** List the levels that differ on the app or one of its types, lowest first. */
    levels(type?: ObjectType): readonly AccessLevel[] {
        const types = type === undefined ? this.types : [type];

        return AccessLevel.names.filter((level, index) => {
            const below = AccessLevel.names[index - 1];

            return (
                below === undefined ||
                types.some(
                    (each) =>
                        !isSame(
                            each,
                            AccessLevel.permissions[level],
                            AccessLevel.permissions[below],
                        ),
                )
            );
        });
    }

    /** Give the app or one of its types a level, none to take its access. */
    withLevel(level: AccessLevel | "none", type?: ObjectType): readonly RolePermission[] {
        const names = level === "none" ? [] : AccessLevel.permissions[level];

        return type === undefined
            ? this.#withAll(names)
            : this.#withType(type, onType(type, names));
    }

    /** Report whether a permission is given on a type, by itself or by one that includes it. */
    has(type: ObjectType, name: string): boolean {
        return includes(type, namesOf(this.#given(type)), name);
    }

    /** Report whether a type's permission waits for a manager's approval. */
    isOnApproval(type: ObjectType, name: string): boolean {
        const atOnce = this.#given(type).filter(({ mode }) => mode !== "approval");

        return this.has(type, name) && !includes(type, namesOf(atOnce), name);
    }

    /** Report whether another given permission includes one, so it is not taken alone. */
    isIncluded(type: ObjectType, name: string): boolean {
        const others = this.#given(type).filter((each) => each.name !== name);

        return includes(type, namesOf(others), name);
    }

    /** Give or take one permission on a type. */
    withPermission(type: ObjectType, name: string, isGiven: boolean): readonly RolePermission[] {
        const others = this.#given(type).filter((each) => each.name !== name);
        const own = { ...type.typeReference, name };

        return this.#withType(type, isGiven ? [...others, own] : others);
    }

    /** Read the permissions given on a type, by all types or the type itself. */
    #given(type: ObjectType): readonly RolePermission[] {
        const { packageId, type: name } = type.typeReference;

        return this.value.filter(
            (each) =>
                (each.packageId === null || each.packageId === packageId) &&
                (each.type === null || each.type === name) &&
                (each.name === WILDCARD || type.grantable.includes(each.name)),
        );
    }

    /** Report whether a type's permissions are those of a level, all of them at once. */
    #isAt(type: ObjectType, level: AccessLevel): boolean {
        const given = this.#given(type);
        const isAtOnce = given.every(({ mode }) => mode !== "approval");

        return isAtOnce && isSame(type, namesOf(given), AccessLevel.permissions[level]);
    }

    /** Give every type some permissions, in place of what each has. */
    #withAll(names: readonly string[]): readonly RolePermission[] {
        // write out a wildcard, as a role stores each permission by its name
        const given = names.includes(WILDCARD)
            ? [...new Set(this.types.flatMap(({ grantable }) => grantable))]
            : names;

        // give them on the whole package, also on the types it adds later, else on each type
        const { packageId } = this;
        const own =
            packageId === null
                ? this.types.flatMap((type) => onType(type, given))
                : given.map((name): RolePermission => ({ packageId, type: null, name }));

        return [...this.value.filter((each) => !this.#covers(each)), ...own];
    }

    /** Give one type some permissions, the others keeping theirs. */
    #withType(type: ObjectType, given: readonly RolePermission[]): readonly RolePermission[] {
        // keep what all types have where the type still has it, else write it out on each other type
        const shared = this.value.filter((each) => this.#covers(each) && each.type === null);
        const names = namesOf(given.filter(({ mode }) => mode !== "approval"));
        const isKept = shared.every(
            (each) => given.includes(each) || includes(type, names, each.name),
        );
        const kept = isKept ? shared : [];
        const written = this.types.flatMap((each) =>
            (each === type ? given : this.#given(each))
                .filter(({ name }) => !kept.some((every) => every.name === name))
                .map((permission) => ({ ...permission, ...each.typeReference })),
        );
        const others = this.value.filter((each) => !this.#covers(each));

        // give all types the level each of them has
        const next = new TypeAccess(this.types, this.packageId, [...others, ...kept, ...written]);
        const level = next.level();

        return level === "custom" ? next.value : next.withLevel(level);
    }

    /** Report whether a permission is about these types alone. */
    #covers(permission: RolePermission): boolean {
        return permission.type === null
            ? permission.packageId !== null && permission.packageId === this.packageId
            : this.types.some((type) =>
                  type.isTypeOf({
                      packageId: permission.packageId ?? type.typeReference.packageId,
                      type: permission.type ?? type.typeReference.type,
                  }),
              );
    }
}

/** List the names of some permissions. */
function namesOf(permissions: readonly RolePermission[]): readonly string[] {
    return permissions.map(({ name }) => name);
}

/** Give a type those of some permissions it takes, each by its name for a wildcard. */
function onType(type: ObjectType, names: readonly string[]): readonly RolePermission[] {
    return type.grantable
        .filter((name) => names.includes(WILDCARD) || names.includes(name))
        .map((name) => ({ ...type.typeReference, name }));
}

/** Report whether some permissions of a type include one, as editing includes viewing. */
function includes(type: ObjectType, given: readonly string[], name: string): boolean {
    return (
        given.includes(WILDCARD) ||
        given.includes(name) ||
        type
            .terms(name)
            .some((term) => term.kind === "permission" && includes(type, given, term.name))
    );
}

/** Report whether two sets of permissions allow the same on a type. */
function isSame(type: ObjectType, left: readonly string[], right: readonly string[]): boolean {
    // compare what each side gives of the permissions the type takes
    const one = namesOf(onType(type, left));
    const other = namesOf(onType(type, right));

    return type.grantable.every(
        (name) => includes(type, one, name) === includes(type, other, name),
    );
}
