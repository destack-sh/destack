import type { BlobStore, DatabaseConnection } from "@destack/db/database";
import type { Runtime } from "../runtime/runtime.ts";
import type { Binder } from "../resource/binding.ts";
import type { PackageId } from "@destack/package";
import {
    Installation,
    installation,
    build,
    installationRevision,
    Build,
    DEPLOY_CONDITION,
    InstallationPresentation,
    PLAN_CONDITION,
} from "@destack/installation/object";
import type accountPackage from "@destack/account/package";
import type { ObjectClient, ObjectsOf } from "@destack/object/client";
import { Plan } from "@destack/resource";
import { setting } from "@destack/setting/object";
import { ObjectTypeReference, Scope, Subject } from "@destack/sync";
import { canonicalize, nth, present, schema } from "@destack/schema";
import {
    WILDCARD,
    GrantDeclaration,
    InstallationId,
    PermissionReference,
    PermissionScope,
    PermissionSet,
    principal,
} from "@destack/access";
import type { Relation } from "@destack/db";
import type { Snapshot } from "@destack/db/database";
import { STATE_ATTRIBUTE } from "@destack/environment";
import {
    type MethodCall,
    type MethodCallOf,
    ObjectController,
    type ObjectReconciliation,
    type ObjectType,
    type ObjectWatch,
    PackageDescription,
    Report,
    type ResourceType,
    type ResultOf,
    claimTable,
    InstallationSource,
    type RowShape,
    Shape,
    SYNCED,
} from "@destack/object";
import { Account, account, claim, Space, space } from "@destack/account/object";
import { channel } from "@destack/registry/object";
import { quota, subscription } from "@destack/finance/object";
import { ViewDescription } from "@destack/package/manifest";
import { InstallationController } from "./controller.ts";
import { Rollout } from "./rollout.ts";
import type { TokenIssuer } from "@destack/access/token";
import { InstallationError } from "@destack/installation/error";
import { InstallationTarget, type RevisionOptions } from "./target.ts";

/** The options a machine serves installations with. */
export interface InstallationOptions extends RevisionOptions {
    /** The kinds of objects bindings target. */
    readonly binder: Binder;
    /** The server runtimes the machine runs, in preference order. */
    readonly runtimes: readonly Runtime[];
    /** Whether the machine checks capabilities' features against their accounts' entitlements. */
    readonly isEnforcingEntitlements: boolean;
    /** The space's database, with the replicas of its account's entitlements. */
    readonly database: DatabaseConnection;
    /** The space's blobs, storing the states its revisions require. */
    readonly blobs: BlobStore;
    /** The types every space knows beside those it serves, which descriptions refer to. */
    readonly known: readonly ObjectType[];
    /** The objects of the resource kinds the machine serves. */
    readonly resources: readonly ResourceType<typeof space>[];
    /** The account package, reading the home a person opens views in. */
    readonly accounts: Pick<ObjectClient<ObjectsOf<typeof accountPackage>>, "user">;
    /** The space's token issuer, signing the tokens installations are granted. */
    readonly issuer: TokenIssuer;
}

