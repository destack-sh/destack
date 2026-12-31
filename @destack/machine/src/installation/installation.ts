import type { BlobStore, DatabaseConnection, Snapshot } from "@destack/db/database";
import { Message } from "@destack/locale";
import type { Runtime } from "../runtime/runtime.ts";
import type { Binder } from "../resource/binding.ts";
import {
    Installation,
    installation,
    installationRevision,
    Build,
    DEPLOYED_CONDITION,
    PLANNED_CONDITION,
    PULLED_CONDITION,
    InstallationPresentation,
} from "@destack/installation/object";
import { Plan } from "@destack/resource";
import { ObjectTypeReference, Scope, Subject } from "@destack/sync";
import { canonicalize, nth, present, schema } from "@destack/schema";
import {
    WILDCARD,
    type PermissionEntry,
    PermissionReference,
    principal,
    PRESENT,
} from "@destack/access";
import {
    InstallationSource,
    type MethodCall,
    type MethodCallOf,
    type Report,
    type ObjectServer,
    type ObjectType,
    PackageDescription,
    type ResourceType,
    type ResultOf,
    SYNCED,
} from "@destack/object";
import type { PermissionPrompt } from "@destack/account/authentication";
import { account, Space, space, user } from "@destack/account/object";
import { ViewDescription } from "@destack/package/manifest";
import { SpaceReconciliation } from "../space/space.ts";
import { InstallationController } from "./controller.ts";
import { Rollout } from "./rollout.ts";
import type { TokenIssuer } from "@destack/access/token";
import { InstallationError } from "@destack/installation/error";
import { InstallationTarget, type RevisionOptions } from "./target.ts";
import { PermissionRequest } from "./request.ts";

/** The options a machine serves installations with. */
export interface InstallationOptions extends RevisionOptions {
    /** The kinds of objects bindings target. */
    readonly binder: Binder;
    /** The server runtime the machine runs. */
    readonly runtime: Runtime;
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
    /** The space's token issuer, signing the tokens installations are granted. */
    readonly issuer: TokenIssuer;
}

