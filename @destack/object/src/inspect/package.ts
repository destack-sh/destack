import { Failure } from "@destack/error";
import { PackageError } from "@destack/package";
import { isContractProcedure } from "@orpc/contract";
import type { ProcedureRouter } from "../procedure/index.ts";
import { Address, Plan, type Comparator, type Step } from "@destack/resource";
import {
    type GrantDeclaration,
    PermissionScope,
    PermissionSet,
    PRESENT,
    WILDCARD,
} from "@destack/access";
import { canonicalize, Version } from "@destack/schema";
import { PackageDescription } from "../declare/description.ts";
import { invitation } from "../access/invitation.ts";
import { relationship } from "../access/relationship.ts";
import { comment } from "../comment/comment.ts";
import { revision } from "../history/revision.ts";
import { ObjectType } from "../object/object.ts";
import { cover } from "../cover/cover.ts";
import { Action } from "../declare/action.ts";
import type { Package, PackageIdentity } from "../declare/package.ts";
import { compareSandbox } from "./sandbox.ts";

/** The address of the oldest caller release a package serves in its release plans. */
const SINCE_TARGET = "since";

/** The address of a package's mounts in its release plans. */
const MOUNT_TARGET = "mount";

/** The address of the permissions a package asks of the space in its release plans. */
const ACCESS_TARGET = "access";

/** The delegators a package asks, in plan order. */
const DELEGATORS = ["space", "user"] as const;

/** The phrase a plan step uses for each delegator. */
const ASKED_FOR: Record<(typeof DELEGATORS)[number], string> = {
    space: "",
    user: " for each person",
};

/** The types that attach themselves to the objects of every package. */
const ATTACHING: readonly ObjectType[] = [comment, invitation, cover, relationship, revision];

/** Describe a package: its objects, mounts and views. */
export function describePackage(handle: Package & PackageIdentity): PackageDescription {
    // refuse an object type whose members or traits it cannot serve
    const objects = Object.values(handle.objects);
    const types = objects.filter((object) => object instanceof ObjectType);
    const attaching = ATTACHING.filter((type) => !types.some((each) => each.same(type)));
    for (const object of objects) {
        try {
            // take the attachments a space adds, as it serves the object with them
            const composed = ObjectType.compose([...types, ...attaching]);
            const served = composed[types.findIndex((each) => each === object)] ?? object;
            served.requireValid();
        } catch (error) {
            const { message } = Failure.of(error);
            throw PackageError.of(
                "DEFINITION_INVALID",
                `object ${object.name} is invalid: ${message}`,
                {
                    cause: error,
                },
            );
        }
    }

    // refuse an action of a layout that the package does not declare
    requireLayoutActions(types, Object.values(handle.actions));

    // refuse a mount answering below an object's routes, which would take its calls
    const roots = new Set<string | undefined>();
    const routers: ProcedureRouter[] = objects.map((object) => object.procedures);
    for (let router = routers.pop(); router !== undefined; router = routers.pop()) {
        // take a procedure's first path segment, and walk a nested router
        if (isContractProcedure(router)) {
            roots.add(router["~orpc"].route.path?.split("/")[1]);
        } else {
            routers.push(...Object.values(router));
        }
    }
    const shadowing = Object.values(handle.mounts)
        .map((mount) => mount.path)
        .find((path) => roots.has(path.split("/")[1]));
    if (shadowing !== undefined) {
        throw PackageError.of(
            "DEFINITION_INVALID",
            `mount path '${shadowing}' is invalid: overlaps an object's routes`,
        );
    }

    return PackageDescription.parse({
        title: handle.title,
        description: handle.description,
        icon: handle.icon,
        color: handle.color,
        ...(handle.since === undefined ? {} : { since: handle.since }),
        objects: Object.fromEntries(
            Object.entries(handle.objects).map(([route, { typeReference }]) => [
                route,
                typeReference,
            ]),
        ),
        protocols: handle.protocols.map((each) => each.id),
        mounts: Object.fromEntries(
            Object.values(handle.mounts).map((mount) => [mount.name, { path: mount.path }]),
        ),
        views: Object.keys(handle.views),
        capabilities: handle.capabilities,
        errors: handle.errors.describe(),
    });
}

/** Refuse a layout with an action of a package's own types that the package does not declare. */
function requireLayoutActions(types: readonly ObjectType[], actions: readonly Action[]): void {
    // list the actions the package declares, and those its types derive
    const derived = types.flatMap((each) => each.listedActions);
    const names = new Set([...actions, ...derived].map(({ name }) => name));

    // leave an action of another package, which shows where its package is installed
    const prefixes = types.map((each) => Action.nameOf(each, ""));
    for (const type of types) {
        for (const layout of type.presentation.layouts ?? []) {
            const unknown = layout.actions?.find(
                (name) => !names.has(name) && prefixes.some((prefix) => name.startsWith(prefix)),
            );
            if (unknown !== undefined) {
                throw PackageError.of(
                    "DEFINITION_INVALID",
                    `action '${unknown}' of layout '${layout.name}' in object '${type.name}' is invalid: the package declares '${[...names].toSorted().join(", ")}'`,
                );
            }
        }
    }
}

