import { FOLLOWER_REVISION } from "@destack/sync/test";
import { testSimulation, type TestCaller } from "@destack/object/test";
import objectPackage from "@destack/object/package";
import {
    principal,
    CHAIN_PUBLICATION,
    accessRelationship,
    accessRole,
    accessRolePermission,
    Relationship,
} from "@destack/access";
import { TABLE } from "@destack/db";
import { nth, Identifier, present, schema } from "@destack/schema";
import { RequestId, Scope } from "@destack/sync";
import { expect, test, refusal, type Refusal } from "@destack/test";
import { Directory } from "../src/client/index.ts";
import {
    account,
    assignment,
    directoryShape,
    endpoint,
    Endpoint,
    machine,
    machineShape,
    Placement,
    placement,
    space,
    type Tenancy,
} from "../src/object/index.ts";
import { ACCESS_TOKEN_TYPE } from "../src/oauth/index.ts";
import accountPackage from "../src/package.ts";
import {
    TestAccount,
    ISSUER,
    UNIVERSE,
    ids,
    type TestPerson,
    OWNER_EMAIL,
} from "../src/test/index.ts";
import { claimNames, firstPage, place } from "./fixture.ts";
import { Claim, Claimant, type ClaimLookup, type ClaimOwner, Shape } from "@destack/object";

/** The machines a region's spaces spread over. */
/** The origin of the region's relay, which publishes the tunnels it accepts. */
const RELAY_ORIGIN = "https://relay-eu.machine.test";

/** How long a tunnel stands before its token lapses: one minute. */
const TUNNEL_MILLISECONDS = 60_000;

/** The machines the scenario places spaces on. */
const MACHINES = [1, 2, 3, 4].map((index) =>
    schema
        .identifier("machine")
        .parse(`machine-01996ab0-0000-7000-8000-${String(index).padStart(12, "0")}`),
);

/** The spaces placed in the scenario. */
const SPACES = Array.from({ length: 200 }, (_, index) =>
    schema
        .identifier("space")
        .parse(`space-01996ab0-0000-7000-8000-${String(index).padStart(12, "0")}`),
);

/** Serve an account with a laptop serving a space called notes, a peer and an outside machine. */
async function openPlacement() {
    // enroll two machines of the owner's account and a machine of another account
    const fixture = await TestAccount.open();
    const owner = await fixture.signIn(OWNER_EMAIL);
    const { id: accountId, handle } = await fixture.createAccount(owner);
    const other = await fixture.createAccount(owner);
    const identity = await fixture.enroll(accountId, owner);
    const [local, peer, outsider] = [
        fixture.as(identity),
        fixture.as(await fixture.enroll(accountId, owner)),
        fixture.as(await fixture.enroll(other.id, owner)),
    ];

    // create the notes space on the laptop
    const created = await owner.client(accountPackage).space.create({
        accountId,
        requestId: RequestId.create(fixture.environment),
        name: "notes",
        machine: identity.machineId,
    });

    return {
        fixture,
        owner,
        accountId,
        handle,
        otherId: other.id,
        identity,
        local,
        peer,
        outsider,
        laptop: created.id,
    };
}

/** Place a space again at an epoch as a machine, reporting the outcome. */
function serve(
    fixture: TestAccount,
    caller: TestCaller,
    accountId: Identifier<"account">,
    id: Identifier<"space">,
    epoch: number,
): Promise<Refusal> {
    return refusal(
        caller.client(accountPackage).placement.place({
            accountId,
            id,
            epoch,
            requestId: RequestId.create(fixture.environment),
        }),
    );
}

/** Move a space at an epoch to a machine as a machine, reporting the outcome. */
function move(
    fixture: TestAccount,
    caller: TestCaller,
    target: { readonly accountId: Identifier<"account">; readonly id: Identifier<"space"> },
    epoch: number,
    to: string,
): Promise<Refusal> {
    return refusal(
        caller.client(accountPackage).placement.move({
            ...target,
            epoch,
            target: schema.identifier("machine").parse(to),
            transferId: Identifier.create("transfer", fixture.environment),
            requestId: RequestId.create(fixture.environment),
        }),
    );
}

/** Decide a space's placement again as the store, as it does once the account's plan changes. */
async function decide(fixture: TestAccount, spaceId: Identifier<"space">): Promise<void> {
    const placed = present(
        await fixture.database
            .snapshot()
            .read(placement.table)
            .findFirst({ where: { space: { id: spaceId } } }),
        `the placement of space ${spaceId}`,
    );
    await fixture.store.mutate(fixture.store.as(placement), {
        id: RequestId.create(fixture.environment),
        calls: [placement.call("decide", placement.target(placed))],
    });
}

/** Read the machine rows a machine replicates of the directory, with their statuses. */
async function machines(copier: TestCaller): Promise<unknown[][]> {
    const controller = new AbortController();
    const pages = await copier.connect(accountPackage).store.stream(
        {
            ...Shape.subscription(Scope.universe.id, [{ shape: directoryShape, keys: [{}] }], {
                target: copier.subject.id,
            }),
            revision: FOLLOWER_REVISION,
        },
        { signal: controller.signal },
    );
    const page = await firstPage(pages);
    controller.abort();

    return page.changes
        .filter((change) => change.table === machine.table[TABLE].sqlName)
        .map((change) => [change.row["id"], change.row["status"]]);
}

