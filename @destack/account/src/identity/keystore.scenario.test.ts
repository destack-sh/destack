import { AccountAuthentication } from "../better-auth/authentication.ts";
import type { Environment } from "@destack/environment";
import { SpaceMount } from "@destack/object";
import { Jwks, Jws, Jwt, LocalKeyring, MemoryKeychain, Recipient } from "@destack/identity";
import { eq } from "@destack/db";
import type { DatabaseConnection } from "@destack/db/database";
import { PackageId } from "@destack/package";
import { canonicalize, Identifier, present, schema } from "@destack/schema";
import { SPACE_KEY, TokenVerifier } from "@destack/access/token";
import { principal, universe } from "@destack/access";
import { Scope } from "@destack/sync";
import accountPackage from "../package.ts";
import { expect, onTestFinished, refusal, single, test } from "@destack/test";
import { identityKey, IdentityKeystore, IdentityRegistry, KEY_SET_MILLISECONDS } from "./index.ts";
import { Identity } from "../object/index.ts";
import { TestAccount, OWNER_EMAIL } from "../test/index.ts";
import { TestDatabase } from "@destack/db/test";

/** Read the key of a token. */
function kid(token: string): string | undefined {
    return Jws.header(token).kid;
}

/** Serve a person's spaces on a machine, with a keystore of the spaces' identities. */
async function openKeystore() {
    // place a person's space on a machine they enroll, which starts and extends the identities of what it serves
    const accounts = await TestAccount.open();
    onTestFinished(() => accounts[Symbol.asyncDispose]());
    const { clock } = accounts;
    const owner = await accounts.signIn(OWNER_EMAIL);
    const { accountId, machine } = await accounts.createSpace(owner);
    const registry = IdentityRegistry.client(machine.client(accountPackage));

    // place each further space on the same machine
    const place = async (): Promise<Identifier<"space">> => {
        const spaceId = Identifier.create("space", accounts.environment);
        await owner.client(accountPackage).space.create({
            accountId,
            id: spaceId,
            name: `space-${spaceId.slice(-12)}`,
            title: `space-${spaceId.slice(-12)}`,
            machine: schema.identifier("machine").parse(machine.subject.id),
        });

        return spaceId;
    };
    const keystore = new IdentityKeystore(
        await LocalKeyring.read(LocalKeyring.generate(accounts.environment), accounts.environment),
        registry,
        accounts.environment,
    );

    return {
        accounts,
        clock,
        simulation: accounts.simulation,
        database: accounts.database,
        registry,
        place,
        keystore,
    };
}

/** Open an account database holding a copy of a space's keys, as a move's other machine does. */
async function openKeys(environment: Environment): Promise<TestDatabase> {
    const storage = await TestDatabase.create(TestAccount.database, {
        environment,
        isMigrated: true,
    });
    onTestFinished(() => storage.close());

    return storage;
}

/** Verify a token by the key set of what a space signs, answering its subject. */
async function verifiedSubject(
    token: string,
    database: DatabaseConnection,
    space: string,
    environment: Pick<Environment, "clock" | "crypto">,
): Promise<string | undefined> {
    const { crypto } = environment;
    const keys = Jwks.local(await Identity.keys(database.snapshot(), space, crypto), crypto);
    const options = { algorithms: ["ES256"], now: environment.clock.now() } as const;

    return (await Jwt.verify(token, keys, options, crypto)).claims.sub;
}

/** Derive 32 bytes under a label from a space's root secret in a keystore, as hexadecimal. */
async function derive(
    keystore: IdentityKeystore,
    database: DatabaseConnection,
    space: Identifier<"space">,
    label: string,
): Promise<string> {
    const root = present(await keystore.deriver(database, space), "the space's root");

    return (await root.derive({ label, context: "" })).toHex();
}

test("finish a start that failed", async () => {
    // refuse a space's start, and lose the answer of another's
    const { database, place, keystore, registry } = await openKeystore();
    const broken = new Error("the registry is broken");
    const failing = (isStored: boolean) =>
        new IdentityKeystore(
            keystore.keyring,
            {
                ...registry,
                start: async (signed) => {
                    if (isStored) {
                        await registry.start(signed);
                    }
                    throw broken;
                },
            },
            keystore.environment,
        );
    const refused = await place();
    const lost = await place();
    const failures = [
        await failing(false)
            .start(database, refused)
            .catch((error: unknown) => error),
        await failing(true)
            .start(database, lost)
            .catch((error: unknown) => error),
    ];
    const stored = await database.select().from(identityKey);

    // start both again, then once more without the registry
    const subjects = [refused, lost];
    const states = [];
    for (const subject of subjects) {
        await keystore.start(database, subject);
        await failing(false).start(database, subject);
        const token = await keystore.sign(database, subject, { sub: "user-1" });
        states.push(await verifiedSubject(token, database, subject, keystore.environment));
    }

    // expect each started with its first keys
    const started = await database.select().from(identityKey);
    const rowsOf = (rows: typeof stored) =>
        subjects.map((subject) =>
            present(
                rows.find((each) => each.scope === subject),
                "the space's keys",
            ),
        );
    const keysOf = (rows: typeof stored) =>
        rowsOf(rows).map(({ rotationKey, root }) => [rotationKey, root]);
    expect({
        failures,
        before: rowsOf(stored).map((row) => row.isStarted),
        after: rowsOf(started).map((row) => row.isStarted),
        states,
        isSameKeys: canonicalize(keysOf(started)) === canonicalize(keysOf(stored)),
    }).toEqual({
        failures: [broken, broken],
        before: [false, false],
        after: [true, true],
        states: ["user-1", "user-1"],
        isSameKeys: true,
    });
});