/** Implement installations: create, update and delete them, and grant tokens. */
export function implementInstallations(options: InstallationOptions) {
    return installation.implement({
        // plan each installation once its spec changes, and resolve each space's required packages
        controllers: [planController(options), resolveController(options)],
        methods: {
            create: async (call, next) => {
                // identify it by its scope and name, as readers derive it
                const id = await InstallationId.of(
                    { id: call.scope },
                    call.input.name,
                    call.environment.crypto,
                );
                const machine = machineOf(call.input.source);

                return await next(call.identify(id).with({ input: { ...call.input, machine } }));
            },
            update: async (call, next) => {
                // record its spec, with the machine of a checkout it selects
                const { source } = call.input;
                const updated = await next(
                    source === undefined
                        ? call
                        : call.with({ input: { ...call.input, machine: machineOf(source) } }),
                );

                // record a person updating it as the submitter, who consents to what the revision requests
                const { subject } = call.caller;
                const submitted = principal.user.is(subject)
                    ? { submittedBy: Subject.object(subject) }
                    : {};

                // leave a changed source unresolved, which its reconcile resolves again
                const isMoved =
                    source !== undefined &&
                    canonicalize(source) !== canonicalize(call.target.source);
                const unresolved = isMoved
                    ? { version: null, declarations: null, failure: null }
                    : {};
                const fields = { ...submitted, ...unresolved };
                if (Object.keys(fields).length > 0) {
                    await call.observe(installation, updated, { fields }, DEPLOY_CONDITION);
                }

                return { ...updated, ...fields };
            },
            delete: async (call, next) => {
                // uninstall anything while the space is deleted, as that removes every installation
                const [row] = await call.read(space).findMany({
                    where: { id: schema.identifier("space").parse(call.target.scope) },
                });
                const { home, deletedAt } = present(row, `the row of ${call.target.scope}`);
                if (deletedAt !== null) {
                    return next(call);
                }

                // refuse uninstalling the space's Home or one another requires
                refuseHome(call.target, home.packageId);
                await refuseDependents(call, call.target, options);

                // remove it, which its space's plan follows by removing what only it required
                return await next(call);
            },
            open: async (call) => open(call, call.target, options),
            resources: async (call) => {
                // read the resources it manages, owns or binds
                const found = await Installation.resources(call, options.resources, call.target);

                return found.map(({ object, row }) => ({
                    type: object.name,
                    id: row.id,
                    name: row.name,
                    cause: object.cause(row),
                }));
            },
            plan: async (call) => {
                // join the plans the installation and its managed, owned or bound resources wait on
                const rollout = await Rollout.read(call, options.resources, call.target);
                const plan = rollout.plan();
                const digest = await Plan.digest(plan, call.environment.crypto);

                return { plan, digest, approval: await rollout.find(call, digest) };
            },
            reconcile: {
                prepare: async (call) => {
                    // resolve the row its source names and pull a release it follows onto the machine
                    const reader: Pick<Snapshot, "read"> = { read: (table) => call.read(table) };
                    const selected = new InstallationTarget(call.target, options.space);
                    const resolved = await selected.resolve(reader);
                    const pulled = await options.space.machine.scope.span(
                        "destack.installation.pull",
                        selected.attributes,
                        async () => await resolved?.pull(reader),
                    );

                    return {
                        resolved: resolved === undefined ? null : { version: resolved.row.version },
                        pulled: pulled?.image ?? null,
                    };
                },
                handle: async (call) => {
                    // present one nothing has applied yet as its pulled release's package does
                    const { prepared } = call;
                    const { pulled } = prepared;
                    if (pulled !== null && Installation.revision(call.target) === null) {
                        const root = await options.space.root(call.target.packageId, pulled);
                        const presentation = await InstallationPresentation.of(root);
                        const fields = { ...presentation };
                        await call.observe(installation, call.target, { fields }, DEPLOY_CONDITION);
                    }

                    // run the row its source resolved to, leaving one waiting while it is unpublished
                    const resolved =
                        prepared.resolved === null
                            ? undefined
                            : new InstallationTarget(
                                  { ...call.target, version: prepared.resolved.version },
                                  options.space,
                              );

                    // select the target, removing a deleted one whatever its source resolves to
                    const target =
                        call.target.deletedAt === null
                            ? await new InstallationTarget(call.target, options.space).select(
                                  call,
                                  resolved,
                              )
                            : call.target;
                    if (target === undefined) {
                        return stored(call);
                    }

                    // record a pulled release as the space's build, which it runs unless the call requests another
                    const application = new InstallationController(target, options);
                    const built =
                        pulled === null ? undefined : await application.record(call, pulled);
                    const runs = call.input.build ?? built?.id;

                    // reconcile it at the build it runs
                    await application.reconcile(call, runs);

                    return stored(call);
                },
            },
            deploy: async (call) => {
                // apply the revision it targets
                await new InstallationController(call.target, options).deploy(call);

                // ask the space to roll out the waiting plan, and record it
                if (call.target.deletedAt === null) {
                    const current = await stored(call);
                    const rollout = await Rollout.read(call, options.resources, current);
                    const asked = await rollout.request(call);
                    if (asked !== undefined) {
                        await call.update({ rollout: asked });
                    }
                }

                return {};
            },
            declare: async (call) => {
                // record what the checkout's server declares
                const { input } = call;
                switch (input.outcome) {
                    case "served":
                        return call.update({
                            declarations: input.declarations,
                            failure: null,
                            savedAt: call.now,
                        });
                    case "saved":
                        return call.update({ savedAt: call.now });
                    case "failed":
                        return call.update({ declarations: null, failure: input.failure });
                }
            },
            follow: (call) => call.update({ hostImage: call.input.hostImage }),
            approve: async (call) => {
                // accept each plan waiting as the approver reviewed them
                const rollout = await Rollout.read(call, options.resources, call.target);
                await rollout.approve(call.input.plan, call);

                return stored(call);
            },
        },
    });
}