/** Publish a machine's tunnel at a relay as a caller, lapsing at a time, reporting the outcome. */
function relay(
    fixture: TestAccount,
    caller: TestCaller,
    target: { readonly scope: string; readonly machine: string },
    lapsesAt: number,
): Promise<Refusal> {
    return refusal(
        caller.client(accountPackage).machine.relay({
            accountId: target.scope,
            id: schema.identifier("machine").parse(target.machine),
            url: RELAY_ORIGIN,
            lapsesAt,
            requestId: RequestId.create(fixture.environment),
        }),
    );
}

/** Read the URL a personal machine answers at through its relay, by its identifier. */
function relayed(machineId: string): string {
    return UNIVERSE.machine(schema.identifier("machine").parse(machineId));
}

/** Read where a space runs as a caller. */
async function locate(caller: TestCaller, accountId: string, spaceId: string) {
    const {
        scope,
        machine: located,
        epoch,
    } = await caller.client(accountPackage).placement.get({
        accountId: schema.identifier("account").parse(accountId),
        id: schema.identifier("space").parse(spaceId),
    });

    return { space: spaceId, scope, machine: located.id, epoch };
}

/** Read the URL a machine answers at as a caller, none once its tunnel lapsed. */
async function url(fixture: TestAccount, caller: TestCaller, scope: string, id: string) {
    // find the machine's endpoint, none once withdrawn, and read it as the caller
    const parentId = schema.identifier("machine").parse(id);
    const stored = await fixture.database
        .snapshot()
        .read(endpoint.table)
        .findFirst({ where: { parent: { id: parentId } } });
    if (stored === undefined) {
        return undefined;
    }
    const found = await caller
        .client(accountPackage)
        .endpoint.get(endpoint.target({ scope, id: stored.id }));

    return Endpoint.isAnswering(found, fixture.clock.now()) ? found.url : null;
}

/** Find the owners of names as a caller. */
function claims(caller: TestCaller): ClaimLookup {
    return {
        resolve: async ({ index, keys }) => {
            // ask for each name's owner, keeping the claimed ones
            const owners = new Map<string, ClaimOwner>();
            for (const key of keys) {
                const owner = await caller.client(accountPackage).claim.owner({ index, key });
                if (owner !== null) {
                    owners.set(key, owner);
                }
            }

            return owners;
        },
    };
}

/** Read the spaces a machine replicates as giving it work. */
async function assignments(caller: TestCaller): Promise<unknown[]> {
    const controller = new AbortController();
    const pages = await caller.connect(accountPackage).store.stream(
        {
            ...Shape.subscription(
                Scope.universe.id,
                [
                    {
                        shape: machineShape,
                        keys: [{ machine: schema.identifier("machine").parse(caller.subject.id) }],
                    },
                ],
                { target: caller.subject.id },
            ),
            revision: FOLLOWER_REVISION,
        },
        { signal: controller.signal },
    );
    const page = await firstPage(pages);
    controller.abort();

    return page.changes
        .filter((change) => change.table === assignment.table[TABLE].sqlName)
        .map((change) => change.row["placementId"]);
}

/** Refuse moving a space to a machine that serves neither its account nor its region. */
function unknownMachine(caller: TestCaller): Refusal {
    return [
        "BAD_REQUEST",
        "MACHINE_INVALID",
        `machine '${caller.subject.id}' is invalid: it is not a standing machine of the space's account or one hosting it`,
    ];
}

/** Enroll a machine of an account as a person, and act as it. */
async function enroll(
    fixture: TestAccount,
    accountId: Identifier<"account">,
    person: TestPerson,
): Promise<TestCaller> {
    return fixture.as(await fixture.enroll(accountId, person));
}

test("place a created space again only as the machine serving it, and let the account's other machines read where it runs", async () => {
    // place the laptop's space again as each machine, and a space nobody created
    const opened = await openPlacement();
    await using fixture = opened.fixture;
    const { accountId, laptop, local, peer, outsider } = opened;
    const foreign = Identifier.create("space", fixture.environment);
    const placedOn = { space: laptop, scope: accountId, machine: local.subject.id, epoch: 1 };

    // place it again as its machine alone, refusing the peer, an unknown space and another account's machine
    expect([
        await serve(fixture, local, accountId, laptop, 1),
        await serve(fixture, peer, accountId, laptop, 1),
        await serve(fixture, peer, accountId, foreign, 1),
        await serve(fixture, outsider, accountId, laptop, 1),
        await locate(peer, accountId, laptop),
    ]).toEqual([
        "done",
        [
            "FORBIDDEN",
            "PERMISSION_DENIED",
            "permission 'placement.place' is forbidden: machine 'universe/machine-01a0f4c2-c400-773f-8013-e748830ef4b5' cannot place placement 'account-01a0f4c2-c400-76f1-af64-340000004b57/placement-01a0f4c2-c400-774f-8e64-4f000001f598'",
        ],
        ["NOT_FOUND", "NOT_FOUND", `placement '${foreign}' not found`],
        [
            "FORBIDDEN",
            "PERMISSION_DENIED",
            "permission 'placement.place' is forbidden: machine 'universe/machine-01a0f4c2-c400-7747-a61e-49e3152fa552' cannot place placement 'account-01a0f4c2-c400-76f1-af64-340000004b57/placement-01a0f4c2-c400-774f-8e64-4f000001f598'",
        ],
        placedOn,
    ]);
});

