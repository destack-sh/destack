import {
    installation,
    Installation,
    PLANNED_CONDITION,
    type InstallationPlan,
} from "@destack/installation/object";
import { space } from "@destack/account/object";
import type { Snapshot } from "@destack/db/database";
import {
    approval,
    AWAITING_APPROVAL,
    grantRequest,
    type GrantRequest,
    MethodCall,
    type ObjectType,
    type Report,
    Provisioned,
    type ResourceType,
    StepDescription,
} from "@destack/object";
import { argument, t } from "@destack/locale";
import { type Release, release } from "@destack/registry/object";
import { Address, Plan, type Risk, type Step } from "@destack/resource";
import { AccessContext, Caller, Grant, type GrantPermission, principal } from "@destack/access";
import { type ObjectTypeReference, Scope, Subject } from "@destack/sync";
import type { Crypto } from "@destack/environment";
import type { FamilyError } from "@destack/error";
import { canonicalize, Digest, present } from "@destack/schema";
import { InstallationError } from "@destack/installation/error";
import type { SpacePartition } from "../space/partition.ts";

/** One plan of a rollout and the object accepting it. */
type RolloutPlan =
    | {
          /** An installation's own plan. */
          readonly kind: "installation";
          /** The installation accepting its own plan. */
          readonly object: typeof installation;
          /** The installation. */
          readonly id: string;
          /** The plan as its controller planned it. */
          readonly plan: Plan;
      }
    | {
          /** A resource's plan. */
          readonly kind: "resource";
          /** The resource kind accepting the plan. */
          readonly object: ResourceType<typeof space>;
          /** The resource. */
          readonly id: string;
          /** The address the plan's steps join under. */
          readonly address: string;
          /** The plan as its controller planned it. */
          readonly plan: Plan;
      };

/** The segments before an installation's own steps: its type, its name and its release. */
const RELEASE_DEPTH = 4;

/** An installation's rollout: the plans it and its managed, owned or bound resources wait on. */
export class Rollout {
    /** The installation it rolls out. */
    readonly target: Installation;
    /** The waiting plans in the order the installations were read. */
    readonly plans: readonly RolloutPlan[];
    /** The installation and those it manages, whose resources the plans change. */
    readonly installations: readonly Installation[];

    /** Collect an installation's waiting plans. */
    constructor(
        target: Installation,
        plans: readonly RolloutPlan[],
        installations: readonly Installation[],
    ) {
        this.target = target;
        this.plans = plans;
        this.installations = installations;
    }

