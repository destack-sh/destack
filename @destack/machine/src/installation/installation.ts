import type { BlobStore, DatabaseConnection } from "@destack/db/database";
import type { VersionRange } from "@destack/schema";
import type { Runtime } from "../runtime/runtime.ts";
import type { Binder } from "../resource/binding.ts";
import type { PackageId } from "@destack/package";
import {
    Installation,
    installation,
    build,
    deployment,
    installationRevision,
    Build,
    InstallationPresentation,
} from "@destack/installation/object";
import type accountPackage from "@destack/account/package";
import type { ObjectClient, ObjectsOf } from "@destack/object/client";
import { Plan } from "@destack/resource";
import { setting } from "@destack/setting/object";
import { ObjectTypeReference, Scope, Subject } from "@destack/sync";
import { canonicalize, nth, present, schema } from "@destack/schema";
import {
    InstallationId,
    PermissionReference,
    PermissionScope,
    type PermissionSet,
    principal,
} from "@destack/access";
import { type Relation, TABLE } from "@destack/db";
import type { Snapshot } from "@destack/db/database";
import {
    type MethodContext,
    type MethodContextOf,
    type ObjectController,
    type ObjectReconciliation,
    type ObjectReport,
    type ObjectType,
    type ObjectWatch,
    PackageDescription,
    type ResourceType,
    type ResultOf,
    changeRequest,
    claimTable,
    InstallationSource,
    type RowShape,
    Shape,
} from "@destack/object";
import { Account, account, claim, Space, space } from "@destack/account/object";
import { channel } from "@destack/registry/object";
import { quota, subscription } from "@destack/finance/object";
import { ViewDescription } from "@destack/package/manifest";
import { InstallationController } from "./controller.ts";
import { Approval } from "./approval.ts";
import { waitedTypes } from "./wait.ts";
import type { TokenIssuer } from "@destack/access/token";
import { InstallationError } from "@destack/installation/error";
import { InstallationTarget, type RevisionOptions } from "./target.ts";