test("read who pays for a placed space only as the machine serving it", async () => {
    // read the laptop space's payer as each machine
    const opened = await openPlacement();
    await using fixture = opened.fixture;
    const { accountId, laptop, local, peer, outsider } = opened;
    const payer = (caller: TestCaller) =>
        caller.client(accountPackage).placement.payer({
            accountId: schema.identifier("account").parse(accountId),
            id: schema.identifier("space").parse(laptop),
        });

    // answer the personal account itself to its serving machine, refusing the account's other machine and another account's
    expect([
        await payer(local),
        await refusal(payer(peer)),
        await refusal(payer(outsider)),
    ]).toEqual([
        accountId,
        [
            "FORBIDDEN",
            "PERMISSION_DENIED",
            "permission 'placement.serve' is forbidden: machine 'universe/machine-01a0f4c2-c400-773f-8013-e748830ef4b5' cannot serve placement 'account-01a0f4c2-c400-76f1-af64-340000004b57/placement-01a0f4c2-c400-774f-8e64-4f000001f598'",
        ],
        [
            "FORBIDDEN",
            "PERMISSION_DENIED",
            "permission 'placement.serve' is forbidden: machine 'universe/machine-01a0f4c2-c400-7747-a61e-49e3152fa552' cannot serve placement 'account-01a0f4c2-c400-76f1-af64-340000004b57/placement-01a0f4c2-c400-774f-8e64-4f000001f598'",
        ],
    ]);
});

test("reserve and confirm a space's names only as the space itself", async () => {
    // reserve the laptop space's name as the peer, as the laptop serving it and as the space
    const opened = await openPlacement();
    await using fixture = opened.fixture;
    const { accountId, laptop, local, peer, outsider } = opened;
    const row = { id: laptop, scope: accountId, name: "notes" };
    const object = { objectId: laptop, owner: accountId };
    const claimant = await Claimant.of(place, object, row, fixture.database.snapshot());
    await fixture.startIdentity(laptop, local);
    const reserve = (caller: TestCaller) =>
        refusal(claimNames(caller, fixture.database, claimant, fixture.environment));

    // refuse both machines, confirm it as the space, and find it as any machine
    expect([
        await reserve(peer),
        await reserve(local),
        await reserve(fixture.as(laptop)),
        await Claim.lookup(place, claims(outsider), "name", ["notes"], accountId),
    ]).toEqual([
        [
            "FORBIDDEN",
            "PERMISSION_DENIED",
            "permission 'claim.claim' is forbidden: machine 'universe/machine-01a0f4c2-c400-773f-8013-e748830ef4b5' cannot claim claim 'universe/claim-01a0f4c2-c400-776e-9797-9a45470e54af'",
        ],
        [
            "FORBIDDEN",
            "PERMISSION_DENIED",
            "permission 'claim.claim' is forbidden: machine 'universe/machine-01a0f4c2-c400-7734-abf3-3afaa5176dc3' cannot claim claim 'universe/claim-01a0f4c2-c400-7773-83ec-a07e1fe614f8'",
        ],
        "done",
        { scope: accountId, id: laptop, state: "active" },
    ]);
});

test("store the account's row in the chain replica of a space storing accounts", async () => {
    // start the laptop space's identity as its machine, and follow its account's chain as the space
    const opened = await openPlacement();
    await using fixture = opened.fixture;
    const { accountId, laptop, local } = opened;
    await fixture.startIdentity(laptop, local);
    const following = new AbortController();
    const chain = await fixture
        .as(laptop)
        .connect(accountPackage)
        .store.stream(
            {
                name: CHAIN_PUBLICATION,
                scope: accountId,
                target: laptop,
                publication: CHAIN_PUBLICATION,
                parameters: {
                    scopes: [],
                    local: [],
                    replicated: [
                        {
                            scope: accountId,
                            types: [
                                {
                                    packageId: account.policy.definition.packageId,
                                    type: account.policy.definition.name,
                                },
                            ],
                        },
                    ],
                    via: [],
                    between: [],
                },
                revision: FOLLOWER_REVISION,
            },
            { signal: following.signal },
        );
    const first = await firstPage(chain);
    following.abort();

    // store the account's row unconcealed
    expect(
        first.changes
            .filter((change) => change.table === account.table[TABLE].sqlName)
            .map((change) => [change.row["id"], change.concealed]),
    ).toEqual([[accountId, undefined]]);
});