    /** Read the plans an installation and the installations it manages wait on. */
    static async read(
        view: Pick<Snapshot, "read">,
        resources: readonly ResourceType<typeof space>[],
        target: Installation,
        crypto: Pick<Crypto, "digest">,
    ): Promise<Rollout> {
        // walk the installation and those it manages and take each resource's plan once
        const waiting: RolloutPlan[] = [];
        const seen = new Set<string>();
        const walked = new Set<string>();
        const queue: Installation[] = [target];
        for (const entry of queue) {
            // refuse a manager cycle, which the managed installations' tree forbids
            if (walked.has(entry.id)) {
                throw new TypeError(`installation '${entry.id}' manages itself through a cycle`);
            }
            walked.add(entry.id);

            // take its own unapproved plan
            const installed = entry;
            const isAwaiting =
                installed.conditions[PLANNED_CONDITION]?.reason === AWAITING_APPROVAL;
            if (
                installed.plan !== null &&
                isAwaiting &&
                !(await Rollout.#isApproved(installed, crypto))
            ) {
                const { plan } = installed;
                waiting.push({
                    kind: "installation",
                    object: installation,
                    id: entry.id,
                    plan,
                });
            }

            // take the waiting plans of its managed, owned or bound resources
            if (resources.length > 0) {
                for (const { object, row } of await Installation.resources(
                    view,
                    resources,
                    entry,
                )) {
                    const plan = row.plan;
                    const isWaiting = Provisioned.condition(row)?.reason === AWAITING_APPROVAL;
                    const isApproved = await Rollout.#isApproved(row, crypto);
                    if (isWaiting && plan !== null && !isApproved && !seen.has(row.id)) {
                        seen.add(row.id);
                        const address = Address.join(object.name, row.name);
                        waiting.push({ kind: "resource", object, id: row.id, address, plan });
                    }
                }
            }

            // queue the installations it manages
            const managed = await view.read(installation.table).findMany({
                where: { scope: entry.scope, managerInstallationId: entry.id },
            });
            queue.push(...managed);
        }

        return new Rollout(target, waiting, queue);
    }

    /**
     * Join the waiting plans into the one plan an approver reviews.
     *
     * The target's own steps leave out its release, which the grant's condition has.
     */
    plan(): Plan {
        return {
            steps: this.plans.flatMap((entry) =>
                entry.plan.steps.map((step) => {
                    // address a resource's step below the resource
                    if (entry.kind === "resource") {
                        return { ...step, target: Address.join(entry.address, step.target) };
                    }
                    // address the target's own step below its name
                    else if (entry.id === this.target.id) {
                        const below = Address.below(step.target, RELEASE_DEPTH);

                        return {
                            ...step,
                            target: Address.join("installation", this.target.name, below),
                        };
                    }
                    // keep the release of an installation it manages
                    else {
                        return step;
                    }
                }),
            ),
        };
    }

    /** Ask the space to roll out the waiting plan, returning a plan it newly asks. */
    async request(call: MethodCall): Promise<Digest | undefined> {
        // read the plan waiting and its digest, none when nothing waits or its source is unresolved
        const plan = this.plan();
        const { crypto } = call.environment;
        const { source, version } = this.target;
        const isResolved = version !== null || source.kind === "distribution";
        const digest =
            !isResolved || plan.steps.length === 0 ? undefined : await Plan.digest(plan, crypto);
        if (digest === undefined && this.target.rollout === null) {
            return undefined;
        }

        // read the installation's rollout requests, and those asking for this plan and version
        const requests = await this.requests(call);
        const isCurrent = (row: GrantRequest["row"]) => this.#isAsking(row, digest);
        const current = requests.filter(isCurrent);

        // withdraw requests for other plans and versions, and ask for this one once
        const { target, installer } = this;
        const app = target.title ?? target.name;
        const next = await this.release(call);
        const acting = AccessContext.of(Caller.of(installer), call.now);
        const stale = requests.filter((row) => row.state === "open" && !isCurrent(row));
        const asking =
            digest === undefined || current.length > 0
                ? []
                : [
                      grantRequest.call("create", {
                          ...grantRequest.in(target.scope),
                          parent: { ...installation.typeReference, id: target.id },
                          delegate: installer,
                          permissions: [
                              {
                                  permission: installation.permission("apply"),
                                  scope: target.scope,
                                  objectId: target.id,
                                  where: this.#condition(digest),
                              },
                          ],
                          reason:
                              next === undefined
                                  ? {
                                        ...t`Update ${argument("app")} to your latest changes`,
                                        values: { app },
                                    }
                                  : {
                                        ...t`Update ${argument("app")} to ${argument("version")}`,
                                        values: { app, version: next.version },
                                    },
                      }),
                  ];
        const calls = [
            ...stale.map((row) => grantRequest.call("withdraw", grantRequest.target(row))),
            ...asking,
        ];
        if (calls.length > 0) {
            await call.mutate(acting, calls);
        }

        // roll the plan out once granted and not rejected, acting for the space
        const isRejected = current.some((row) => row.state === "rejected");
        const isGranted = !isRejected && current.some((row) => row.state === "approved");
        if (digest !== undefined && isGranted) {
            const delegator = principal.space.reference(Scope.universe.id, target.scope);
            const chain = { subject: delegator, actors: [installer] };
            const caller = await Grant.chain(call, chain, call.now);
            await call.mutate(AccessContext.of(caller, call.now), [
                installation.call("apply", {
                    ...installation.target({ scope: target.scope, id: target.id }),
                    plan: digest,
                }),
            ]);
        }

        return digest === undefined || asking.length === 0 ? undefined : Digest.parse(digest);
    }

    /** Describe what the waiting plans ask for and delete, as an approver reads them. */
    async describe(
        call: MethodCall,
        partition: Pick<SpacePartition, "running" | "machine">,
    ): Promise<Required<Pick<InstallationPlan, "requests" | "deletions">>> {
        // describe each release's requests, whose steps lie below the release's address
        const find = (reference: ObjectTypeReference) => call.type(reference);
        const requests = this.#steps("privileged").map(({ kind, step }) =>
            StepDescription.request(
                kind === "resource"
                    ? step
                    : { ...step, target: Address.below(step.target, RELEASE_DEPTH) },
                find,
            ),
        );

        // describe what the plans delete, by the types of the images running until then
        const destructive = this.#steps("destructive");
        const types = destructive.length === 0 ? [] : await this.#types(call, partition);
        const deletions = destructive.flatMap(({ step }) => StepDescription.deletions(step, types));

        return {
            requests: StepDescription.distinct(requests),
            deletions: StepDescription.distinct(deletions),
        };
    }

