import { AccessContext, type Authentication, type GrantPermission } from "@destack/access";
import { AccessError } from "@destack/access/error";
import { Failure } from "@destack/error";
import { SpaceAddress, type UniverseOrigin } from "@destack/account/address";
import {
    ApprovalRequest,
    ApprovalRequestDecision,
    ApprovalRequestOutcome,
    ApprovalRequestReview,
} from "@destack/account/authentication";
import type { BetterAuthAuthenticator } from "@destack/account/better-auth";
import { Directory } from "@destack/account/client";
import { AccountError } from "@destack/account/error";
import { space } from "@destack/account/object";
import type { PackageId } from "@destack/package";
import { installation } from "@destack/installation/object";
import installationPackage from "@destack/installation/package";
import { approval, CallError, CallSite, type Fetch, RequestBody } from "@destack/object";
import { ObjectError, refuseInput } from "@destack/object/error";
import { type ClientOptions, ObjectCollection } from "@destack/object/client";
import objectPackage from "@destack/object/package";
import type { ObjectStore } from "@destack/object/server";
import { type Identifier, present } from "@destack/schema";

/** What an approval request endpoint authenticates, reads and calls spaces with. */
export interface ApprovalRequestOptions {
    /** The universe's address. */
    readonly origin: UniverseOrigin;
    /** The universe's store, whose directory places the spaces. */
    readonly store: ObjectStore;
    /** The sign-in reading a browser's session, and signing its person's tokens. */
    readonly authenticator: Pick<BetterAuthAuthenticator, "authenticate" | "token">;
    /** The transport reaching the spaces' machines. */
    readonly send: Fetch;
}

/** A review without a plan. */
const PLANLESS = { requests: [], deletions: [], steps: [] };

/** The approvals an approval view reads and decides in a space, as the signed-in person. */
export class ApprovalRequestEndpoint {
    /** What it authenticates, reads and calls spaces with. */
    readonly #options: ApprovalRequestOptions;

    /** Answer an approval view with a universe's options. */
    constructor(options: ApprovalRequestOptions) {
        this.#options = options;
    }

    /** Read an approval, or decide it as the signed-in person. */
    async fetch(request: Request): Promise<Response> {
        // answer a failure as calls do, and store no answer
        const { telemetry } = this.#options.store.environment;
        const answer = await this.#answer(request).catch((error: unknown) =>
            CallError.response(error, telemetry),
        );
        answer.headers.set("cache-control", "no-store");