test("follow a machine's chain as a space of its account, and refuse a space of another account", async () => {
    // place a space of another account on that account's machine, beside the laptop's space
    const opened = await openPlacement();
    await using fixture = opened.fixture;
    const { accountId, otherId, owner, identity, outsider, laptop } = opened;
    const rival = await owner.client(accountPackage).space.create({
        accountId: otherId,
        requestId: RequestId.create(fixture.environment),
        name: "rival",
        machine: outsider.subject.id,
    });
    await fixture.startIdentity(laptop, opened.local);
    await fixture.startIdentity(rival.id, outsider);

    // follow the laptop machine's chain as each space
    const follow = async (spaceId: string) => {
        const following = new AbortController();
        const chain = fixture
            .as(spaceId)
            .connect(accountPackage)
            .store.stream(
                {
                    name: CHAIN_PUBLICATION,
                    scope: accountId,
                    target: identity.machineId,
                    publication: CHAIN_PUBLICATION,
                    parameters: {
                        scopes: [],
                        local: [],
                        replicated: [
                            {
                                scope: accountId,
                                types: [
                                    {
                                        packageId: machine.policy.definition.packageId,
                                        type: machine.policy.definition.name,
                                    },
                                ],
                            },
                        ],
                        via: [],
                        between: [],
                    },
                    revision: FOLLOWER_REVISION,
                },
                { signal: following.signal },
            );
        try {
            const first = await firstPage(await chain);

            return [...new Set(first.changes.map((change) => change.table))].toSorted();
        } finally {
            following.abort();
        }
    };

    // replicate the machine's scope row to the laptop's space, refusing the rival account's
    expect([await follow(laptop), await refusal(follow(rival.id))]).toEqual([
        [Scope.table[TABLE].sqlName],
        [
            "FORBIDDEN",
            "FOLLOWER_OUTSIDE_TARGET_DENIED",
            `replica of '${identity.machineId}' is forbidden: only it and its contents can follow its replicas`,
        ],
    ]);
});

test("follow a machine's chain via the universe as a machine of its account, and refuse a machine of another account", async () => {
    // follow the laptop machine's chain via the universe as its account's peer and as another account's machine
    const opened = await openPlacement();
    await using fixture = opened.fixture;
    const { accountId, identity, peer, outsider } = opened;
    const follow = async (caller: typeof peer) => {
        const following = new AbortController();
        const chain = caller.connect(accountPackage).store.stream(
            {
                name: CHAIN_PUBLICATION,
                scope: Scope.universe.id,
                target: identity.machineId,
                publication: CHAIN_PUBLICATION,
                parameters: {
                    scopes: [],
                    local: [],
                    replicated: [
                        {
                            scope: Scope.universe.id,
                            types: [
                                {
                                    packageId: machine.policy.definition.packageId,
                                    type: machine.policy.definition.name,
                                },
                            ],
                        },
                    ],
                    via: [identity.machineId],
                    between: [accountId],
                },
                revision: FOLLOWER_REVISION,
            },
            { signal: following.signal },
        );
        try {
            const first = await firstPage(await chain);

            return [...new Set(first.changes.map((change) => change.table))].toSorted();
        } finally {
            following.abort();
        }
    };

    // replicate the machine's chain to its account's peer, refusing the other account's machine
    expect([await follow(peer), await refusal(follow(outsider))]).toEqual([
        [
            accessRelationship[TABLE].sqlName,
            accessRole[TABLE].sqlName,
            accessRolePermission[TABLE].sqlName,
            machine.table[TABLE].sqlName,
            Scope.table[TABLE].sqlName,
        ],
        [
            "FORBIDDEN",
            "PERMISSION_DENIED",
            "permission 'machine.replicate' is forbidden: machine 'universe/machine-01a0f4c2-c400-7747-a61e-49e3152fa552' cannot replicate machine 'account-01a0f4c2-c400-76f1-af64-340000004b57/machine-01a0f4c2-c400-7734-abf3-3afaa5176dc3'",
        ],
    ]);
});

test("refuse a machine exchanging a token for itself, which it asks for with its assertion", async () => {
    // take the laptop machine's token for the account package
    const opened = await openPlacement();
    await using fixture = opened.fixture;
    const { identity, laptop } = opened;
    const accessToken = await identity
        .at(ISSUER, (request) => fixture.fetch(request))
        .token(accountPackage.id, {});

    // refuse exchanging it for a token in its space
    expect(
        await refusal(
            fixture.issuer.exchange(
                { token: accessToken, type: ACCESS_TOKEN_TYPE },
                accountPackage.id,
                { partition: laptop },
            ),
        ),
    ).toEqual([
        "BAD_REQUEST",
        "GRANT_INVALID",
        "the token endpoint refused the request: invalid_grant: token request is forbidden: a machine must request its tokens with its assertion",
    ]);
});

