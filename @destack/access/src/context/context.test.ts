import { expect, refusal, test } from "@destack/test";
import { ACCESS_PACKAGE_ID, principal, ANONYMOUS } from "../declare/principal.ts";
import { PermissionReference } from "../declare/permission.ts";
import {
    AccessContext,
    Caller,
    CALLER_HEADER,
    CLOCK_TOLERANCE_MILLISECONDS,
    Credential,
} from "./context.ts";
import { schema } from "@destack/schema";

/** The time the caller's credential was verified at. */
const NOW = 1_800_000_000_000;

/** Alice, signed in. */
const alice: Caller = Caller.of(principal.user.reference("universe", "alice"));

/** The grant of an app of alice's. */
const GRANT = schema.identifier("grant").parse("grant-00000000-0000-7000-8000-000000000001");

/** Alice's session, verified for the access package in one space for a minute. */
const session: Credential = {
    kind: "session",
    id: "session-alice",
    audience: ACCESS_PACKAGE_ID,
    scope: "space-a",
    verifiedAt: NOW,
    expiresAt: NOW + 60_000,
};

test("roundtrip forwarded callers", async () => {
    // forward alice and her session in a request's headers
    const headers = new Headers();
    Caller.forward({ caller: alice, credential: session }, headers);

    // read back the forwarded and absent callers, and refuse a header that is not a JSON caller
    const read = Caller.forwarded(new Request("http://runner.test", { headers }));
    const absent = Caller.forwarded(new Request("http://runner.test"));
    const malformed = ["BAD_REQUEST", "CALLER_INVALID", "forwarded caller is invalid: malformed"];

    expect([read, absent, await refusedHeader("{}"), await refusedHeader("{")]).toEqual([
        { caller: alice, credential: session },
        undefined,
        malformed,
        malformed,
    ]);
});

test("read a context as its person confirmed it", () => {
    // confirm a permission in alice's session, for an app of hers and for her own code
    const permission = { packageId: ACCESS_PACKAGE_ID, type: "note", name: "delete" };
    const app = principal.client.reference("universe", "notes");
    const contexts = [
        AccessContext.of(alice, NOW, { credential: session }),
        AccessContext.of({ ...alice, actors: [app], grants: [GRANT] }, NOW),
        AccessContext.of(alice, NOW),
    ];
    const assurance = { level: 2, authenticatedAt: NOW };

    expect(contexts.map((each) => AccessContext.confirm(each, permission, 2).credential)).toEqual([
        { ...session, assurance },
        {
            kind: "approval",
            id: PermissionReference.key(permission),
            audience: ACCESS_PACKAGE_ID,
            verifiedAt: NOW,
            expiresAt: NOW + CLOCK_TOLERANCE_MILLISECONDS,
            assurance,
        },
        undefined,
    ]);
});

test("require current credentials", async () => {
    // check alice's session at times, audiences and scopes
    expect({
        live: await current(NOW + 59_999),
        lapsed: await current(NOW + 60_000),
        early: await current(NOW - 5_001),
        scope: await current(NOW, "space-b"),
    }).toEqual({
        live: "done",
        lapsed: [
            "UNAUTHORIZED",
            "CREDENTIAL_UNAUTHENTICATED",
            "authentication required: caller authentication is not current",
        ],
        early: [
            "UNAUTHORIZED",
            "CREDENTIAL_UNAUTHENTICATED",
            "authentication required: caller authentication is not current",
        ],
        scope: [
            "UNAUTHORIZED",
            "AUDIENCE_UNAUTHENTICATED",
            "authentication required: caller authentication has a different audience or scope",
        ],
    });
});

/** Require alice's session current at a time, audience and scope, reading its refusal. */
function current(now: number, scope = "space-a", audience = ACCESS_PACKAGE_ID) {
    return refusal(
        Promise.resolve().then(() => Credential.requireCurrent(session, audience, now, scope)),
    );
}

test("read credential keys and lapses", () => {
    expect([
        Credential.key(session),
        Credential.clamp(session, NOW + 90_000),
        Credential.clamp(session, NOW),
    ]).toEqual(["session:session-alice", NOW + 59_999, NOW]);
});

/** Read the refusal of a caller forwarded in a header. */
function refusedHeader(header: string) {
    return refusal(
        Promise.resolve().then(() =>
            Caller.forwarded(
                new Request("http://runner.test", { headers: { [CALLER_HEADER]: header } }),
            ),
        ),
    );
}

test("require grants per actor", async () => {
    // build an agent and its sub-agent acting for alice, with and without their grants
    const agent = principal.installation.reference("space-1", "installation-agent");
    const subagent = principal.installation.reference("space-1", "installation-subagent");
    const grant = schema.identifier("grant").parse("grant-019f5530-8000-7000-8000-0000000000c1");
    const permissions = [{ permission: "*" as const, scope: "space-1" }];

    // accept a grant per actor, an impersonation and a limited person, refuse the other chains
    expect([
        await chained({ ...alice, actors: [agent], grants: [grant] }),
        await chained({ ...alice, actors: [agent, subagent], grants: [grant, grant] }),
        await chained({ ...alice, actors: [agent] }),
        await chained({ ...alice, grants: [grant] }),
        await chained({ ...alice, actors: [agent, subagent], grants: [grant] }),
        await chained({ ...alice, subject: ANONYMOUS, actors: [agent], grants: [grant] }),
        await chained({ ...alice, permissions }),
        await chained({ ...alice, actors: [agent], permissions }),
    ]).toEqual([
        "done",
        "done",
        "done",
        [
            "UNAUTHORIZED",
            "DELEGATION_UNAUTHENTICATED",
            "authentication required: a delegation chain needs a grant per actor",
        ],
        [
            "UNAUTHORIZED",
            "DELEGATION_UNAUTHENTICATED",
            "authentication required: a delegation chain needs a grant per actor",
        ],
        [
            "UNAUTHORIZED",
            "DELEGATION_UNAUTHENTICATED",
            "authentication required: delegation chain is inconsistent",
        ],
        "done",
        [
            "UNAUTHORIZED",
            "DELEGATION_UNAUTHENTICATED",
            "authentication required: a delegation chain needs a grant per actor",
        ],
    ]);
});

/** Require a caller's delegation chain, reading its refusal. */
function chained(caller: Caller) {
    return refusal(Promise.resolve().then(() => Caller.requireChain(caller)));
}