    /** Read the types of the images the installations run. */
    async #types(
        call: MethodCall,
        partition: Pick<SpacePartition, "running" | "machine">,
    ): Promise<ObjectType[]> {
        const snapshot: Pick<Snapshot, "read"> = { read: (table) => call.read(table) };
        const declared = await Promise.all(
            this.installations.map(async (row) => {
                const image = await partition.running(snapshot, row.packageId, row);

                return image === undefined
                    ? undefined
                    : await partition.machine.cache.types(image, (reference) =>
                          call.type(reference),
                      );
            }),
        );

        return declared.flatMap((types) => types ?? []);
    }

    /** List the waiting steps of a risk, each with its plan's kind. */
    #steps(risk: Risk): { readonly kind: RolloutPlan["kind"]; readonly step: Step }[] {
        return this.plans.flatMap(({ kind, plan }) =>
            plan.steps.filter((step) => step.risk === risk).map((step) => ({ kind, step })),
        );
    }

    /** Read the release it rolls out, absent for a build. */
    async release(reader: Pick<Snapshot, "read">): Promise<Release | undefined> {
        const { version } = this.target;

        return version !== null && release.is(version)
            ? await reader
                  .read(release.table)
                  .findFirst({ where: { id: release.identifier(version.id) } })
            : undefined;
    }

    /** Find the rejection of the waiting plan, which stands until the plan changes. */
    async findRejection(
        view: Pick<Snapshot, "read">,
        crypto: Pick<Crypto, "digest">,
    ): Promise<FamilyError<"PLAN_BLOCKED"> | undefined> {
        // find a rejected request for the plan
        const digest = await Plan.digest(this.plan(), crypto);
        const requests = await this.requests(view);
        const isRejected = requests.some(
            (row) => row.state === "rejected" && this.#isAsking(row, digest),
        );

        return isRejected
            ? InstallationError.of(
                  "PLAN_BLOCKED",
                  `cannot approve plan '${digest}': was rejected, so change the installation for another plan`,
              )
            : undefined;
    }

    /** Read the rollout's grant requests, open, approved or rejected. */
    async requests(reader: Pick<Snapshot, "read">): Promise<GrantRequest["row"][]> {
        return reader.read(grantRequest.table).findMany({
            where: {
                scope: this.target.scope,
                parent: { ...installation.typeReference, id: this.target.id },
                state: { in: ["open", "approved", "rejected"] },
            },
        });
    }

    /** Bind a plan's grant to the version now: a release, or any build, as each save makes one. */
    #condition(digest: string): NonNullable<GrantPermission["where"]> {
        const { version } = this.target;

        return {
            rollout: digest,
            "version-type": version === null ? { isNull: true } : version.type,
            ...(version !== null && release.is(version) ? { "version-id": version.id } : {}),
        };
    }

    /** Report whether a request asks for a plan at the version now, a rejected one at any. */
    #isAsking(row: GrantRequest["row"], digest: string | undefined): boolean {
        // compare the plan, then the whole condition
        const condition = row.permissions[0]?.where;
        if (digest === undefined || condition?.["rollout"] !== digest) {
            return false;
        }

        return (
            row.state === "rejected" ||
            canonicalize(condition) === canonicalize(this.#condition(digest))
        );
    }

    /** Find the approval of a plan's request and its state, absent before the request opens. */
    async find(
        reader: Pick<Snapshot, "read">,
        digest: string,
    ): Promise<InstallationPlan["approval"]> {
        // find the plan's one request, then the approval it asks
        const requests = await this.requests(reader);
        const request = requests.find((row) => this.#isAsking(row, digest));
        const found =
            request === undefined
                ? undefined
                : await reader.read(approval.table).findFirst({
                      where: { scope: this.target.scope, parent: { id: request.id } },
                  });

        return found === undefined ? null : { id: found.id, state: found.state };
    }

    /** The principal the installation acts as. */
    get installer(): Subject {
        return principal.installation.reference(this.target.scope, this.target.id);
    }

    /** Accept each waiting plan on its object as the space, where the object lives. */
    async apply(
        reviewed: string,
        context: Pick<MethodCall, "mutate" | "self" | "environment">,
    ): Promise<Plan> {
        // require the plan waiting now
        const plan = this.plan();
        const { crypto } = context.environment;
        await Rollout.#require(plan.steps.length === 0 ? null : plan, reviewed, crypto);

        // accept each plan as its controller planned it, as the space
        const approvals = await Promise.all(
            this.plans.map(async (entry) =>
                entry.object.call("approvePlan", {
                    id: entry.id,
                    plan: await Plan.digest(entry.plan, crypto),
                }),
            ),
        );
        await context.mutate(context.self, approvals);

        return plan;
    }

    /** Report whether a row's plan is the approved one. */
    static async #isApproved(
        row: { readonly plan: Plan | null; readonly approvedPlan: string | null },
        crypto: Pick<Crypto, "digest">,
    ): Promise<boolean> {
        return (
            row.plan !== null &&
            row.approvedPlan !== null &&
            row.approvedPlan === (await Plan.digest(row.plan, crypto))
        );
    }

    /** Require a plan waiting for approval as an approver reviewed it, answering its digest. */
    static async #require(
        plan: Plan | null,
        reviewed: string,
        crypto: Pick<Crypto, "digest">,
    ): Promise<string> {
        // refuse approving without a waiting plan
        if (plan === null) {
            throw InstallationError.of(
                "PLAN_BLOCKED",
                "cannot apply the plan: not awaiting approval",
            );
        }

        // refuse a plan other than the reviewed one
        const digest = await Plan.digest(plan, crypto);
        if (digest !== reviewed) {
            throw InstallationError.of(
                "PLAN_BLOCKED",
                `cannot apply plan '${reviewed}': plan '${digest}' is waiting for approval`,
            );
        }

        return digest;
    }

    /** Describe an installation's own plan waiting for approval. */
    static async waiting(
        snapshot: Pick<Snapshot, "read">,
        target: Installation,
        plan: Plan,
        crypto: Pick<Crypto, "digest">,
    ): Promise<Report | undefined> {
        // pass a plan below the space's threshold, already approved, or resuming an approved plan
        const scoped = present(
            await snapshot
                .read(space.table)
                .findFirst({ where: { id: Installation.space(target) } }),
            `space ${target.scope}`,
        );
        const digest = await Plan.digest(plan, crypto);
        if (
            !Plan.isAtLeast(plan, scoped.approval) ||
            target.approvedPlan === digest ||
            (await Rollout.#isResumed(target, plan, crypto))
        ) {
            return undefined;
        }

        // describe it waiting, leaving the digest to the joined plan its grant request asks
        const { length } = plan.steps;
        const message = `waiting for approval of ${length} step${length === 1 ? "" : "s"}`;

        return {
            decision: { status: "unknown", reason: AWAITING_APPROVAL, message },
            fields: { plan },
        };
    }

    /** Decide whether a plan resumes an approved plan of the installation, each step approved. */
    static async #isResumed(
        target: Installation,
        plan: Plan,
        crypto: Pick<Crypto, "digest">,
    ): Promise<boolean> {
        // require the stored plan to be the approved one
        const { plan: kept, approvedPlan } = target;
        if (kept === null || approvedPlan !== (await Plan.digest(kept, crypto))) {
            return false;
        }

        // require each step among the approved ones
        const approved = new Set(kept.steps.map((step) => canonicalize(step)));

        return plan.steps.every((step) => approved.has(canonicalize(step)));
    }
}