test("move a space only to a standing machine of its account, which serves it from the next epoch on", async () => {
    // store a cloud machine of the account, one of another account, and a disabled and a deleted machine of the account
    const opened = await openPlacement();
    await using fixture = opened.fixture;
    const { owner, accountId, otherId, laptop, local, outsider } = opened;
    const cloud = fixture.as(await fixture.declareManagedMachine(accountId, "eu"));
    const rival = fixture.as(await fixture.declareManagedMachine(otherId, "eu"));
    const [disabled, deleted] = [
        await enroll(fixture, accountId, owner),
        await enroll(fixture, accountId, owner),
    ];
    const status = (caller: TestCaller) => ({
        accountId: accountId,
        id: caller.subject.id,
        requestId: RequestId.create(fixture.environment),
    });
    await owner.client(accountPackage).machine.disable(status(disabled));
    await owner.client(accountPackage).machine.delete(status(deleted));

    // refuse moving it to the other account's machines, the disabled and the deleted one, then move it to the cloud machine
    const target = { accountId, id: laptop };
    const refused = [
        await move(fixture, local, target, 1, outsider.subject.id),
        await move(fixture, local, target, 1, rival.subject.id),
        await move(fixture, local, target, 1, disabled.subject.id),
        await move(fixture, local, target, 1, deleted.subject.id),
    ];
    await move(fixture, local, target, 1, cloud.subject.id);

    // serve it at the next epoch as the cloud machine alone
    expect([
        refused,
        await serve(fixture, cloud, accountId, laptop, 2),
        await serve(fixture, local, accountId, laptop, 3),
        await locate(local, accountId, laptop),
    ]).toEqual([
        [
            unknownMachine(outsider),
            unknownMachine(rival),
            unknownMachine(disabled),
            unknownMachine(deleted),
        ],
        "done",
        [
            "FORBIDDEN",
            "PERMISSION_DENIED",
            "permission 'placement.place' is forbidden: machine 'universe/machine-01a0f4c2-c400-7734-abf3-3afaa5176dc3' cannot place placement 'account-01a0f4c2-c400-76f1-af64-340000004b57/placement-01a0f4c2-c400-774f-8e64-4f000001f598'",
        ],
        { space: laptop, scope: accountId, machine: cloud.subject.id, epoch: 2 },
    ]);
});

test("publish a machine's tunnel as the machine alone", async () => {
    // claim the laptop space's name
    const opened = await openPlacement();
    await using fixture = opened.fixture;
    const { accountId, handle, laptop, local, peer, outsider } = opened;
    const row = { id: laptop, scope: accountId, name: "notes" };
    const object = { objectId: laptop, owner: accountId };
    const claimant = await Claimant.of(place, object, row, fixture.database.snapshot());
    await fixture.startIdentity(laptop, local);
    await claimNames(fixture.as(laptop), fixture.database, claimant, fixture.environment);
    const other = principal.installation.reference(
        await fixture.platformHome(),
        Identifier.create("installation", fixture.environment),
    );

    // publish the tunnel as each caller
    const target = { scope: accountId, machine: local.subject.id };
    const lapsesAt = fixture.clock.now() + TUNNEL_MILLISECONDS;
    const published = [
        await relay(fixture, fixture.as(other), target, lapsesAt),
        await relay(fixture, fixture.as(fixture.managed(ids.machine)), target, lapsesAt),
        await relay(fixture, local, target, lapsesAt),
    ];

    // read it as the peer and another account's machine, and resolve the laptop's space through the directory
    const address = relayed(local.subject.id);
    const resolver = new Directory(fixture.database.snapshot());
    expect([
        published,
        await url(fixture, peer, accountId, local.subject.id),
        await url(fixture, outsider, accountId, local.subject.id),
        await resolver.resolve(place, `@${handle}/notes`, fixture.clock.now()),
        await refusal(resolver.resolve(place, `@${handle}/missing`, fixture.clock.now())),
    ]).toEqual([
        [
            ["NOT_FOUND", "NOT_FOUND", `machine '${local.subject.id}' not found`],
            [
                "FORBIDDEN",
                "PERMISSION_DENIED",
                "permission 'machine.relay' is forbidden: machine 'universe/machine-01996ab0-0000-7000-8000-000000000004' cannot relay machine 'account-01a0f4c2-c400-76f1-af64-340000004b57/machine-01a0f4c2-c400-7734-abf3-3afaa5176dc3'",
            ],
            "done",
        ],
        address,
        address,
        {
            id: laptop,
            placement: { space: laptop, scope: accountId, machine: local.subject.id, epoch: 1 },
            status: "starting",
            url: address,
        },
        ["NOT_FOUND", "ADDRESS_NOT_FOUND", `address '@${handle}/missing' not found`],
    ]);
});

test("withdraw a deleted machine's published tunnel", async () => {
    // publish a tunnel, then delete the machine
    const opened = await openPlacement();
    await using fixture = opened.fixture;
    const { owner, accountId, peer } = opened;
    const deleted = await enroll(fixture, accountId, owner);
    await relay(
        fixture,
        deleted,
        { scope: accountId, machine: deleted.subject.id },
        fixture.clock.now() + TUNNEL_MILLISECONDS,
    );
    await owner.client(accountPackage).machine.delete({
        accountId: accountId,
        id: deleted.subject.id,
        requestId: RequestId.create(fixture.environment),
    });

    // find no endpoint of it
    expect(await url(fixture, peer, accountId, deleted.subject.id)).toEqual(undefined);
});

