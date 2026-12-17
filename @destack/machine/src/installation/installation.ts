import type { BlobStore, DatabaseConnection, Snapshot } from "@destack/db/database";
import type { Runtime } from "../runtime/runtime.ts";
import type { Binder } from "../resource/binding.ts";
import {
    Installation,
    installation,
    installationRevision,
    type InstallationPlan,
    Build,
    DEPLOY_CONDITION,
    InstallationPresentation,
} from "@destack/installation/object";
import type accountPackage from "@destack/account/package";
import type { ObjectClient, ObjectsOf } from "@destack/object/client";
import { Plan } from "@destack/resource";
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
    DESCRIBE,
} from "@destack/access";
import {
    approval,
    type MethodCall,
    type MethodCallOf,
    type ObjectType,
    PackageDescription,
    type ResourceType,
    type ResultOf,
    InstallationSource,
} from "@destack/object";
import { account, HOME_INSTALLATION, Space, space } from "@destack/account/object";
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
                const { deletedAt } = present(row, `the row of ${call.target.scope}`);
                if (deletedAt !== null) {
                    return next(call);
                }

                // refuse uninstalling the space's Home or one another requires
                refuseHome(call.target);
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
                const rollout = await Rollout.read(
                    call,
                    options.resources,
                    call.target,
                    call.environment.crypto,
                );
                const plan = rollout.plan();
                const digest = await Plan.digest(plan, call.environment.crypto);

                return { plan, digest, approval: await rollout.find(call, digest) };
            },
            watch: async function* (call) {
                // watch the installation, its approvals and the space's resource tables
                const tables = [
                    installation.table,
                    approval.table,
                    ...options.resources.map((resource) => resource.table),
                ];
                let previous: string | undefined;
                while (!call.signal.aborted) {
                    // stop cleanly once the installation is removed
                    const [installed] = await call.read(installation.table).findMany({
                        where: { id: call.target.id },
                        limit: 1,
                    });
                    if (installed === undefined) {
                        return;
                    }

                    // read its resources, and its pending plan while awaiting approval
                    const found = await Installation.resources(call, options.resources, installed);
                    const resources = found.map(({ object, row }) => ({
                        type: object.name,
                        id: row.id,
                        name: row.name,
                        cause: object.cause(row),
                    }));
                    const isAwaiting =
                        installation.progress(installed) === "approval" ||
                        resources.some((resource) => resource.cause?.progress === "approval");
                    let plan: InstallationPlan | null = null;
                    if (isAwaiting) {
                        const rollout = await Rollout.read(call, options.resources, installed);
                        const built = rollout.plan();
                        const digest = await Plan.digest(built, call.environment.crypto);
                        plan = { plan: built, digest, approval: await rollout.find(call, digest) };
                    }

                    // yield when the state changed
                    const state = { installation: installed, resources, plan };
                    const serialized = canonicalize(state);
                    if (serialized !== previous) {
                        previous = serialized;
                        yield state;
                    }

                    // wait for the next commit to a watched table
                    await call.wait(tables);
                }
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
                    // collect presentation and version fields to commit in one observe with the target revision
                    const { prepared } = call;
                    const { pulled } = prepared;
                    const pending: Record<string, unknown> = {};
                    if (pulled !== null && Installation.revision(call.target) === null) {
                        const root = await options.space.root(call.target.packageId, pulled);
                        Object.assign(pending, await InstallationPresentation.of(root));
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
                                  pending,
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

                    // reconcile it at the build it runs, committing any pending fields in the same observe
                    await application.reconcile(call, runs, pending);

                    return stored(call);
                },
            },
            deploy: async (call) => {
                // apply the revision it targets
                await new InstallationController(call.target, options).deploy(call);

                // ask the space to roll out the waiting plan, and record it
                if (call.target.deletedAt === null) {
                    const current = await stored(call);
                    const rollout = await Rollout.read(
                        call,
                        options.resources,
                        current,
                        call.environment.crypto,
                    );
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
                const rollout = await Rollout.read(
                    call,
                    options.resources,
                    call.target,
                    call.environment.crypto,
                );
                await rollout.approve(call.input.plan, call);

                return stored(call);
            },
        },
    });
}

/** Read a call's installation after its writes. */
async function stored(call: MethodCall & { readonly target: Installation }): Promise<Installation> {
    const read = await call.read(installation.table).findFirst({ where: { id: call.target.id } });

    return present(read, `the installation ${call.target.id}`);
}

/** Refuse uninstalling the space's Home, which only deleting the space removes. */
function refuseHome(target: Installation): void {
    if (target.name === HOME_INSTALLATION) {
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
                (each) =>
                    each !== DESCRIBE &&
                    PermissionReference.key(PermissionSet.permission(each)) === key,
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

    // refuse a permission in a scope its type never reads through, except the wildcard and DESCRIBE
    const kinds = new Map<string, ObjectTypeReference>([
        [target.scope, principal.space.typeReference],
        [homed.id, principal.space.typeReference],
        [opener.id, principal.user.typeReference],
        [placed.scope, account.typeReference],
    ]);
    const scoped = permissions.flatMap(({ entry, within }) => {
        const { permission, scope } = entry;

        return permission === WILDCARD || permission === DESCRIBE || scope === undefined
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
    // refuse an installation without a revision yet
    const { path } = context.input;
    const running = Installation.revision(target);
    if (running === null) {
        throw Installation.unavailable(target);
    }

    // read the revision it applies, whose build serves its views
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

    // describe what the opening person grants the installation on install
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