/** Serve installations: create, update and delete them, and grant tokens. */
export function installationServer(
    options: InstallationOptions,
): ObjectServer<typeof installation> {
    return {
        methods: {
            create: async (call, next) => {
                // take the machine of a checkout, none for the default channel
                const { source } = call.input;
                const machine = source === undefined ? null : machineOf(source);

                return await next(call.with({ input: { ...call.input, machine } }));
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
                    await call.observe(installation, updated, { fields }, DEPLOYED_CONDITION);
                }

                return { ...updated, ...fields };
            },
            delete: async (call, next) => {
                // uninstall anything while the space is deleted, as that removes every installation
                const [row] = await call.read(space).findMany({
                    where: { id: schema.identifier("space").parse(call.target.scope) },
                });
                const { deletedAt } = present(row, `the row of ${call.target.scope}`);
                if (deletedAt !== null) {
                    return next(call);
                }

                // refuse uninstalling the space's Home or one another requires
                Installation.requireUninstallable(call.target);
                await refuseDependents(call, call.target, options);

                // remove it, which its space's plan follows by removing what only it required
                return await next(call);
            },
            purge: async (call) => {
                // record the reclaim, then remove it
                const updated = await call.update({ reclaim: "delete" });
                await call.mutate(call.self, [
                    installation.call("delete", installation.target(call.target)),
                ]);

                return updated;
            },
            open: async (call) => open(call, call.target, options),
            plan: async (call) => {
                // join the plans the installation and its managed, owned or bound resources wait on
                const rollout = await Rollout.read(
                    call,
                    options.resources,
                    call.target,
                    call.environment.crypto,
                );
                const plan = rollout.plan();
                if (plan.steps.length === 0) {
                    return null;
                }
                const digest = await Plan.digest(plan, call.environment.crypto);

                // read the version it rolls out, and the one serving now
                const { current } = call.target;
                const next = await rollout.release(call);
                const serving =
                    current === null
                        ? undefined
                        : await call
                              .read(installationRevision.table)
                              .findFirst({ where: { id: current.id } });

                return {
                    plan,
                    digest,
                    approval: await rollout.find(call, digest),
                    ...(await rollout.describe(call, options.space)),
                    ...(next === undefined ? {} : { version: next.version }),
                    ...(serving === undefined ? {} : { current: serving.release }),
                };
            },
            pull: {
                prepare: async (call) => {
                    // resolve and pull the target release onto the machine outside any write transaction
                    const reader: Pick<Snapshot, "read"> = { read: (table) => call.read(table) };
                    const selected = new InstallationTarget(call.target, options.space);
                    const releases = SpaceReconciliation.releasesOf(call.reconciliation);

                    return await selected.pull(reader, releases);
                },
                handle: async (call) => {
                    // record the pulled release as a space build and mark pulled in one transaction
                    const { image, isPulled, waiting } = call.prepared;
                    if (image !== null) {
                        const application = new InstallationController(call.target, options);
                        await application.record(call, image);
                    }
                    await call.observe(
                        installation,
                        call.target,
                        {
                            decision: waiting ?? {
                                status: "true",
                                reason: SYNCED,
                                message: "",
                            },
                        },
                        PULLED_CONDITION,
                    );

                    return { isPulled };
                },
            },
            reconcile: {
                prepare: async (call) => {
                    // resolve the row its source names locally, without calling the registry
                    const reader: Pick<Snapshot, "read"> = { read: (table) => call.read(table) };
                    const selected = new InstallationTarget(call.target, options.space);
                    const { target: resolved, waiting } = await selected.resolve(reader);

                    // tell a source without a release from one the space does not read yet
                    const isAsked = resolved === undefined && call.target.deletedAt === null;
                    const isSynced = !isAsked || (await selected.isSynced());

                    return {
                        isSynced,
                        resolved: resolved === undefined ? null : { version: resolved.row.version },
                        waiting: waiting?.decision ?? null,
                    };
                },
                handle: async (call) => {
                    // clear a refused pull and wake the pull controller when a person retries reconcile
                    if (
                        call.target.deletedAt === null &&
                        call.target.conditions[PULLED_CONDITION]?.status === "false"
                    ) {
                        await call.observe(
                            installation,
                            call.target,
                            { decision: { status: "unknown", reason: "Retrying", message: "" } },
                            PULLED_CONDITION,
                        );
                        await (
                            await options.space.store()
                        ).wake("destack.installation.pull", { id: call.target.id });

                        return await stored(call);
                    }

                    // collect presentation and version fields to commit in one observe with the target revision
                    const { prepared } = call;
                    const pending: Record<string, unknown> = {};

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
                                  prepared,
                                  pending,
                              )
                            : call.target;
                    // populate presentation from the locally recorded build before its first revision
                    let waiting: Report | undefined;
                    if (target !== undefined) {
                        const reader: Pick<Snapshot, "read"> = {
                            read: (table) => call.read(table),
                        };
                        const chosen =
                            target.deletedAt === null
                                ? await new InstallationTarget(target, options.space).choose(
                                      reader,
                                      call.input.build,
                                      options,
                                  )
                                : undefined;
                        if (chosen !== undefined && Installation.revision(call.target) === null) {
                            const root = await options.space.root(
                                call.target.packageId,
                                chosen.image,
                            );
                            Object.assign(pending, await InstallationPresentation.of(root));
                        }
                        const application = new InstallationController(target, options);

                        // reconcile it at the build it runs, committing any pending fields in the same observe
                        waiting = await application.reconcile(call, call.input.build, pending);
                    }

                    // record the plan with its wait for an approval or for the engine
                    const { reason, message } = prepared.waiting ?? { reason: SYNCED, message: "" };
                    await call.observe(
                        installation,
                        call.target,
                        waiting ?? { decision: { status: "true", reason, message } },
                        PLANNED_CONDITION,
                    );

                    // ask for the approval, or withdraw the request of a former wait
                    const planned = await stored(call);
                    if (waiting !== undefined || call.target.plan !== null) {
                        await requestRollout(call, planned, options);
                    }

                    return planned;
                },
            },
            deploy: async (call) => {
                // apply the revision it targets
                await new InstallationController(call.target, options).deploy(call);

                // ask for the approval of its resources' plans, leaving its own to its reconcile
                const current = call.target.deletedAt === null ? await stored(call) : undefined;
                if (current !== undefined && current.plan === null) {
                    const rollout = await requestRollout(call, current, options);

                    // fail the pass on a rejected plan until the plan changes
                    const rejection = await rollout.findRejection(call, call.environment.crypto);
                    if (rejection !== undefined) {
                        throw rejection;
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
            apply: async (call) => {
                // apply each plan its approver approved
                const rollout = await Rollout.read(
                    call,
                    options.resources,
                    call.target,
                    call.environment.crypto,
                );
                await rollout.apply(call.input.plan, call);

                return stored(call);
            },
        },
    };
}

/** Ask the space to roll out the plans an installation waits on, and record what it asked. */
async function requestRollout(
    call:
        | MethodCallOf<typeof installation, "reconcile">
        | MethodCallOf<typeof installation, "deploy">,
    target: Installation,
    options: InstallationOptions,
): Promise<Rollout> {
    // ask for its own plan and those of its resources
    const resources = await options.binder.plannedResources(call, target.scope);
    const rollout = await Rollout.read(call, resources, target, call.environment.crypto);
    const asked = await rollout.request(call);

    // record a plan it newly asked
    if (asked !== undefined) {
        await call.update({ rollout: asked });
    }

    return rollout;
}

/** Read a call's installation after its writes. */
async function stored(call: MethodCall & { readonly target: Installation }): Promise<Installation> {
    const read = await call.read(installation.table).findFirst({ where: { id: call.target.id } });

    return present(read, `the installation ${call.target.id}`);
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

/** Describe permissions an installation asks of its opener, refusing one its type never reads. */
function describe(
    context: MethodCallOf<typeof installation, "open">,
    { installation: target, home, person }: PermissionRequest,
    asked: readonly PermissionEntry[],
    placed: Space,
    options: Pick<InstallationOptions, "known">,
): PermissionPrompt[] {
    // describe each as its type does
    const permissions = Installation.describe(asked, [...context.objects, ...options.known]);

    // refuse a permission in a scope its type never reads through, except the wildcard and PRESENT
    const kinds = new Map<string, ObjectTypeReference>([
        [target.scope, principal.space.typeReference],
        [home, principal.space.typeReference],
        [person, principal.user.typeReference],
        [placed.scope, account.typeReference],
    ]);
    const scoped = permissions.flatMap(({ entry, within }) => {
        const { permission, scope } = entry;

        return permission === WILDCARD || permission === PRESENT || scope === undefined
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

    return permissions;
}

/** Open a view the installation's served revision declares at a location, in the opener's home. */
async function open(
    context: MethodCallOf<typeof installation, "open">,
    target: Installation,
    options: Pick<InstallationOptions, "space" | "known">,
): Promise<ResultOf<typeof installation, "open">> {
    // refuse an installation without a revision yet
    const { path } = context.input;
    const running = target.current ?? Installation.revision(target);
    if (running === null) {
        throw Installation.unavailable(target);
    }

    // read the revision whose build serves its views
    const revision = present(
        await context.read(installationRevision).findFirst({ where: { id: running.id } }),
        `the revision '${running.id}' of '${target.name}'`,
    );

    // read the revision's build and the view it mounts
    const built = await Build.require(context, Installation.space(target), revision.build.id);
    const reader = await options.space.root(target.packageId, built.image);
    const views = ViewDescription.list(reader.manifest);
    const [pathname = "/"] = path.split("?");
    const name = ViewDescription.read(views, pathname).view ?? ViewDescription.main(views);
    const mounted = name === undefined ? undefined : views[name];
    if (name === undefined || mounted === undefined) {
        throw InstallationError.of(
            "VIEW_NOT_FOUND",
            `view at '${path}' of '${target.name}' not found`,
        );
    }

    // require a person, whose home the view opens in
    const opener = present(context.caller.subject, `the person opening ${target.name}`);
    if (!principal.user.is(opener)) {
        throw InstallationError.of("HOME_REQUIRED", `home of '${Subject.key(opener)}' is required`);
    }

    // describe what they grant the installation on install, and what its pages' calls request
    const placed = await Space.read(context, target.scope);
    const described = await PackageDescription.of(reader);
    const request = new PermissionRequest(target, described, user.identifier(opener.id), placed);
    const asked = [
        request.install(),
        ...context.input.requested.map((permission) => request.permission(permission)),
    ];
    const permissions = asked.flatMap((entries) =>
        describe(context, request, entries, placed, options),
    );

    return {
        installationId: target.id,
        revisionId: revision.id,
        image: built.image,
        view: name,
        package: reader.manifest.package.name,
        ...(target.title === null ? {} : { title: Message.parse(target.title) }),
        ...(typeof described?.icon === "string" ? { icon: described.icon } : {}),
        ...(described === undefined ? {} : { color: described.color }),
        description: mounted,
        path,
        home: request.home,
        permissions,
    };
}