test("move and withdraw a space only as the machine serving it, at the epoch it serves it", async () => {
    // move the laptop's space toward the peer
    const opened = await openPlacement();
    await using fixture = opened.fixture;
    const { accountId, laptop, local, peer } = opened;
    const target = { accountId, id: laptop };
    const withdraw = (caller: TestCaller, epoch: number) =>
        refusal(
            caller.client(accountPackage).placement.withdraw({
                ...target,
                epoch,
                requestId: RequestId.create(fixture.environment),
            }),
        );

    // refuse the peer and a stale epoch, move it as the laptop, and withdraw it as the laptop alone
    const moves = [
        await move(fixture, peer, target, 1, peer.subject.id),
        await move(fixture, local, target, 2, peer.subject.id),
        await move(fixture, local, target, 1, peer.subject.id),
    ];
    const moving = await peer.client(accountPackage).placement.get(target);
    expect([
        moves,
        [moving.machine.id, moving.target?.id],
        await withdraw(peer, 1),
        await withdraw(local, 1),
        await refusal(locate(local, accountId, laptop)),
    ]).toEqual([
        [
            [
                "FORBIDDEN",
                "PERMISSION_DENIED",
                "permission 'placement.move' is forbidden: machine 'universe/machine-01a0f4c2-c400-773f-8013-e748830ef4b5' cannot move placement 'account-01a0f4c2-c400-76f1-af64-340000004b57/placement-01a0f4c2-c400-774f-8e64-4f000001f598'",
            ],
            [
                "CONFLICT",
                "EPOCH_CONFLICT",
                "cannot place this space at epoch 2: it is no longer placed at that epoch",
            ],
            "done",
        ],
        [local.subject.id, peer.subject.id],
        [
            "FORBIDDEN",
            "PERMISSION_DENIED",
            "permission 'placement.move' is forbidden: machine 'universe/machine-01a0f4c2-c400-773f-8013-e748830ef4b5' cannot move placement 'account-01a0f4c2-c400-76f1-af64-340000004b57/placement-01a0f4c2-c400-774f-8e64-4f000001f598'",
        ],
        "done",
        ["NOT_FOUND", "NOT_FOUND", `placement '${laptop}' not found`],
    ]);
});

test("replicate the spaces giving a machine work to that machine alone, until the work or the placement ends", async () => {
    // store a machine serving a space, a machine running its work and another machine
    await using fixture = await TestAccount.open();
    const owner = await fixture.signIn(OWNER_EMAIL);
    const { id: accountId } = await fixture.createAccount(owner);
    const [serving, runner, other] = [
        await enroll(fixture, accountId, owner),
        await enroll(fixture, accountId, owner),
        await enroll(fixture, accountId, owner),
    ];
    const created = await owner.client(accountPackage).space.create({
        accountId,
        requestId: RequestId.create(fixture.environment),
        name: "work",
        machine: schema.identifier("machine").parse(serving.subject.id),
    });
    const placed = await locate(serving, accountId, created.id);
    const row = present(
        await fixture.database
            .snapshot()
            .read(placement.table)
            .findFirst({ where: { space: { id: created.id } } }),
        "the space's placement",
    );

    // give the runner work in the space, then withdraw it
    const machineId = schema.identifier("machine").parse(runner.subject.id);
    const work = { accountId, id: created.id, epoch: placed.epoch, machine: machineId };
    await serving
        .client(accountPackage)
        .placement.assign({ ...work, requestId: RequestId.create(fixture.environment) });
    const assigned = [await assignments(runner), await assignments(other)];
    await serving
        .client(accountPackage)
        .placement.unassign({ ...work, requestId: RequestId.create(fixture.environment) });
    const unassigned = await assignments(runner);

    // give the work again, then withdraw the space's placement
    await serving
        .client(accountPackage)
        .placement.assign({ ...work, requestId: RequestId.create(fixture.environment) });
    await serving.client(accountPackage).placement.withdraw({
        accountId,
        id: created.id,
        epoch: placed.epoch,
        requestId: RequestId.create(fixture.environment),
    });
    const remaining = await fixture.database
        .select({ id: assignment.table.id })
        .from(assignment.table);

    // replicate the assignment to the runner alone while the work and the placement last
    expect([...assigned, unassigned, await assignments(runner), remaining]).toEqual([
        [row.id],
        [],
        [],
        [],
        [],
    ]);
});

test("remove a space's delegated grants when the space is finalized", async () => {
    // store a space and the owner's space beside it
    await using fixture = await TestAccount.open();
    const owner = await fixture.signIn(OWNER_EMAIL);
    const { accountId, spaceId } = await fixture.createSpace(owner);
    const created = await owner.client(accountPackage).space.create({
        accountId,
        requestId: RequestId.create(fixture.environment),
        name: "work",
    });

    // grant an installation of each space and another person
    const delegates = [
        principal.installation.reference(
            created.id,
            Identifier.create("installation", fixture.environment),
        ),
        principal.installation.reference(
            spaceId,
            Identifier.create("installation", fixture.environment),
        ),
        principal.user.reference(Scope.universe.id, Identifier.create("user", fixture.environment)),
    ];
    for (const delegate of delegates) {
        // grant each a millisecond after the last, so the grants list in the order granted
        await fixture.simulation.jump(fixture.clock.now() + 1);
        await owner.client(objectPackage).grant.create({
            scope: owner.id,
            requestId: RequestId.create(fixture.environment),
            delegate,
            permissions: [],
        });
    }

    // delete the space as its owner stepped up, then finalize its removal as the account store
    const elevated = await fixture.elevate(owner);
    await elevated.client(accountPackage).space.delete({
        accountId,
        id: created.id,
        requestId: RequestId.create(fixture.environment),
    });
    const deleting = present(
        await fixture.database
            .snapshot()
            .read(space.table)
            .findFirst({ where: { id: created.id } }),
        "the deleting space",
    );
    await fixture.store.mutate(fixture.store.as(space), {
        id: RequestId.create(fixture.environment),
        calls: [space.call("finalize", space.target(deleting))],
    });

    // leave the grants to the other space's installation and the person
    const grants = (await owner.client(objectPackage).grant.list({ scope: owner.id })).items;
    expect(grants.map((grant) => grant.delegate)).toEqual(delegates.slice(1));
});

