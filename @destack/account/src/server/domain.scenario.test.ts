import type { ObjectClient, ObjectsOf } from "@destack/object/client";
import { Subject } from "@destack/sync";
import { expect, test, refusal } from "@destack/test";
import accountPackage from "../package.ts";
import { TestDomain } from "../../tests/fixture/domain.ts";

/** Serve a hostname in an account as a client of the account package. */
function serve(
    client: ObjectClient<ObjectsOf<typeof accountPackage>>,
    accountId: string,
    name: string,
) {
    return client.hostname.create({
        accountId,
        name,
    });
}

/** Write the row of a domain the fixture's owner claimed now, unverified. */
function claimedDomain(fixture: TestDomain, id: string) {
    const creator = fixture.owner.subject;

    return {
        id,
        scope: fixture.accountId,
        name: fixture.name,
        verifiedAt: null,
        revision: 1,
        labels: {},
        createdAt: fixture.clock.now(),
        createdBy: Subject.object(creator),
        updatedAt: fixture.clock.now(),
        updatedBy: Subject.object(creator),
        managerInstallationId: null,
        managerPackageId: null,
        managerName: null,
        managerObject: null,
        detachedAt: null,
        detachedFields: [],
    };
}

test("verify a domain by TXT record", async () => {
    await using fixture = await TestDomain.open();
    const { accountId, name } = fixture;
    const owner = fixture.owner.client(accountPackage);
    const verify = (id: string) =>
        owner.domain.verify({
            scope: accountId,
            id,
        });

    // claim the domain for the account on a plan with custom domains
    fixture.accounts.entitlement.allow(accountId, { kind: "resource", resource: "domain" });
    const claimed = await owner.domain.create({
        scope: accountId,
        name,
    });
    const record = claimedDomain(fixture, claimed.id);
    expect(claimed).toEqual(record);

    // refuse verification before the challenge record exists
    const challenge = `_destack.${name}`;
    expect(await refusal(verify(claimed.id))).toEqual([
        "PRECONDITION_FAILED",
        "CHALLENGE_BLOCKED",
        `cannot verify the domain: publish a TXT record '${challenge}' with 'destack-verify=${accountId}' first`,
    ]);

    // verify once the record exists and refuse a second verification
    fixture.dns.publish(claimed);
    const verified = { ...record, verifiedAt: fixture.clock.now(), revision: 2 };
    expect(await verify(claimed.id)).toEqual(verified);
    expect(await refusal(verify(claimed.id))).toEqual([
        "PRECONDITION_FAILED",
        "DOMAIN_BLOCKED",
        `cannot verify domain '${name}': already verified`,
    ]);
    expect(await owner.domain.get({ scope: accountId, id: claimed.id })).toEqual(verified);

    // read only the challenge name each time
    expect(fixture.dns.lookups).toEqual([challenge, challenge]);
});

test("refuse IP and wildcard domains", async () => {
    await using fixture = await TestDomain.open();
    const { accountId } = fixture;
    const owner = fixture.owner.client(accountPackage);
    const claim = (name: string) =>
        owner.domain.create({
            scope: accountId,
            name,
        });

    // refuse IP literals and wildcards
    const malformed = [
        "BAD_REQUEST",
        "INPUT_INVALID",
        "invalid input: name: hostnames are lowercase ASCII labels, punycode for others",
    ];
    expect(await refusal(claim("*.example.com"))).toEqual(malformed);
    expect(await refusal(claim("192.168.0.1"))).toEqual([
        "BAD_REQUEST",
        "INPUT_INVALID",
        "invalid input: name: top-level labels have a letter",
    ]);
    expect(await refusal(claim("[::1]"))).toEqual([
        "BAD_REQUEST",
        "INPUT_INVALID",
        "invalid input: name: hostnames are lowercase ASCII labels, punycode for others; name: top-level labels have a letter",
    ]);
    expect(await owner.domain.findMany({ scope: accountId })).toEqual([]);
});

test("refuse a verified domain", async () => {
    await using fixture = await TestDomain.open();
    const { accountId, otherId, name } = fixture;
    const owner = fixture.owner.client(accountPackage);
    const rival = fixture.rival.client(accountPackage);

    // claim the domain in both accounts on plans with custom domains
    fixture.accounts.entitlement.allow(accountId, { kind: "resource", resource: "domain" });
    fixture.accounts.entitlement.allow(otherId, { kind: "resource", resource: "domain" });
    const first = await owner.domain.create({
        scope: accountId,
        name,
    });
    const second = await rival.domain.create({
        scope: otherId,
        name,
    });

    // publish both records and verify the first
    fixture.dns.publish(first);
    fixture.dns.publish(second);
    await owner.domain.verify({
        scope: accountId,
        id: first.id,
    });

    // refuse the second although its record exists too
    expect(
        await refusal(
            rival.domain.verify({
                scope: otherId,
                id: second.id,
            }),
        ),
    ).toEqual([
        "CONFLICT",
        "DOMAIN_EXISTS",
        `verified domain '${name}' already exists: another owner verified it`,
    ]);
    expect(await rival.domain.get({ scope: otherId, id: second.id })).toEqual(second);
});