test("refuse an identity started with other keys", async () => {
    // start a space on one machine, then on another without its keys
    const { accounts, database, place, keystore } = await openKeystore();
    const subject = await place();
    await keystore.start(database, subject);
    const other = await openKeys(accounts.environment);
    const refusals = [
        await refusal(keystore.start(other.database, subject)),
        await refusal(keystore.start(other.database, subject)),
    ];

    // expect each start refused
    const refused = [
        "BAD_REQUEST",
        "IDENTITY_INVALID",
        `identity of '${subject}' is invalid: started with other keys`,
    ];
    expect(refusals).toEqual([refused, refused]);
});

test("rotate signing keys", async () => {
    // start a space's identity on a clock the test moves
    const { clock, simulation, database, place, keystore, registry } = await openKeystore();
    const subject = await place();
    await keystore.start(database, subject);
    const sign = () => keystore.sign(database, subject, { sub: "user-1" });
    const verified = (token: string) =>
        verifiedSubject(token, database, subject, keystore.environment);

    // sign and verify with the first key, then rotate to a next key
    const first = await sign();
    await verified(first);
    await keystore.rotate(database, subject);

    // sign with the first key until the verifiers' key set age passed, then with the next one
    const during = await sign();
    await simulation.jump(clock.now() + KEY_SET_MILLISECONDS);
    const after = await sign();

    // sign with the first published key until the next, and verify every token with the key set read again once it aged
    const { keys } = await Identity.keys(database.snapshot(), subject, keystore.environment.crypto);
    const firstKey = kid(first);
    const nextKey = single(keys.filter((key) => key.kid !== firstKey)).kid;
    const published = present(await registry.find(subject), "the published identity");
    expect([
        [kid(first), kid(during), kid(after)],
        await verified(first),
        await verified(after),
        published.signingKeys.length,
    ]).toEqual([[firstKey, firstKey, nextKey], "user-1", "user-1", 2]);
});

test("rekey after a move", async () => {
    // start a space's identity, storing a replica of its keys as a move's source stores them
    const { accounts, database, place, keystore, registry } = await openKeystore();
    const source = await openKeys(accounts.environment);
    const subject = await place();
    await keystore.start(database, subject);
    const keys = await database.select().from(identityKey);
    await source.database.insert(identityKey).values(keys);
    const moved = new IdentityKeystore(keystore.keyring, registry, keystore.environment);
    const before = await moved.sign(source.database, subject, { sub: "user-1" });

    // rekey on the new machine, and sign and rotate with the source's keys
    await keystore.rekey(database, subject);
    const after = await keystore.sign(database, subject, { sub: "user-1" });
    const verified = (token: string) =>
        verifiedSubject(token, database, subject, keystore.environment);

    // verify the fresh key alone, and refuse the source's rotation
    expect([
        await refusal(verified(before)),
        await verified(after),
        await refusal(moved.rotate(source.database, subject)),
    ]).toEqual([
        ["UNAUTHORIZED", "KEY_UNAUTHENTICATED", "authentication required: unknown token signer"],
        "user-1",
        [
            "UNAUTHORIZED",
            "OPERATION_UNAUTHENTICATED",
            "authentication required: the operation is not signed by a rotation key of the identity",
        ],
    ]);
});

test("sign installation requests", async () => {
    // start a space's identity on its machine
    const { accounts, database, place, keystore } = await openKeystore();
    const space = await place();
    await keystore.start(database, space);

    // send a request as an installation of the space
    const audience = PackageId.parse("package-01996ab0-0000-7000-8000-000000000004");
    const installation = principal.installation.reference(
        space,
        "installation-01996ab0-0000-7000-8000-000000000005",
    );
    let received: Request | undefined;
    const identity = keystore.identityOf(database, installation, {
        environment: accounts.environment,
        issuer: "https://universe.test/oauth",
        send: async (request) => {
            received = request;

            return new Response(null, { status: 204 });
        },
    });
    const send = async (request: Request) =>
        identity.send(await identity.authorize(request, audience, {}));
    const target = schema.identifier("space").parse("space-01996ab0-0000-7000-8000-0000000000aa");
    await send(new Request(SpaceMount.url("https://machine.test/", target)));
    const unscoped = await refusal(send(new Request("https://notes.test/")));

    // verify what arrives by the space's keys, as a receiver in another space does
    const verifier = new TokenVerifier({
        issuers: async (name) =>
            name === space
                ? {
                      authority: { kind: "space", space },
                      keys: await Identity.keys(
                          database.snapshot(),
                          space,
                          keystore.environment.crypto,
                      ),
                  }
                : undefined,
        environment: accounts.environment,
    });
    const verified = await verifier.authenticate(present(received, "the sent request"), {
        audience: audience,
        partition: target,
        now: keystore.environment.clock.now(),
    });
    expect([
        verified.caller.subject,
        verified.credential.kind,
        verified.credential.scope,
        verified.credential.runs,
        unscoped,
    ]).toEqual([
        installation,
        SPACE_KEY,
        target,
        undefined,
        [
            "BAD_REQUEST",
            "SPACE_REQUIRED",
            `space is required: '${installation.id}' can only sign calls to spaces, not 'https://notes.test/'`,
        ],
    ]);
});