test("replicate a drained machine's status to every machine through the directory", async () => {
    // store two machines a millisecond apart, so their identifiers order as they enroll, and drain the first
    await using fixture = await TestAccount.open();
    const owner = await fixture.signIn(OWNER_EMAIL);
    const { id: accountId } = await fixture.createAccount(owner);
    const drained = await enroll(fixture, accountId, owner);
    await fixture.simulation.jump(fixture.clock.now() + 1);
    const other = await enroll(fixture, accountId, owner);
    await owner.client(accountPackage).machine.drain({
        accountId: accountId,
        id: drained.subject.id,
        requestId: RequestId.create(fixture.environment),
    });

    // replicate both machines' statuses to each machine
    const statuses = [
        [drained.subject.id, "draining"],
        [other.subject.id, "enabled"],
    ];
    const both = async (copier: TestCaller) =>
        (await machines(copier)).filter(
            ([id]) => id === drained.subject.id || id === other.subject.id,
        );
    expect([await both(drained), await both(other)]).toEqual([statuses, statuses]);
});

test("drop a lapsed tunnel", async () => {
    // store a personal machine of a person's account
    await using fixture = await TestAccount.open();
    const owner = await fixture.signIn(OWNER_EMAIL);
    const accountId = owner.account;
    const enrolled = await enroll(fixture, accountId, owner);
    const target = { scope: accountId, machine: enrolled.subject.id };
    const published = () => url(fixture, enrolled, accountId, enrolled.subject.id);

    // publish a tunnel lapsing later, then one that lapsed
    const later = fixture.clock.now() + TUNNEL_MILLISECONDS;
    const first = [await relay(fixture, enrolled, target, later), await published()];
    const lapsed = [
        await relay(fixture, enrolled, target, fixture.clock.now() - 1),
        await published(),
    ];
    expect({ first, lapsed }).toEqual({
        first: ["done", relayed(enrolled.subject.id)],
        lapsed: ["done", null],
    });
});

test("pick each space's machine regardless of the machines' order, and move only the spaces of a machine that leaves", async () => {
    // pick every space's machine among the machines, and again among them reversed and without one
    await using simulation = testSimulation();
    const { crypto } = simulation.environment("placement");
    const picked = await Promise.all(
        SPACES.map(async (spaceId) =>
            present(await Placement.pick(spaceId, MACHINES, crypto), spaceId),
        ),
    );
    const reversed = await Promise.all(
        SPACES.map((spaceId) => Placement.pick(spaceId, MACHINES.toReversed(), crypto)),
    );
    const leaving = nth(MACHINES, 1);
    const remaining = MACHINES.filter((machineId) => machineId !== leaving);
    const after = await Promise.all(
        SPACES.map((spaceId) => Placement.pick(spaceId, remaining, crypto)),
    );

    // make every choice again under another order, move exactly the spaces the leaving machine had, and use every machine
    expect({
        reversed,
        moved: SPACES.filter((_, index) => picked[index] !== after[index]),
        used: [...new Set(picked)].toSorted((left, right) => left.localeCompare(right)),
        none: await Placement.pick(nth(SPACES, 0), [], crypto),
    }).toEqual({
        reversed: picked,
        moved: SPACES.filter((_, index) => picked[index] === leaving),
        used: MACHINES,
        none: undefined,
    });
});