/** Follow each installation's channel: its package's claim, then the channel at its home. */
export function followChannels(host: Subject): readonly RowShape[] {
    return [
        // follow the package's claim at the universe as the host, which finds its publisher
        Shape.per(installation, {
            parameters: async () => undefined,
            shape: async (row) =>
                InstallationSource.channel(row.source) === undefined
                    ? undefined
                    : {
                          scope: Scope.universe.id,
                          subject: host,
                          queries: [
                              claim.query({ scopes: "every", where: { objectId: row.packageId } }),
                          ],
                      },
        }),
        // follow the channel at the publisher's home once the claim arrived
        Shape.per(installation, {
            parameters: async () => undefined,
            reads: [claimTable],
            shape: async (row, _parameters, view) => {
                // read the active claim of a followed channel's package
                const name = InstallationSource.channel(row.source);
                if (name === undefined) {
                    return undefined;
                }
                const claimed = await view.read(claimTable).findFirst({
                    where: { objectId: row.packageId, state: "active" },
                });

                return claimed === undefined
                    ? undefined
                    : {
                          scope: Account.home(account.identifier(claimed.owner)),
                          queries: [
                              // with the package and release it refers to, which its row requires
                              channel.query({
                                  scopes: "every",
                                  where: { parent: { id: row.packageId }, name },
                                  with: { parent: true, release: true },
                              }),
                          ],
                      };
            },
        }),
    ];
}

/** Read a call's installation after its writes. */
async function stored(call: MethodCall & { readonly target: Installation }): Promise<Installation> {
    const read = await call.read(installation.table).findFirst({ where: { id: call.target.id } });

    return present(read, `the installation ${call.target.id}`);
}

/** Plan each installation once its spec, what it follows or its space's limits change. */
function planController(options: InstallationOptions): ObjectController<typeof installation> {
    return {
        name: PLAN_CONDITION,
        reads: planWatches(options.binder.targets()),
        reconcile: async (reconciliation) => planInstallation(reconciliation, options),
    };
}

/** Install the packages a space's installations require, and remove those nothing requires. */
function resolveController(options: InstallationOptions): ObjectController<typeof installation> {
    return {
        name: "resolve",
        by: ["scope"],
        reads: [
            { table: installation.table, fields: ["desiredId", "deletedAt"], isObserving: true },
        ],
        reconcile: async (reconciliation) => {
            const [row] = reconciliation.rows;
            if (row !== undefined) {
                await resolve(row.scope, reconciliation, options);
            }
        },
    };
}

/** Plan an installation: target its revision, failing the pass on a transient failure. */
async function planInstallation(
    reconciliation: ObjectReconciliation<typeof installation>,
    options: InstallationOptions,
): Promise<void> {
    // plan it, leaving one removed since or released by its plan
    const [row] = reconciliation.rows;
    if (row === undefined || row.released.includes(PLAN_CONDITION)) {
        return;
    }
    const failure = await planOne(row, reconciliation, options);

    // fail the pass by a transient failure, so the loop retries it
    if (failure !== undefined) {
        throw failure;
    }
}