test("derive space keys", async () => {
    // store two spaces' keys under the source machine's keyring
    const opened = await openKeystore();
    const world = opened.accounts.environment;
    const source = opened.database;
    const targetStorage = await openKeys(world);
    const target = targetStorage.database;
    const sourceKeystore = new IdentityKeystore(
        await LocalKeyring.open(new MemoryKeychain(), "source", world),
        opened.registry,
        opened.accounts.environment,
    );
    const targetKeystore = new IdentityKeystore(
        await LocalKeyring.open(new MemoryKeychain(), "target", world),
        opened.registry,
        opened.accounts.environment,
    );
    const spaces = [await opened.place(), await opened.place()] as const;
    for (const space of spaces) {
        await sourceKeystore.start(source, space);
    }

    // move the first space's keys: encrypt them to the target and open them under its keyring
    const recipient = await Recipient.generate(world);
    const [row] = await source.select().from(identityKey).where(eq(identityKey.scope, spaces[0]));
    const sealed = await sourceKeystore.rewrap.seal(present(row, "the space's keys"), recipient);
    await target.insert(identityKey).values(await targetKeystore.rewrap.open(sealed, recipient));

    // derive under two labels in both spaces and on the target after the move
    const derived = [
        await derive(sourceKeystore, source, spaces[0], "first"),
        await derive(sourceKeystore, source, spaces[0], "first"),
        await derive(sourceKeystore, source, spaces[0], "second"),
        await derive(sourceKeystore, source, spaces[1], "first"),
        await derive(targetKeystore, target, spaces[0], "first"),
    ];

    // expect one key per space and label across derivations and the move
    const [first, , second, other] = derived;
    expect({
        derived,
        distinct: new Set(derived).size,
        absent: await targetKeystore.deriver(target, spaces[1]),
    }).toEqual({
        derived: [first, first, second, other, first],
        distinct: 3,
        absent: undefined,
    });
});

test("bind universe requests to a space", async () => {
    // take the universe's identity, which its start generates
    await using accounts = await TestAccount.open();
    const { clock, database, keystore } = accounts;

    // call a package in a space as the universe
    const issuer = "https://universe.test/package-01996ab0-0000-7000-8000-0000000000a1/oauth";
    const audience = PackageId.parse("package-01996ab0-0000-7000-8000-000000000012");
    const space = schema.identifier("space").parse("space-01996ab0-0000-7000-8000-000000000011");
    const received: Request[] = [];
    const identity = keystore.identityOf(
        database,
        universe.reference(Scope.universe.id, Scope.universe.id),
        {
            environment: accounts.environment,
            issuer,
            send: async (request) => {
                received.push(request);

                return new Response(null, { status: 204 });
            },
        },
    );
    const universeFetch = async (request: Request) =>
        identity.send(await identity.authorize(request, audience, {}));
    await universeFetch(new Request(`https://machine.test/spaces/${space}/package-x/objects`));

    // verify it as the universe in that space, refuse it in another, and refuse a request to no space
    const verify = (spaceId: Identifier<"space">) =>
        AccountAuthentication.universe(
            database.snapshot(),
            issuer,
            accounts.environment,
        ).authenticate(present(received[0], "the sent request").clone(), {
            audience,
            now: clock.now(),
            partition: spaceId,
        });
    const verified = await verify(space);
    expect({
        verified: [verified.caller.subject, verified.credential.kind, verified.credential.scope],
        elsewhere: await refusal(
            verify(schema.identifier("space").parse("space-01996ab0-0000-7000-8000-000000000013")),
        ),
        spaceless: await refusal(universeFetch(new Request("https://machine.test/package-x"))),
    }).toEqual({
        verified: [universe.reference(Scope.universe.id, Scope.universe.id), "universe-key", space],
        elsewhere: [
            "UNAUTHORIZED",
            "TOKEN_UNAUTHENTICATED",
            "authentication required: access token claims do not verify",
        ],
        spaceless: [
            "BAD_REQUEST",
            "SPACE_REQUIRED",
            `space is required: '${Scope.universe.id}' can only sign calls to spaces, not 'https://machine.test/package-x'`,
        ],
    });
});