test("schedule a space where its tenancy keeps it: unset, unentitled, placed, moving, without a machine, or ambiguous", async () => {
    // place the laptop's space on the laptop, a personal machine of the account, with no tenancy set
    const opened = await openPlacement();
    await using fixture = opened.fixture;
    const { accountId, laptop, local, owner } = opened;
    const decided = async () => {
        const row = await fixture.database
            .snapshot()
            .read(placement.table)
            .findFirst({ where: { space: { id: laptop } } });

        return present(row, "the laptop's placement").schedule;
    };
    const unset = await decided();

    // set the space's tenancy as its owner, reading the decision its update records
    const schedule = async (tenancy: Tenancy | null) => {
        await fixture.served.simulation.idle();
        const row = await fixture.database
            .snapshot()
            .read(space.table)
            .findFirst({ where: { id: laptop } });
        await owner.client(accountPackage).space.update({
            accountId,
            id: laptop,
            requestId: RequestId.create(fixture.environment),
            revision: present(row, "the laptop's space").revision,
            tenancy,
        });

        return await decided();
    };

    // refuse any tenancy no plan of the account unlocks
    const unentitled = await schedule("self");

    // keep it on the laptop once the plan unlocks its tenancy, move it to the region's cloud machine, and keep it once unset
    for (const tenancy of ["shared", "dedicated", "self"] as const) {
        fixture.entitlement.allow(accountId, { kind: "tenancy", tenancy });
    }
    await decide(fixture, laptop);
    const kept = [await decided(), await schedule("shared"), await schedule(null)];

    // find no dedicated machine of the account, then decide again once one and then two are declared
    const none = await schedule("dedicated");
    const first = await fixture.declareManagedMachine(accountId, "eu");
    await fixture.served.simulation.idle();
    const one = await decided();
    const second = await fixture.declareManagedMachine(accountId, "eu");
    await fixture.served.simulation.idle();
    const two = await decided();

    // compare every decision
    const machineId = local.subject.id;
    const unsetCondition = {
        status: "true",
        reason: "Unset",
        message: `placed self on ${machineId}`,
    };
    expect([unset, unentitled, kept, none, one, two]).toEqual([
        { kind: "stay", condition: unsetCondition },
        stay("Unentitled", "no plan of the account grants self tenancy"),
        [
            {
                kind: "stay",
                condition: {
                    status: "true",
                    reason: "Placed",
                    message: `placed self on ${machineId}`,
                },
            },
            { kind: "move", machine: ids.machine },
            { kind: "stay", condition: unsetCondition },
        ],
        stay("NoMachine", "the account has no managed machine"),
        { kind: "move", machine: first.machineId },
        stay(
            "Ambiguous",
            `transfer the space to one of the account's machines: ${[first.machineId, second.machineId].toSorted().join(", ")}`,
        ),
    ]);
});

test("move a space off a draining machine, decide again once it is placed, and keep its placement when nothing changed", async () => {
    // place the laptop's space on the laptop beside the peer, both personal machines of the account
    const opened = await openPlacement();
    await using fixture = opened.fixture;
    const { accountId, laptop, local, peer, owner } = opened;
    const read = async () =>
        present(
            await fixture.database
                .snapshot()
                .read(placement.table)
                .findFirst({ where: { space: { id: laptop } } }),
            "the laptop's placement",
        );
    const placed = (await read()).schedule;

    // drain the laptop, which moves the space to the peer
    await owner.client(accountPackage).machine.drain({
        accountId: accountId,
        id: local.subject.id,
        requestId: RequestId.create(fixture.environment),
    });
    await fixture.served.simulation.idle();
    const draining = (await read()).schedule;

    // place the space on the peer, which decides again in the same call
    await move(fixture, local, { accountId, id: laptop }, 1, peer.subject.id);
    await serve(fixture, peer, accountId, laptop, 2);
    const moved = await read();

    // change the plan, which decides again without a new decision
    fixture.entitlement.allow(accountId, { kind: "tenancy", tenancy: "self" });
    await decide(fixture, laptop);
    const kept = await read();

    // compare each decision, and the revision a decision without change keeps
    expect([placed, draining, moved.schedule, kept.revision]).toEqual([
        stayUnset(local.subject.id),
        { kind: "move", machine: peer.subject.id },
        stayUnset(peer.subject.id),
        moved.revision,
    ]);
});

test("relate a move's target as the space's one receiver, keep it when asked again, replace it on the next move, and release it once the space is placed again", async () => {
    // move the laptop's space toward the peer, then toward a third machine of the account
    const opened = await openPlacement();
    await using fixture = opened.fixture;
    const { accountId, laptop, local, peer, owner } = opened;
    const third = fixture.as(await fixture.enroll(accountId, owner));
    const target = { accountId, id: laptop };
    const related = () =>
        Relationship.read(fixture.database.snapshot(), space.reference(accountId, laptop), {
            relation: "receiver",
        });
    const receivers = async () => (await related()).map((row) => row.subject.id);

    // relate the peer, then the third machine in its place, keep it when asked again, then none once the laptop places it again
    const moved = [await move(fixture, local, target, 1, peer.subject.id)];
    const first = await receivers();
    moved.push(await move(fixture, local, target, 1, third.subject.id));
    const second = await related();
    moved.push(await move(fixture, local, target, 1, third.subject.id));
    const again = await related();
    moved.push(await serve(fixture, local, accountId, laptop, 1));

    // compare the relationships by identifier, as asking again keeps the same one
    expect([moved, first, second.map((row) => row.subject.id), again, await receivers()]).toEqual([
        ["done", "done", "done", "done"],
        [peer.subject.id],
        [third.subject.id],
        second,
        [],
    ]);
});

/** Describe a placement staying put for a reason, as its unmet condition reads. */
function stay(reason: string, message: string) {
    return { kind: "stay", condition: { status: "false", reason, message } };
}

/** Describe a placement staying on a machine its local tenancy leaves it on. */
function stayUnset(machineId: string) {
    return {
        kind: "stay",
        condition: { status: "true", reason: "Unset", message: `placed self on ${machineId}` },
    };
}