/** Plan one installation, recording its plan or lasting failure, and answer a transient one. */
async function planOne(
    target: Installation,
    reconciliation: ObjectReconciliation<typeof installation>,
    options: InstallationOptions,
): Promise<Error | undefined> {
    // target its revision and record the plan in one mutation
    const { scope: telemetry } = options.space.machine;
    const { attributes } = new InstallationTarget(target, options.space);
    const planned: Report = { decision: { status: "true", reason: SYNCED, message: "" } };
    const observe = Report.isRecorded(target, planned, PLAN_CONDITION)
        ? []
        : [Report.call(installation, target, planned, PLAN_CONDITION)];
    try {
        await telemetry.span("destack.installation.plan", attributes, () =>
            reconciliation.mutate([
                installation.call("reconcile", installation.target(target)),
                ...observe,
            ]),
        );

        // release an uninstall
        if (target.deletedAt !== null) {
            await reconciliation.mutate([
                installation.call("finalize", {
                    ...installation.target(target),
                    finalizer: PLAN_CONDITION,
                }),
            ]);
        }

        return undefined;
    } catch (error) {
        return await InstallationController.fail(error, target, reconciliation, telemetry);
    }
}

/** Install the packages a space's installations require, and remove the ones nothing requires. */
async function resolve(
    scope: string,
    reconciliation: ObjectReconciliation<typeof installation>,
    options: InstallationOptions,
): Promise<void> {
    // read the space's installations, what they require, and what is missing or unrequired
    const snapshot = reconciliation.database.snapshot();
    const { installed, requirements } = await options.space.requirements(snapshot);
    const resolved = Installation.resolve(installed, requirements);
    // keep automatic installations while any live one is still unplanned and its requirements are unknown
    const isSettled = installed.every((row) => row.desired !== null);
    const unrequired = isSettled ? resolved.unrequired : [];
    if (resolved.missing.length + unrequired.length === 0) {
        return;
    }

    // expand missing distribution packages transitively so one mutation installs the whole closure
    const { distribution } = options.space.machine;
    const known = new Set<PackageId>([
        ...installed.map((row) => row.packageId),
        ...resolved.missing.map((requirement) => requirement.package.id),
    ]);
    const missing = [...resolved.missing];
    for (let index = 0; index < missing.length; index += 1) {
        const current = nth(missing, index);
        const shipped = distribution.release(current.package.id);
        if (shipped === undefined || !(await options.space.isPulled(shipped.image))) {
            continue;
        }
        const dependencies = await InstallationTarget.dependencies(shipped.image, options.space);
        for (const dependency of dependencies) {
            if (!known.has(dependency.package.id)) {
                known.add(dependency.package.id);
                missing.push({ by: current.by, package: dependency.package });
            }
        }
    }

    // install the missing: the distribution's release of a package it has, else the requiring build's
    const installs = missing.map((requirement) => {
        const { id, name, version } = requirement.package;
        const source =
            distribution.release(id) === undefined
                ? ({ kind: "release", version } as const)
                : ({ kind: "distribution" } as const);

        return installation.call("create", {
            ...installation.in(scope),
            packageId: id,
            name: name.slice(name.lastIndexOf("/") + 1),
            source,
            kind: "automatic",
        });
    });
    const removals = unrequired.map((row) => installation.call("delete", installation.target(row)));

    // log what the space installs and removes as a change of its state, then apply both in one mutation
    options.space.machine.scope.log.info("destack.installation.resolved", {
        [STATE_ATTRIBUTE]: `space ${scope}`,
        "destack.installation.requirements": requirements.map(
            (each) => `${each.by.name} requires ${each.package.name}`,
        ),
        "destack.installation.missing": missing.map((each) => each.package.name),
        "destack.installation.unrequired": unrequired.map((each) => each.name),
    });
    await reconciliation.mutate([...installs, ...removals]);
}

/** Refuse uninstalling the space's Home, which only deleting the space removes. */
function refuseHome(target: Installation, home: PackageId): void {
    if (target.packageId === home) {
        throw InstallationError.of(
            "HOME_BLOCKED",
            `cannot uninstall '${target.name}': it is the space's Home, removed only with the space`,
        );
    }
}