/** Plan a package's caller, mount, access and sandbox changes between releases. */
export const comparePackage: Comparator = (earlier, later) => {
    // read what the space approves at both releases
    const before = PackageDescription.parse(earlier.description);
    const after = PackageDescription.parse(later.description);
    const approved = PackageDescription.approval(before, earlier.symbol.package.id);
    const approving = PackageDescription.approval(after, later.symbol.package.id);

    return Plan.join([
        () => compareSince(before.since, after.since),
        () => compareMounts(before.mounts, after.mounts),
        () => compareAccess(approved, approving),
        () => compareSandbox(PackageDescription.sandbox(before), PackageDescription.sandbox(after)),
    ]);
};

/** Plan the access and the abilities that a package requests on its first install. */
export function planAccess(description: PackageDescription, packageId: string): Plan {
    return Plan.join([
        () => compareAccess({}, PackageDescription.approval(description, packageId)),
        () => compareSandbox({}, PackageDescription.sandbox(description)),
    ]);
}

/** Plan a grant for each new permission a release asks for. */
function compareAccess(approved: GrantDeclaration, approving: GrantDeclaration): Plan {
    const steps = DELEGATORS.flatMap((delegator) =>
        PermissionScope.options.flatMap((scope): Step[] => {
            // take what each release asks in the scope
            const before: PermissionSet = approved[delegator] ?? {};
            const after: PermissionSet = approving[delegator] ?? {};
            const earlier = before[scope] ?? [];
            const later = after[scope] ?? [];
            const target = (...path: string[]) =>
                Address.join(ACCESS_TARGET, delegator, scope, ...path);
            const reach = ASKED_FOR[delegator] + (scope === "space" ? "" : ` in its ${scope}`);

            // grant the wildcard when it is new
            if (later === WILDCARD) {
                return earlier === WILDCARD
                    ? []
                    : [
                          {
                              action: "grant",
                              target: target(WILDCARD),
                              risk: "privileged",
                              detail: `request every permission${reach}`,
                          },
                      ];
            }

            // read what the earlier release asks
            const asked = new Set(
                earlier === WILDCARD ? [] : earlier.map((each) => PermissionSet.key(each)),
            );

            // grant each other permission, but one asked without a condition before
            const added = later.filter(
                (each) =>
                    !asked.has(PermissionSet.key(each)) &&
                    (each === PRESENT ||
                        !asked.has(PermissionSet.key(PermissionSet.permission(each)))),
            );

            return earlier === WILDCARD
                ? []
                : added.map((each) => {
                      // request PRESENT
                      if (each === PRESENT) {
                          return {
                              action: "grant",
                              target: target(WILDCARD, PRESENT),
                              risk: "privileged",
                              detail: `request ${PRESENT} on every type${reach}`,
                          };
                      }

                      // request every permission of a package
                      const permission = PermissionSet.permission(each);
                      if (!("type" in permission)) {
                          return {
                              action: "grant",
                              target: target(permission.packageId, WILDCARD),
                              risk: "privileged",
                              detail: `request every permission on '${permission.packageId}'${reach}`,
                          };
                      }

                      // request one type's permission, with its condition
                      const { packageId, type, name } = permission;
                      const where = "where" in each ? ` where ${canonicalize(each.where)}` : "";

                      return {
                          action: "grant",
                          target: target(packageId, type, name),
                          risk: "privileged",
                          detail: `request ${name} on ${type}${where}${reach}`,
                          ...("where" in each
                              ? { fields: { where: { before: null, after: each.where } } }
                              : {}),
                      };
                  });
        }),
    );

    return { steps };
}

/** Plan raising the oldest caller release a package serves, which earlier callers lose. */
function compareSince(before: string | undefined, after: string | undefined): Plan {
    // refuse earlier callers no longer served
    const isRaised =
        before === undefined || (after !== undefined && Version.compare(after, before) > 0);
    if (after === undefined || !isRaised) {
        return { steps: [] };
    }
    const detail = `serve callers from ${after}: earlier callers stay on their release`;

    return {
        steps: [{ action: "update", target: SINCE_TARGET, risk: "backward-incompatible", detail }],
    };
}

/** Plan the mount changes between releases for the callers of earlier ones. */
function compareMounts(
    before: PackageDescription["mounts"],
    after: PackageDescription["mounts"],
): Plan {
    // plan each mount either release declares
    const names = new Set([...Object.keys(before), ...Object.keys(after)]);
    const steps = [...names].toSorted().flatMap((name): Step[] => {
        // read the mount in both releases
        const previous = before[name];
        const next = after[name];
        const target = Address.join(MOUNT_TARGET, name);

        // add a new mount
        if (previous === undefined) {
            return [{ action: "create", target, risk: "safe", detail: `add mount ${name}` }];
        }
        // remove a mount
        else if (next === undefined) {
            return [
                {
                    action: "delete",
                    target,
                    risk: "backward-incompatible",
                    detail: `remove mount ${name}`,
                },
            ];
        }
        // move a mount to another path
        else if (previous.path !== next.path) {
            return [
                {
                    action: "update",
                    target,
                    risk: "backward-incompatible",
                    detail: `move mount ${name} from ${previous.path} to ${next.path}`,
                },
            ];
        }
        // skip an unchanged mount
        else {
            return [];
        }
    });

    return { steps };
}
