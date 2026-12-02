import {
    installation,
    installationRevision,
    Installation,
    InstallationWait,
    type Resolution,
    type StackEvaluation,
    type StackReadiness,
} from "@destack/stack/object";
import { Caller } from "@destack/access";
import { Account, space } from "@destack/account/object";
import { KNOWN_TYPES } from "@destack/stack/stack";
import { type Digest, type Identifier, type JsonObject, present, schema } from "@destack/schema";
import { type DatabaseConnection, Snapshot } from "@destack/db/database";
import {
    ObjectController,
    ObjectDescription,
    Observation,
    ObjectType,
    ObjectTypePool,
    SYNCED,
    SYNCED_DECISION,
    type MethodContextOf,
    Status,
    RelationGraph,
} from "@destack/object";
import { Failure } from "@destack/error";
import { Stack, StackPlan, ObjectStore } from "@destack/object/server";
import { StackError } from "@destack/stack/error";
import { ApplicationInstallation, type ApplicationOptions } from "./application.ts";
import { Approval } from "./approval.ts";
import { planWait } from "./wait.ts";
import { implementRelationship, implementRole } from "../access/role.ts";
import { InstallationTarget, type RevisionOptions, type SelectedBuild } from "./target.ts";

/** The space's stack installation: it applies its document and targets what it manages. */
export class StackInstallation {
    /** The stack's installation. */
    readonly #target: Installation;
    /** What the machine applies stacks and describes revisions with. */
    readonly #options: ApplicationOptions;

    /** Reconcile a space's stack installation with what the machine applies it with. */
    constructor(target: Installation, options: ApplicationOptions) {
        this.#target = target;
        this.#options = options;
    }