/** The options a machine serves installations with. */
export interface InstallationOptions extends RevisionOptions {
    /** The kinds of objects bindings target. */
    readonly binder: Binder;
    /** The server runtimes the machine runs, in preference order. */
    readonly runtimes: readonly Runtime[];
    /** The Destack versions whose releases the machine runs: its own and the oldest it supports. */
    readonly destack: VersionRange;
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

/** Implement installations: create, update and delete them, allow capabilities, grant tokens. */
export function implementInstallations(options: InstallationOptions) {
    return installation.implement({
        // reconcile each installation once its spec changes, and again once what it waits on arrives
        controllers: [reconcileController(options)],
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
                const unresolved = isMoved ? { version: null, declarations: null } : {};
                const fields = { ...submitted, ...unresolved };
                if (Object.keys(fields).length > 0) {
                    await call.observe(installation, updated, { conditions: {}, fields });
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

                // remove it and what only it required
                const deleted = await next(call);
                await removeUnrequired(call, call.target.scope, options);

                return deleted;
            },
            allow: (call) =>
                call.update({
                    allowed: [...new Set([...call.target.allowed, call.input.capability])],
                }),
            disallow: (call) =>
                call.update({
                    allowed: call.target.allowed.filter((name) => name !== call.input.capability),
                }),
            open: async (call) => open(call, call.target, options),
            request: async (call) => request(call, call.target, options),
            plan: async (call) => {
                // join the plans the installation and its managed, owned or bound resources wait on
                const target = call.target;
                const plan = (await Approval.of(call, options.resources, target)).plan();
                const digest = await Plan.digest(plan, call.environment.crypto);

                return { plan, digest, approval: await Approval.asked(call, call.target, digest) };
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
                    if (pulled !== null && call.target.appliedRevision === null) {
                        const root = await options.space.root(call.target.packageId, pulled);
                        const presentation = await InstallationPresentation.of(root);
                        await call.observe(installation, call.target, {
                            conditions: {},
                            fields: { ...presentation },
                        });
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
            follow: {
                handle: (context) => {
                    // record the host's image it follows now
                    return context.updateStatus({ hostImage: context.input.hostImage });
                },
            },
            approve: async (call) => {
                // accept each plan waiting as the approver reviewed them
                await (
                    await Approval.of(call, options.resources, call.target)
                ).approve(call.input.plan, call);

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
            reads: [claimTable],
            shape: async (row, view) => {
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

/** Read a call's installation after its writes, as loaded once the call removed it. */
async function stored(
    call: MethodContext & { readonly target: Installation },
): Promise<Installation> {
    const read = await call.read(installation.table).findFirst({ where: { id: call.target.id } });

    return read ?? call.target;
}

/** The installations a pass reports Synced on: all but those their space refuses. */
const REPORTS: ObjectReport<typeof installation> = {
    object: installation,
    identifiers: (rows) =>
        rows.filter((row) => Installation.servingFailure(row) === undefined).map((row) => row.id),
};

/** Reconcile an installation once its spec changes or something it waits on arrives. */
function reconcileController(options: InstallationOptions): ObjectController<typeof installation> {
    return {
        name: "reconcile",
        // key by identifier, as a name addresses an installation only within its space
        by: ["id"],
        reads: [
            // the installation once its spec changes
            {
                table: installation.table,
                where: { generation: { gt: { field: "syncedGeneration" } } },
                fields: ["generation", "syncedGeneration"],
                on: { id: "id" },
            },
            // the installation once its version resolves to another row, which its pull reads
            {
                table: installation.table,
                fields: ["versionId"],
                isObserving: true,
                on: { id: "id" },
            },
            // the installation once its checkout's machine serves other declarations, which it builds
            {
                table: installation.table,
                fields: ["declarations"],
                isObserving: true,
                on: { id: "id" },
            },
            // an installation once a record it manages arrives, detaches or attaches, which it binds or applies again
            ...managedTypes(options).map((object): ObjectWatch => ({
                table: object.table,
                fields: ["managerInstallationId", "detachedAt", "detachedFields"],
                isObserving: true,
                on: { id: "managerInstallationId" },
            })),
            // an installation following a channel once the channel moves to another release
            {
                table: channel.table,
                fields: ["releaseId"],
                isObserving: true,
                path: [CHANNEL_FOLLOWERS],
                on: { id: "id" },
            },
            // an installation following the host once the host's image of its package changes
            {
                table: installation.table,
                where: { hostImage: { isNotNull: true } },
                fields: ["hostImage"],
                isObserving: true,
                on: { id: "id" },
            },
            ...resumeWatches(waitedTypes(options)),
        ],
        reports: REPORTS,
        reconcile: async (reconciliation) => {
            // leave an uninstalled one
            const id = reconciliation.key;
            const [target] = reconciliation.rows;
            if (target === undefined) {
                return;
            }

            // reconcile it, leaving a failure of one uninstalled meanwhile, as nothing is left to reconcile
            try {
                await resume(target, reconciliation, options);
            } catch (error) {
                const left = await reconciliation.database
                    .snapshot()
                    .read(installation.table)
                    .findFirst({ where: { id: installation.identifier(id) } });
                if (left !== undefined) {
                    throw error;
                }
            }
        },
    };
}

/** Reconcile an installation in one call, then record how it left it and ask approval. */
async function resume(
    target: Installation,
    reconciliation: ObjectReconciliation<typeof installation>,
    options: InstallationOptions,
): Promise<void> {
    // span each step by its space and installation
    const { scope: telemetry } = options.space.machine;
    const { attributes } = new InstallationTarget(target, options.space);

    // reconcile it in one call, recording how it left it
    const reconciled = installation.target({ scope: target.scope, id: target.id });
    const current = await telemetry.span(
        "destack.installation.reconcile",
        attributes,
        async (span) => {
            // reconcile it
            await reconciliation.mutate([installation.call("reconcile", reconciled)]);

            // record its readiness and what it waits for
            const left = await reconciliation.database
                .snapshot()
                .read(installation.table)
                .findFirst({ where: { id: target.id } });
            span.setAttributes({
                "destack.installation.ready": left?.conditions["Ready"]?.reason ?? "",
                "destack.installation.wait": left?.waitType ?? "",
            });

            return left;
        },
    );

    // leave a removed installation
    if (current === undefined) {
        return;
    }

    // keep one change request open for the plan it waits on now, none once none waits
    await telemetry.span("destack.installation.approval", attributes, async () => {
        const waiting = await Approval.of(
            reconciliation.database.snapshot(),
            options.resources,
            current,
        );
        await waiting.request(current, reconciliation);
    });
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
    call: MethodContext,
    target: Installation,
    options: Pick<InstallationOptions, "space">,
): Promise<void> {
    const { requirements } = await options.space.requirements(call);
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

/** Uninstall the installations no one chose and nothing requires any more. */
async function removeUnrequired(
    call: MethodContext,
    scope: string,
    options: Pick<InstallationOptions, "space">,
): Promise<void> {
    const { installed, requirements } = await options.space.requirements(call);
    const unrequired = Installation.resolve(installed, requirements).unrequired;
    if (unrequired.length > 0) {
        await call.mutate(
            call.self,
            unrequired.map((row) => installation.call("delete", installation.target(row))),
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

/** The installations of a build's space that have not applied the revision they target. */
const UNAPPLIED: Relation = {
    table: installation.table,
    cardinality: "many",
    on: { kind: "key", column: "scope", parent: "scope" },
    where: {
        OR: [
            { appliedRevision: { isNull: true } },
            { appliedRevision: { id: { ne: { field: "targetRevision.id" } } } },
        ],
    },
};

/** The types whose records installations manage: installations and the types they bind. */
function managedTypes(options: InstallationOptions): ObjectType[] {
    const managed = [installation, ...options.binder.targets()];

    return managed.filter(
        (object, index) => managed.findIndex((each) => each.same(object)) === index,
    );
}

/** Wake an installation once something outside it that it waits on arrives. */
function resumeWatches(waited: readonly ObjectType[]): ObjectWatch[] {
    return [
        // the installations waiting for a row of a type once a row meeting what one waits for changes
        ...waited
            .filter((object) => !object.same(installation))
            .map((object): ObjectWatch => ({
                table: object.table,
                fields: Object.keys(object.table[TABLE].logged),
                isObserving: true,
                matches: {
                    column: "waitCondition",
                    where: { waitType: ObjectTypeReference.key(object.typeReference) },
                },
            })),
        // the installations waiting for another once that one targets a revision or the space serves it
        {
            table: installation.table,
            fields: ["targetRevisionId", "servedRevisionId"],
            isObserving: true,
            matches: {
                column: "waitCondition",
                where: { waitType: ObjectTypeReference.key(installation.typeReference) },
            },
        },
        // the installation once its change request is decided
        {
            table: changeRequest.table,
            where: { parentType: installation.name },
            fields: ["state"],
            on: { id: "parentId" },
        },
        // the installation once one of its deployments retires, as a drained or uninstalled one waits for it
        {
            table: deployment.table,
            where: { status: "retired" },
            fields: ["status"],
            on: { id: "installationId" },
        },
        // the installations selecting a build once it succeeds or fails
        {
            table: build.table,
            where: { state: { in: ["succeeded", "failed"] } },
            fields: ["state"],
            path: [FOLLOWERS],
            on: { id: "id" },
        },
        // the space's installations selecting a checkout once a build of a checkout ends
        {
            table: build.table,
            where: { state: { in: ["succeeded", "failed"] }, checkout: { isNotNull: true } },
            fields: ["state"],
            path: [
                {
                    table: installation.table,
                    cardinality: "many",
                    on: { kind: "key", column: "scope", parent: "scope" },
                    where: { machine: { isNotNull: true } },
                },
            ],
            on: { id: "id" },
        },
        // the space's unapplied installations once a build succeeds
        {
            table: build.table,
            where: { state: "succeeded" },
            fields: ["state"],
            path: [UNAPPLIED],
            on: { id: "id" },
        },
        // the space's installations once its row or a setting value changes
        { table: space.table, fields: ["approval"], on: { scope: "id" } },
        { table: setting.table, fields: ["value"], on: { scope: "scope" } },
        // the account's installations once its plan's subscriptions or quotas change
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

/** Describe a permission the installation's package lets it ask its opener for. */
async function request(
    context: MethodContextOf<typeof installation, "request">,
    target: Installation,
    options: Pick<InstallationOptions, "accounts" | "space" | "known">,
): Promise<ResultOf<typeof installation, "request">> {
    // read the applied revision's build, refusing an installation applying none
    const { permission } = context.input;
    const key = PermissionReference.key(permission);
    const revision =
        target.appliedRevision === null
            ? undefined
            : await context
                  .read(installationRevision)
                  .findFirst({ where: { id: target.appliedRevision.id } });
    if (revision === undefined) {
        throw InstallationError.of(
            "PERMISSION_DENIED",
            `permission '${key}' is forbidden: undeclared by '${target.name}'`,
        );
    }
    const built = await Build.require(context, Installation.space(target), revision.build.id);
    const { packageId } = target;
    const declared = await PackageDescription.of(await options.space.root(packageId, built.image));

    // keep the permission where the package asks it on use or on first use, refusing one it never asks
    const sets = (["user", "optional"] as const).map((delegator) =>
        Installation.permissions(target, declared, delegator),
    );
    const asked: PermissionSet = Object.fromEntries(
        PermissionScope.options.flatMap((scope) => {
            const found = sets
                .flatMap((set) => set[scope] ?? [])
                .find((each) => PermissionReference.key(each) === key);

            return found === undefined ? [] : [[scope, [found]]];
        }),
    );
    if (Object.keys(asked).length === 0) {
        throw InstallationError.of(
            "PERMISSION_DENIED",
            `permission '${key}' is forbidden: never asked by '${target.name}'`,
        );
    }

    return (await requested(context, target, asked, options)).permissions;
}

/** Describe the permissions an installation requests of its opener, in the scopes they place. */
async function requested(
    context: MethodContextOf<typeof installation, "open" | "request">,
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
        { space: target.scope, home: [opener.id, homed.id], account: placed.scope },
        [...context.objects, ...options.known],
    );

    // refuse a permission placed where its type is never read through
    const kinds = new Map<string, ObjectTypeReference>([
        [target.scope, principal.space.typeReference],
        [homed.id, principal.space.typeReference],
        [opener.id, principal.user.typeReference],
        [placed.scope, account.typeReference],
    ]);
    const placements = Map.groupBy(
        permissions.filter((entry) => entry.scope !== undefined),
        (entry) => `${PermissionReference.key(entry)} ${entry.within}`,
    );
    for (const entries of placements.values()) {
        const first = nth(entries, 0);
        const isRead = entries.some((entry) => {
            const kind = kinds.get(present(entry.scope, "a placed permission's scope"));

            return kind !== undefined && context.authorizer.schema.readsIn(entry, kind);
        });
        if (!isRead) {
            throw InstallationError.of(
                "DEFINITION_INVALID",
                `permission '${first.type}.${first.name}' is invalid: its type is never read through its placement '${first.within}'`,
            );
        }
    }

    return { home: homed.id, permissions };
}

/** Open a view the installation's applied revision declares at a location, in the opener's home. */
async function open(
    context: MethodContextOf<typeof installation, "open">,
    target: Installation,
    options: Pick<InstallationOptions, "accounts" | "space" | "known">,
): Promise<ResultOf<typeof installation, "open">> {
    // require the revision the installation applies, whose build serves its views
    const { view, path } = context.input;
    const revision =
        target.appliedRevision === null
            ? undefined
            : await context
                  .read(installationRevision)
                  .findFirst({ where: { id: target.appliedRevision.id } });
    if (revision === undefined) {
        throw InstallationError.of(
            "VIEW_NOT_FOUND",
            `view '${view}' of '${target.name}' not found`,
        );
    }

    // read the revision's build and the view it mounts
    const built = await Build.require(context, Installation.space(target), revision.build.id);
    const reader = await options.space.root(target.packageId, built.image);
    const mounted = ViewDescription.list(reader.manifest)[view];
    if (mounted === undefined) {
        throw InstallationError.of(
            "VIEW_NOT_FOUND",
            `view '${view}' of '${target.name}' not found`,
        );
    }

    // describe what the opening person lends the installation, as its package and enabled capabilities ask
    const declared = await PackageDescription.of(reader);
    const asked = Installation.permissions(target, declared, "user");
    const { home, permissions } = await requested(context, target, asked, options);

    return {
        installationId: target.id,
        revisionId: revision.id,
        image: built.image,
        view,
        package: reader.manifest.package.name,
        description: mounted,
        path,
        home,
        permissions,
    };
}