/** Refuse uninstalling an installation another requires. */
async function refuseDependents(
    call: MethodCall,
    target: Installation,
    options: Pick<InstallationOptions, "space">,
): Promise<void> {
    const { requirements } = await options.space.requirements({
        read: (table) => call.read(table),
    });
    const dependent = requirements.find(
        (requirement) =>
            requirement.package.id === target.packageId && requirement.by.id !== target.id,
    )?.by;
    if (dependent !== undefined) {
        throw InstallationError.of(
            "DEPENDENT_BLOCKED",
            `cannot uninstall '${target.name}': needed by '${dependent.name}'`,
        );
    }
}

/** Reference the machine whose checkout a source names, null for another source. */
function machineOf(source: InstallationSource) {
    const machine = InstallationSource.machine(source);

    return machine === undefined ? null : principal.machine.reference(Scope.universe.id, machine);
}

/** The installations of a channel's package, by the channel. */
const CHANNEL_FOLLOWERS: Relation = {
    table: installation.table,
    cardinality: "many",
    on: { kind: "key", column: "packageId", parent: "parentId" },
};

/** The installations whose version is a row, by that row. */
const FOLLOWERS: Relation = {
    table: installation.table,
    cardinality: "many",
    on: { kind: "key", column: "versionId", parent: "id" },
};

/** The spaces of the account a subscription or quota of its plan limits. */
const PLANNED_SPACES: Relation = {
    table: space.table,
    cardinality: "many",
    on: { kind: "key", column: "scope", parent: "accountId" },
};

/** List what an installation's plan reads: its spec, what it follows and its space's limits. */
function planWatches(targets: readonly ObjectType[]): ObjectWatch[] {
    return [
        // the installation once its spec changes, or it is uninstalled
        { table: installation.table, fields: ["generation", "deletedAt"] },
        // the installation once a record it declares arrives, which its next revision binds
        ...targets
            .filter((object) => !object.same(installation))
            .map((object): ObjectWatch => ({
                table: object.table,
                fields: ["managerInstallationId"],
                on: { id: "managerInstallationId" },
            })),
        // the installations following a channel once it moves to another release
        {
            table: channel.table,
            fields: ["releaseId"],
            path: [CHANNEL_FOLLOWERS],
        },
        // the installations selecting a build once it ends
        {
            table: build.table,
            where: { state: { in: ["succeeded", "failed"] } },
            fields: ["state"],
            path: [FOLLOWERS],
        },
        // a space's installations once a build of a checkout ends
        {
            table: build.table,
            where: { state: { in: ["succeeded", "failed"] }, checkout: { isNotNull: true } },
            fields: ["state"],
            on: { scope: "scope" },
        },
        // a space's installations once its row or a setting value changes
        { table: space.table, fields: ["approval"], on: { scope: "id" } },
        { table: setting.table, fields: ["value"], on: { scope: "scope" } },
        // the account's spaces once its plan's subscriptions or quotas change
        {
            table: subscription.table,
            fields: ["status"],
            path: [PLANNED_SPACES],
            on: { scope: "id" },
        },
        {
            table: quota.table,
            fields: ["state", "limit"],
            path: [PLANNED_SPACES],
            on: { scope: "id" },
        },
    ];
}

/** Read where a package asks a permission of a person, on install or on use. */
function askedOf(
    target: Installation,
    declared: PackageDescription | undefined,
    permission: PermissionReference,
): PermissionSet {
    // keep the permission where the package asks it
    const key = PermissionReference.key(permission);
    const set =
        GrantDeclaration.merge([
            PackageDescription.grants(declared, "install"),
            PackageDescription.grants(declared, "use"),
        ]).user ?? {};
    const asked: PermissionSet = Object.fromEntries(
        PermissionScope.options.flatMap((scope) => {
            const listed = set[scope] ?? [];
            const found = (listed === WILDCARD ? [] : listed).find(
                (each) => PermissionReference.key(PermissionSet.permission(each)) === key,
            );

            return found === undefined ? [] : [[scope, [found]]];
        }),
    );
    if (Object.keys(asked).length === 0) {
        throw InstallationError.of(
            "PERMISSION_DENIED",
            `permission '${key}' is forbidden: never asked by '${target.name}'`,
        );
    }

    return asked;
}