        return answer;
    }

    /** Answer a view's read or decision, refusing with the space's or the sign-in's error. */
    async #answer(request: Request): Promise<Response> {
        // refuse other methods
        if (request.method !== "GET" && request.method !== "POST") {
            return new Response(null, { status: 405, headers: { allow: "GET, POST" } });
        }

        // require a person signed in on the universe's own pages
        const authentication = await this.#options.authenticator.authenticate(
            request,
            objectPackage.id,
        );
        if (authentication === undefined) {
            throw AccountError.of(
                "SIGN_IN_UNAUTHENTICATED",
                "authentication required: the person is not signed in",
            );
        }

        // read the approval
        if (request.method === "GET") {
            const query = Object.fromEntries(new URL(request.url).searchParams);
            const asked = ApprovalRequest.safeParse(query);
            if (!asked.success) {
                throw refuseInput(query, asked.error.issues);
            }

            await this.#requireSpace(asked.data, authentication);

            return Response.json(await this.#review(asked.data, authentication));
        }
        // decide it
        else {
            const body = await RequestBody.json(request, "a decision");
            const asked = ApprovalRequestDecision.safeParse(body);
            if (!asked.success) {
                throw refuseInput(body, asked.error.issues);
            }

            // read the way back first, as a decision stands
            await this.#requireSpace(asked.data, authentication);
            const location = await this.#location(asked.data, authentication);
            await this.#decide(asked.data, authentication);

            return Response.json(ApprovalRequestOutcome.parse({ location }));
        }
    }

    /** Refuse a space the person cannot read, which would otherwise learn who they are. */
    async #requireSpace(asked: ApprovalRequest, authentication: Authentication): Promise<void> {
        if (!(await this.#isReadable(asked.space, authentication))) {
            throw AccountError.of("APPROVAL_NOT_FOUND", "approval not found");
        }
    }

    /** Read what an approval asks, with the steps of an installation's plan. */
    async #review(
        asked: ApprovalRequest,
        authentication: Authentication,
    ): Promise<ApprovalRequestReview> {
        // read the approval in its space's words
        const { space: scope, id } = asked;
        const { environment } = this.#options.store;
        const target = await this.#target(objectPackage.id, authentication, scope, [
            { permission: approval.permission("read"), scope, objectId: id, method: "review" },
            // tell whether the person may decide, without deciding
            { permission: approval.permission("decide"), scope, objectId: id, method: "review" },
        ]);
        const { approval: approvals } = ObjectCollection.http(objectPackage, target, environment);
        const review = await approvals.review({ scope, id }).catch(refuse);

        // read the plan of the installation it is about
        const { reference } = review.object;
        const planned = installation.is(reference)
            ? await this.#plan(asked, installation.identifier(reference.id), authentication)
            : PLANLESS;
        const location = await this.#location(asked, authentication);

        // leave out the permission to roll the plan out, which the plan itself describes
        const permissions = planned === PLANLESS ? review.permissions : [];

        return ApprovalRequestReview.parse({
            review: { ...review, permissions },
            ...planned,
            location,
        });
    }

    /** Read the plan an approval asks for, empty once another plan waits. */
    async #plan(
        asked: ApprovalRequest,
        id: Identifier<"installation">,
        authentication: Authentication,
    ): Promise<Omit<ApprovalRequestReview, "review" | "location">> {
        // read the plan that waits now
        const { space: scope } = asked;
        const { environment } = this.#options.store;
        const target = await this.#target(installationPackage.id, authentication, scope, [
            { permission: installation.permission("read"), scope, objectId: id, method: "plan" },
        ]);
        const objects = ObjectCollection.http(installationPackage, target, environment);
        const waiting = await objects.installation.plan({ scope, id }).catch(refuse);
        if (waiting?.approval?.id !== asked.id) {
            return PLANLESS;
        }

        // list the steps that neither ask nor delete, without those inside a removed target
        const { plan, version, current } = waiting;
        const removed = plan.steps.filter(({ action }) => action === "delete");
        const steps = plan.steps.filter(
            ({ risk, target: address }) =>
                risk !== "privileged" &&
                risk !== "destructive" &&
                !removed.some((each) => address.startsWith(`${each.target}/`)),
        );

        return {
            requests: present(waiting.requests, "what the plan asks for"),
            deletions: present(waiting.deletions, "what the plan deletes"),
            steps: steps.map((step) => `${step.target}: ${step.detail}`),
            ...(version === undefined ? {} : { version }),
            ...(current === undefined ? {} : { current }),
        };
    }

    /** Approve or reject an approval in its space. */
    async #decide(
        { space: scope, id, decision }: ApprovalRequestDecision,
        authentication: Authentication,
    ): Promise<void> {
        // call the one method as the person
        const { environment } = this.#options.store;
        const target = await this.#target(objectPackage.id, authentication, scope, [
            {
                permission: approval.permission("decide"),
                scope,
                objectId: id,
                method: decision,
            },
        ]);
        const { approval: approvals } = ObjectCollection.http(objectPackage, target, environment);
        await approvals[decision]({ scope, id }).then(undefined, refuse);
    }

    /** Locate a package in a space, called as the person and limited to some permissions. */
    async #target(
        audience: PackageId,
        authentication: Authentication,
        scope: Identifier<"space">,
        permissions: readonly GrantPermission[],
    ): Promise<ClientOptions> {
        // locate the package, and sign the person's token for it
        const { store, authenticator, send } = this.#options;
        const directory = new Directory(store.database.snapshot());
        const url = await directory.package(scope, audience, store.environment.clock.now());
        const token = await authenticator.token(authentication, {
            audience,
            partition: scope,
            permissions,
        });

        return { url, headers: { authorization: `Bearer ${token}` }, fetch: send };
    }

    /** Read where the browser goes back to: a Home the person can open, else their own. */
    async #location(asked: ApprovalRequest, authentication: Authentication): Promise<string> {
        // read the space of the address
        const { origin, store } = this.#options;
        const own = origin.page("start").href;
        const back = asked.return === undefined ? undefined : new URL(asked.return);
        const home = back === undefined ? undefined : origin.home(back);
        const directory = new Directory(store.database.snapshot());
        const found =
            home === undefined ? undefined : await directory.find(space, SpaceAddress.of(home));
        if (back === undefined || home === undefined || found === undefined) {
            return own;
        }

        // require the person's access to it, and its machine's own address
        const isReadable = await this.#isReadable(found.id, authentication);
        const placed = await directory.serving(found.id, store.environment.clock.now());
        const isServed = placed !== undefined && origin.space(home, placed.url) === back.origin;

        return isReadable && isServed
            ? `${back.origin}${back.pathname}${back.search}${back.hash}`
            : own;
    }

    /** Report whether the person can read a space, before anything of theirs reaches it. */
    async #isReadable(id: string, authentication: Authentication): Promise<boolean> {
        // read the account the space is in
        const { store } = this.#options;
        const found = await store.database
            .snapshot()
            .read(space.table)
            .findFirst({ where: { id: space.identifier(id) } });
        if (found === undefined) {
            return false;
        }

        // list the space there as the person
        const caller = AccessContext.authenticated(authentication, store.environment.clock.now());
        const { items } = await store.query(
            caller,
            space.call("list", {
                ...space.in(found.scope),
                where: { id: found.id },
                permission: "read",
            }),
            CallSite.client,
        );

        return items.length === 1;
    }
}

/** Refuse with what a person can do about a space's error. */
function refuse(error: unknown): never {
    // hide whether the approval exists
    if (AccessError.is(error, "SCOPE_NOT_FOUND") || ObjectError.is(error, "OBJECT_NOT_FOUND")) {
        throw AccountError.of("APPROVAL_NOT_FOUND", "approval not found", { cause: error });
    }
    // tell that the engine does not read the token
    else if (AccessError.is(error, "TOKEN_UNAUTHENTICATED")) {
        throw AccountError.of(
            "ENGINE_BLOCKED",
            "cannot decide the approval: the space runs an older engine",
            { cause: error },
        );
    }
    // tell that the computer does not answer
    else if (Failure.isOutage(Failure.of(error))) {
        throw AccountError.of(
            "MACHINE_UNAVAILABLE",
            "machine of the space is unavailable: it does not answer",
            { cause: error },
        );
    }
    throw error;
}