test("serve hostnames below a domain", async () => {
    await using fixture = await TestDomain.open();
    const { accountId, otherId, name } = fixture;
    const owner = fixture.owner.client(accountPackage);
    const rival = fixture.rival.client(accountPackage);
    const notes = `notes.${name}`;

    // refuse a hostname before its domain is verified
    fixture.accounts.entitlement.allow(accountId, { kind: "resource", resource: "domain" });
    const claimed = await owner.domain.create({
        scope: accountId,
        name,
    });
    expect(await refusal(serve(owner, accountId, notes))).toEqual([
        "PRECONDITION_FAILED",
        "DOMAIN_BLOCKED",
        `cannot serve hostname '${notes}': verify a domain of it first`,
    ]);
    fixture.dns.publish(claimed);
    await owner.domain.verify({
        scope: accountId,
        id: claimed.id,
    });
    await serve(owner, accountId, notes);
    await serve(owner, accountId, name);
    await serve(owner, accountId, `*.${name}`);

    // refuse the rival a hostname below the domain
    expect(await refusal(serve(rival, otherId, `blog.${name}`))).toEqual([
        "PRECONDITION_FAILED",
        "DOMAIN_BLOCKED",
        `cannot serve hostname 'blog.${name}': verify a domain of it first`,
    ]);
    const remove = () =>
        owner.domain.delete({
            scope: accountId,
            id: claimed.id,
        });
    const covered = [name, notes, `*.${name}`].toSorted().join(", ");
    expect(await refusal(remove())).toEqual([
        "PRECONDITION_FAILED",
        "HOSTNAMES_BLOCKED",
        `cannot remove domain '${name}': hostnames below it are in use, '${covered}'`,
    ]);
    expect(
        (await owner.hostname.findMany({ scope: accountId })).map((entry) => entry.name).toSorted(),
    ).toEqual([name, notes, `*.${name}`].toSorted());
});

test("hide domains from strangers", async () => {
    await using fixture = await TestDomain.open();
    const { accountId, name } = fixture;
    const owner = fixture.owner.client(accountPackage);
    const stranger = fixture.stranger.client(accountPackage);
    fixture.accounts.entitlement.allow(accountId, { kind: "resource", resource: "domain" });
    const claimed = await owner.domain.create({
        scope: accountId,
        name,
    });
    fixture.dns.publish(claimed);

    // hide the account's domains from a stranger's listing, reads, claims, verifications and deletions
    const id = claimed.id;
    const scope = accountId;
    expect({
        listed: await stranger.domain.findMany({ scope: scope }),
        read: await refusal(stranger.domain.get({ scope: scope, id })),
        claimed: await refusal(stranger.domain.create({ scope, name })),
        verified: await refusal(stranger.domain.verify({ scope, id })),
        deleted: await refusal(stranger.domain.delete({ scope, id })),
    }).toEqual({
        listed: [],
        read: ["NOT_FOUND", "OBJECT_NOT_FOUND", `domain '${id}' not found`],
        claimed: ["NOT_FOUND", "OBJECT_NOT_FOUND", "domain not found"],
        verified: ["NOT_FOUND", "OBJECT_NOT_FOUND", `domain '${id}' not found`],
        deleted: ["NOT_FOUND", "OBJECT_NOT_FOUND", `domain '${id}' not found`],
    });

    // leave the claim unverified and ask the resolver nothing
    expect(await owner.domain.get({ scope: scope, id })).toEqual(claimed);
    expect(fixture.dns.lookups).toEqual([]);
});

test("require a plan for domains", async () => {
    // serve the domains under the account's entitlements
    await using fixture = await TestDomain.open();
    const owner = fixture.owner.client(accountPackage);
    const claim = () =>
        owner.domain.create({
            scope: fixture.accountId,
            name: fixture.name,
        });

    // refuse the claim, then accept it on a plan with custom domains
    expect(await refusal(claim())).toEqual([
        "TOO_MANY_REQUESTS",
        "CUSTOM_DOMAIN_EXHAUSTED",
        `a custom domain of '${fixture.accountId}' exceeds its plan: no plan of the account grants domain`,
    ]);
    fixture.accounts.entitlement.allow(fixture.accountId, { kind: "resource", resource: "domain" });
    const claimed = await claim();
    expect(claimed).toEqual(claimedDomain(fixture, claimed.id));
});