/** Describe the permissions an installation requests of its opener, in the scopes they place. */
async function requested(
    context: MethodCallOf<typeof installation, "open">,
    target: Installation,
    asked: PermissionSet,
    options: Pick<InstallationOptions, "accounts" | "known">,
) {
    // read the opening person's home
    const opener = present(context.caller.subject, `the person opening ${target.name}`);
    if (!principal.user.is(opener)) {
        throw InstallationError.of("HOME_REQUIRED", `home of '${Subject.key(opener)}' is required`);
    }
    const { home: homed } = await options.accounts.user.get({
        scope: Scope.universe.id,
        id: schema.identifier("user").parse(opener.id),
    });

    // grant them in the space, the opener's home and the space's account, each as the opener reads it
    const placed = await Space.read(context, target.scope);
    const permissions = Installation.describe(
        asked,
        {
            space: target.scope,
            home: [opener.id, homed.id],
            account: placed.scope,
            installation: target.id,
            package: target.packageId,
        },
        [...context.objects, ...options.known],
    );

    // refuse a permission placed where its type is never read through
    const kinds = new Map<string, ObjectTypeReference>([
        [target.scope, principal.space.typeReference],
        [homed.id, principal.space.typeReference],
        [opener.id, principal.user.typeReference],
        [placed.scope, account.typeReference],
    ]);
    const scoped = permissions.flatMap(({ entry, within }) => {
        const { permission, scope } = entry;

        return permission === WILDCARD || scope === undefined
            ? []
            : [{ permission, scope, within }];
    });
    const placements = Map.groupBy(
        scoped,
        (each) => `${PermissionReference.key(each.permission)} ${each.within}`,
    );
    for (const entries of placements.values()) {
        const first = nth(entries, 0);
        const isRead = entries.some((entry) => {
            const kind = kinds.get(entry.scope);

            return kind !== undefined && context.authorizer.schema.readsIn(entry.permission, kind);
        });
        if (!isRead) {
            throw InstallationError.of(
                "DEFINITION_INVALID",
                `permission '${first.permission.type}.${first.permission.name}' is invalid: its type is never read through its placement '${first.within}'`,
            );
        }
    }

    return { home: homed.id, permissions };
}

/** Open a view the installation's applied revision declares at a location, in the opener's home. */
async function open(
    context: MethodCallOf<typeof installation, "open">,
    target: Installation,
    options: Pick<InstallationOptions, "accounts" | "space" | "known">,
): Promise<ResultOf<typeof installation, "open">> {
    // require the revision the installation applies, whose build serves its views
    const { view, path } = context.input;
    const running = Installation.revision(target);
    const revision =
        running === null
            ? undefined
            : await context.read(installationRevision).findFirst({ where: { id: running.id } });
    if (revision === undefined) {
        throw InstallationError.of(
            "VIEW_NOT_FOUND",
            `view '${view ?? "main"}' of '${target.name}' not found`,
        );
    }

    // read the revision's build and the view it mounts
    const built = await Build.require(context, Installation.space(target), revision.build.id);
    const reader = await options.space.root(target.packageId, built.image);
    const views = ViewDescription.list(reader.manifest);
    const name = view ?? ViewDescription.main(views);
    const mounted = name === undefined ? undefined : views[name];
    if (name === undefined || mounted === undefined) {
        throw InstallationError.of(
            "VIEW_NOT_FOUND",
            `view '${view ?? "main"}' of '${target.name}' not found`,
        );
    }

    // describe what the opening person lends the installation on install
    const declared = await PackageDescription.of(reader);
    const asked = PackageDescription.grants(declared, "install").user ?? {};
    const { home, permissions } = await requested(context, target, asked, options);

    // describe the calls' requests
    const further = await Promise.all(
        context.input.requested.map(async (permission) => {
            const set = askedOf(target, declared, permission);

            return (await requested(context, target, set, options)).permissions;
        }),
    );

    return {
        installationId: target.id,
        revisionId: revision.id,
        image: built.image,
        view: name,
        package: reader.manifest.package.name,
        ...(target.title === null ? {} : { title: target.title }),
        description: mounted,
        path,
        home,
        permissions: [...permissions, ...further.flat()],
    };
}