    /** Run a step of a reconcile in a span of the space and the installation it works on. */
    #span<Result>(step: string, row: Installation, work: () => Promise<Result>): Promise<Result> {
        return this.#options.space.machine.scope.span(
            `destack.installation.${step}`,
            new InstallationTarget(row, this.#options.space).attributes,
            work,
        );
    }

    /** Evaluate the stack's export at the build it runs, none while none is here. */
    async evaluate(
        reader: Pick<Snapshot, "read">,
        requested: Identifier<"build"> | SelectedBuild | undefined,
    ): Promise<{ readonly image: Digest; readonly stack: StackEvaluation } | undefined> {
        // choose the build: the requested one or pulled release, else its version's
        const selected = new InstallationTarget(this.#target, this.#options.space);
        const chosen = await selected.choose(reader, requested, this.#options);
        if (chosen === undefined) {
            return undefined;
        }

        // evaluate its export at its inputs
        const stack = await this.#evaluate(reader, selected, chosen.image);

        return { image: chosen.image, stack };
    }

    /** Target the stack's revision, apply its document, then reconcile what the plan wrote. */
    async reconcile(
        call: MethodContextOf<typeof installation, "reconcile">,
        requested: Identifier<"build"> | undefined,
        evaluated: Resolution["evaluation"],
    ): Promise<void> {
        // target the build the stack runs, then read it as it stands
        await this.#span("revise", this.#target, () => this.#revise(call, requested, evaluated));
        const stack = await call
            .read(installation.table)
            .findFirst({ where: { id: this.#target.id } });
        if (stack === undefined) {
            return;
        }

        // apply its document, answering the installations its plan wrote
        const written = await this.#span("plan", stack, () => this.#apply(call, stack));
        if (stack.deletedAt !== null || written.length === 0) {
            return;
        }
        const managed = await call.read(installation.table).findMany({
            where: {
                scope: stack.scope,
                managerInstallationId: stack.id,
                name: { in: [...written] },
                detachedAt: { isNull: true },
                deletedAt: { isNull: true },
            },
        });

        // target each one's revision, a stack it declares whole
        const targeted: Installation[] = [];
        let isMoved = false;
        for (const row of managed) {
            const moved = await this.#step(call, row, async () => {
                // reconcile a stack it declares whole, prepared here as its plan wrote it in this call
                if (row.export !== null) {
                    const declared = new StackInstallation(row, this.#options);
                    await declared.reconcile(call, undefined, null);

                    return "reconciled";
                }

                // resolve its selection, leaving one waiting while unpublished
                const selected = new InstallationTarget(row, this.#options.space);
                const resolved = await selected.select(call, await selected.resolve(call));
                if (resolved === undefined) {
                    return "waiting";
                }

                // target the revision of the build it selects
                const isTargetMoved = await this.#span("target", resolved, () =>
                    new ApplicationInstallation(resolved, this.#options).target(call, undefined),
                );
                targeted.push(resolved);

                return isTargetMoved;
            });
            isMoved ||= moved === true;
        }

        // establish the types their revisions declare, before a server of the space serves them
        const ids = targeted.map((row) => row.id);
        await this.#span("establish", stack, () =>
            ApplicationInstallation.establish(call, ids, this.#options),
        );

        // write the states the revisions require once they moved, and reconcile the space's own storage
        const scope = space.identifier(stack.scope);
        if (isMoved) {
            await this.#span("specify", stack, () => this.#options.binder.specify(call, scope));
        }
        await this.#span("storage", stack, () => this.#options.binder.reconcilePure(call, scope));

        // deploy each one at its revision
        for (const row of targeted) {
            await this.#step(call, row, () =>
                this.#span("deploy", row, () =>
                    new ApplicationInstallation(row, this.#options).deployTargeted(call),
                ),
            );
        }
    }

    /** Run one managed installation's step in a savepoint, recording its declared failure on it. */
    async #step<Result>(
        call: MethodContextOf<typeof installation, "reconcile">,
        row: Installation,
        work: () => Promise<Result>,
    ): Promise<Result | undefined> {
        try {
            return await call.execution.transaction.savepoint(work);
        } catch (error) {
            // pass on an undeclared failure and a lost race, which the call runs again
            if (!Failure.isDeclared(error) || Failure.isTransient(Failure.of(error))) {
                throw error;
            }
            await call.observe(installation, row, {
                conditions: { [SYNCED]: ObjectController.failedCondition(Failure.of(error)) },
            });

            return undefined;
        }
    }

    /** Target the build the stack runs, as a revision with its evaluated document. */
    async #revise(
        call: MethodContextOf<typeof installation, "reconcile">,
        requested: Identifier<"build"> | undefined,
        evaluated: Resolution["evaluation"],
    ): Promise<void> {
        // choose the build the stack runs: the requested one, else its version's, leaving one without a build here
        const target = this.#target;
        const reader: Pick<Snapshot, "read"> = { read: (table) => call.read(table) };
        const selected = new InstallationTarget(target, this.#options.space);
        const chosen = await selected.choose(reader, requested, this.#options);
        if (chosen === undefined) {
            return;
        }

        // refuse a requested build the stack cannot run
        const application = new ApplicationInstallation(target, this.#options);
        if (requested !== undefined) {
            await application.requireDeployable(call, chosen.image);
        }

        // record a chosen release as the space's build
        const built = chosen.build ?? (await application.record(call, chosen.image)).id;

        // evaluate its export at the chosen build, unless evaluated there before the transaction
        const evaluation =
            evaluated?.image === chosen.image
                ? evaluated.stack
                : await this.#evaluate(reader, selected, chosen.image);

        // target the revision of the evaluation
        const revision = await application.revise(call, {
            build: built,
            dependencies: chosen.dependencies,
            states: chosen.states,
            release: chosen.release,
            declarations: chosen.declarations,
            evaluation,
        });
        if (revision.id !== target.targetRevision?.id) {
            await call.mutate(call.self, [
                Observation.call(installation, target, {
                    conditions: {},
                    fields: {
                        targetRevision: installationRevision.reference(target.scope, revision.id),
                    },
                }),
            ]);

            // report it applying until its document is applied
            await call.observe(
                installation,
                target,
                ready("Applying", "applying the targeted revision", {}),
            );
        }
    }

    /** Evaluate the stack's export at an image, with its inputs as they stand. */
    async #evaluate(
        reader: Pick<Snapshot, "read">,
        selected: InstallationTarget,
        digest: Digest,
    ): Promise<StackEvaluation> {
        const image = await this.#options.space.builds.image(digest);
        const inputs = await selected.inputs(reader);

        return await this.#span("evaluate", this.#target, () => selected.evaluate(inputs, image));
    }

    /** Apply the stack's document in the call, answering the installations its plan targets. */
    async #apply(
        call: MethodContextOf<typeof installation, "reconcile">,
        stack: Installation,
    ): Promise<readonly string[]> {
        // read the revision it targets, the document it applied last, and whether its space is its account's home
        const reader: Pick<Snapshot, "read"> = { read: (table) => call.read(table) };
        const { store, transaction } = call.execution;
        const revision =
            stack.targetRevision === null
                ? undefined
                : await reader
                      .read(installationRevision.table)
                      .findFirst({ where: { id: stack.targetRevision.id } });
        const objects = declaredTypes(store.objects);
        const applied = await appliedDefinition(reader, stack);
        const placed = await reader
            .read(space.table)
            .findFirst({ where: { id: space.identifier(stack.scope) } });
        const isHome = placed !== undefined && Account.home(placed.scope) === stack.scope;
        const options = { ...this.#options, store, isHome };

        // tear down a deleted stack: retire every declaration, then finalize it once nothing it manages remains
        if (stack.deletedAt !== null) {
            const retiring = stackApplication(store.database, stack, {}, applied, objects, options);
            await StackPlan.open(retiring, call.now, transaction);
            const managed = await reader
                .read(installation.table)
                .findMany({ where: { managerInstallationId: stack.id } });
            if (managed.length === 0) {
                await call.mutate(call.self, [
                    installation.call("finalize", installation.target(stack)),
                ]);
            }
            // wait for the installations it manages to go
            else {
                await call.observe(installation, stack, {
                    conditions: {},
                    fields: InstallationWait.of(installation, { managerInstallationId: stack.id }),
                });
            }

            return [];
        }
        // leave a stack without a revision
        else if (revision === undefined) {
            return [];
        }

        // require an evaluated revision of this stack
        const { definition } = revision;
        if (revision.installation.id !== stack.id || !definition) {
            throw StackError.of(
                "DEFINITION_INVALID",
                "revision is invalid: not an evaluated revision of this stack",
            );
        }

        // plan the declarations into the call, dropping them while the plan waits for its approval
        const applying = stackApplication(
            store.database,
            stack,
            definition,
            applied,
            objects,
            options,
        );
        const outcome = await transaction
            .savepoint(async () => {
                // plan and apply, stopping at a plan the space must approve
                const planned = await StackPlan.open(applying, call.now, transaction);
                const waiting = await Approval.waiting(
                    reader,
                    stack,
                    planned.plan,
                    call.environment.crypto,
                );
                if (waiting !== undefined) {
                    throw new ApprovalWait(waiting);
                }

                return {
                    waiting: undefined,
                    deferred: planned.plan.deferred,
                    wait: planned.waiting,
                    steps: planned.plan.steps,
                };
            })
            .catch((error: unknown) => {
                if (error instanceof ApprovalWait) {
                    return {
                        waiting: error.report,
                        deferred: undefined,
                        wait: undefined,
                        steps: [],
                    };
                }
                throw error;
            });

        // observe a plan waiting for its approval
        const isApplied = stack.appliedRevision?.id === revision.id;
        if (outcome.waiting !== undefined) {
            await call.observe(installation, stack, outcome.waiting);
        }
        // observe an applied revision whose records already match it
        else if (isApplied && outcome.steps.length === 0 && outcome.deferred === undefined) {
            if (!Status.isCurrent(stack, "Ready")) {
                const isFollowed = await new InstallationTarget(
                    stack,
                    this.#options.space,
                ).isCurrent(reader);
                await call.observe(installation, stack, readyApplied(isFollowed, {}));
            }
        }
        // observe it applied and forget its plan
        else if (outcome.deferred === undefined) {
            await call.observe(
                installation,
                stack,
                readyApplied(
                    await new InstallationTarget(stack, this.#options.space).isCurrent(reader),
                    {
                        plan: null,
                        approvedPlan: null,
                        ...InstallationWait.none,
                    },
                ),
            );
            await call.mutate(call.self, [
                Observation.call(installation, stack, {
                    conditions: {},
                    fields: {
                        appliedRevision: installationRevision.reference(stack.scope, revision.id),
                    },
                }),
            ]);

            // log the revision it applied over the one before
            this.#options.space.machine.scope.log.info("destack.stack.applied", {
                "destack.installation.id": stack.id,
                "destack.stack.revision": revision.id,
                "destack.stack.previous": stack.appliedRevision?.id ?? "",
                "destack.stack.steps": outcome.steps.length,
            });
        }
        // observe it waiting for what the rest of its document needs
        else {
            await call.observe(
                installation,
                stack,
                ready(
                    "WaitingForResources",
                    outcome.deferred,
                    planWait(present(outcome.wait, "the row the deferred plan waits for"), options),
                ),
            );
        }

        // answer the installations the plan's steps target
        return outcome.steps
            .map((step) => step.target.split("/"))
            .filter(([collection, name]) => collection === installation.name && name !== undefined)
            .map(([, name]) => String(name));
    }
}

/** A plan waiting for its approval, with what its installation reports. */
class ApprovalWait extends Error {
    /** What the installation reports while it waits. */
    readonly report: Observation;

    /** Wait with a report. */
    constructor(report: Observation) {
        super("the plan waits for its approval");
        this.report = report;
    }
}

/** Read the definition of the revision a stack applied last, empty before its first apply. */
async function appliedDefinition(
    reader: Pick<Snapshot, "read">,
    stack: Installation,
): Promise<JsonObject> {
    // read the applied revision, which a stack's evaluation always defines
    if (stack.appliedRevision === null) {
        return {};
    }
    const revision = await reader
        .read(installationRevision.table)
        .findFirst({ where: { id: stack.appliedRevision.id } });
    const definition = revision?.definition;
    if (definition === undefined || definition === null) {
        throw StackError.of(
            "DEFINITION_INVALID",
            "stack is invalid: missing applied evaluated revision",
        );
    }

    return definition;
}

/** Where a stack revision applies. */
export interface StackApplicationOptions extends Pick<RevisionOptions, "space"> {
    /** The object store running the handlers' calls as its principal. */
    readonly store: Pick<
        ObjectStore,
        | "principal"
        | "mutate"
        | "query"
        | "authorizeHere"
        | "clock"
        | "directory"
        | "isReplica"
        | "environment"
        | "release"
    >;
    /** Whether the stack's space is its account's home, which may declare into the account. */
    readonly isHome: boolean;
}

/** Create the stack of a document's declarations in its space. */
function stackApplication(
    database: DatabaseConnection,
    stack: Installation,
    document: JsonObject,
    applied: JsonObject,
    objects: readonly ObjectType[],
    options: StackApplicationOptions,
): Stack {
    // apply every declaration the machine supports in dependency order, those of installed types once the store serves them
    return new Stack({
        installing: (snapshot) => installedTypes(snapshot, stack, document, objects, options),
        // wait for a package's installation in the space, or for the ones the stack declares
        installed: (packageId) => ({
            object: installation,
            condition:
                packageId === undefined
                    ? { managerInstallationId: stack.id }
                    : { scope: stack.scope, packageId },
        }),
        database,
        objects,
        manager: { installationId: stack.id, packageId: stack.packageId },
        as: options.store.principal,
        declarer: () => Caller.of(options.store.principal),
        scope: stack.scope,
        document,
        applied,
        policies: [space.policy],
        ...(options.store.directory === undefined ? {} : { directory: options.store.directory }),
        ...options,
    });
}

/** List the installations a stack manages that follow a revision or select a release. */
async function followingInstallations(
    snapshot: Pick<Snapshot, "read">,
    stack: Installation,
): Promise<Installation[]> {
    const managed = await snapshot.read(installation.table).findMany({
        where: { scope: stack.scope, managerInstallationId: stack.id },
    });

    return managed.filter(
        (entry) => entry.targetRevision !== null || InstallationTarget.isPinned(entry),
    );
}

/** Read the object descriptions each installation of a stack declares, once it has a build. */
async function readDescriptions(
    snapshot: Pick<Snapshot, "read">,
    stack: Installation,
    following: readonly Installation[],
    options: Pick<StackApplicationOptions, "space">,
): Promise<{ readonly name: string; readonly described: ObjectDescription[] }[]> {
    const read = await Promise.all(
        following.map(async (entry) => {
            const scope = Installation.space(stack);
            const reader = await options.space.reader(snapshot, scope, entry.packageId, entry.id);

            return reader === undefined
                ? []
                : [{ name: entry.name, described: await ObjectDescription.read(reader) }];
        }),
    );

    return read.flat();
}

/** Read the types the builds of a stack's installations declare, and which follow a build. */
async function installedTypes(
    snapshot: Snapshot,
    stack: Installation,
    document: JsonObject,
    objects: readonly ObjectType[],
    options: StackApplicationOptions,
): Promise<{ readonly types: readonly ObjectType[]; readonly isPending: boolean }> {
    // declare the types of the installations following a build against the types they refer to
    const following = await followingInstallations(snapshot, stack);
    const described = await readDescriptions(snapshot, stack, following, options);
    const pool = ObjectTypePool.of(new RelationGraph(objects).known(KNOWN_TYPES));
    const types = pool.declare(described.flatMap((each) => each.described));

    // report an installation the document declares that follows no build yet
    const followed = new Set(described.map((each) => each.name));
    const names = Object.keys(
        schema.record(schema.string(), schema.unknown()).parse(document["installations"] ?? {}),
    );

    return { types, isPending: names.some((name) => !followed.has(name)) };
}

/** List the types stacks declare, once per table: the managed ones, roles and relationships. */
function declaredTypes(types: readonly ObjectType[]): readonly ObjectType[] {
    // take the managed types and the stack's roles and relationships, once per table
    const role = implementRole();
    const relationship = implementRelationship();
    const handled = [...types.filter((type) => type.isDeclarable()), role, relationship];

    return [...new Map(handled.map((type) => [type.table, type])).values()];
}

/** Describe an applied stack, synced once it runs its version. */
function readyApplied(isFollowed: boolean, fields: Readonly<Record<string, unknown>>) {
    const described = ready("Applied", "every declaration applied", fields);
    const synced = isFollowed ? { [SYNCED]: SYNCED_DECISION } : {};

    return { ...described, conditions: { ...described.conditions, ...synced } };
}

/** Describe a stack's ready observation: its reason, message and observed fields. */
function ready(reason: StackReadiness, message: string, fields: Readonly<Record<string, unknown>>) {
    const status = reason === "Applied" ? "true" : "false";

    return {
        conditions: { Ready: { status, reason, message } },
        fields,
    } as const;
}
