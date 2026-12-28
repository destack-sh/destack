import { eq, Table } from "@destack/db";
import type { DatabaseConnection } from "@destack/db/database";
import { call, CallEvent, Numbered } from "@destack/object";
import { Duration, type Identifier, schema } from "@destack/schema";
import { Binding, installation } from "@destack/installation/object";
import { ids, TestPackage, TestSpace, VAULT } from "@destack/machine/test";
import { Subject } from "@destack/sync";
import { expect, refusal, single, test } from "@destack/test";
import { defineSecret, defineVault } from "../declare/index.ts";
import { ROTATION_OVERLAP, SECRET_RECOVERY, secret, secretVersion } from "../object/index.ts";
import { SecretVersion } from "./version.ts";
import vaultPackage from "../package.ts";
import {
    APPLICATION,
    CONSUMER,
    CREDENTIAL,
    CREDENTIALS,
    TestVault,
    VAULT_PERMISSIONS,
} from "../test/index.ts";
import { secretBindingKind } from "./secret.ts";

/** The recovery window a machine gives deleted secrets, in milliseconds. */
const RECOVERY_MILLISECONDS = Duration.milliseconds(SECRET_RECOVERY);

/** The fixture's first version as a read answers it. */
const FIRST = { version: 1, value: CREDENTIAL };

/** Every vault permission but the reveal of secrets. */
const CONCEALING = VAULT_PERMISSIONS.filter(
    (permission) => permission.type !== secret.name || permission.name !== "reveal",
);

/** The application's key, which the space generates in its credentials vault. */
const KEY = defineSecret(
    { name: "key", generated: { vault: CREDENTIALS, algorithm: "ES256" } },
    { package: APPLICATION },
);

test("roundtrip secret values", async () => {
    const fixture = await TestVault.open();
    const caller = await fixture.elevated();
    const client = caller.client(vaultPackage);
    const created = await client.secret.create({
        scope: ids.space,
        parent: { id: await fixture.vault() },
        name: "binary",
    });
    const key = { scope: ids.space, id: created.id };
    const write = (value: { readonly encoding: "text" | "base64"; readonly value: string }) =>
        client.version.create({
            scope: ids.space,
            parent: { id: created.id },
            value,
        });

    // write the largest binary value, and refuse one byte more in either encoding
    const binary = {
        encoding: "base64" as const,
        value: Uint8Array.from({ length: 65536 }, (_, index) => index % 256).toBase64(),
    };
    const written = await write(binary);
    const refused = [
        await refusal(write({ encoding: "base64", value: new Uint8Array(65537).toBase64() })),
        await refusal(write({ encoding: "text", value: "é".repeat(32769) })),
    ];
    const listed = await client.version.findMany({ scope: ids.space });

    // write the largest UTF-8 text as current, keeping the binary version readable
    const text = { encoding: "text" as const, value: "é".repeat(32768) };
    const textual = await write(text);
    await fixture.point(caller, key, Numbered.number(textual));
    expect({
        refused,
        listed: listed,
        current: await client.secret.access(key),
        first: await client.secret.access({ ...key, version: 1 }),
    }).toEqual({
        refused: [
            ["BAD_REQUEST", "VALUE_INVALID", "secret value is invalid: exceeds 65536 bytes"],
            ["BAD_REQUEST", "VALUE_INVALID", "secret value is invalid: exceeds 65536 bytes"],
        ],
        listed: [written],
        current: { version: 2, value: text },
        first: { version: 1, value: binary },
    });
});

test("track the current alias", async () => {
    const fixture = await TestVault.open();
    const caller = await fixture.elevated();
    const client = caller.client(vaultPackage);
    const time = fixture.clock.now();
    const { sequence } = await fixture.space.database.log.position();
    const { secret: created, key, version: written } = await fixture.createSecret(caller);

    // add a second version, then point the current alias at it
    const added = await client.version.create({
        scope: ids.space,
        parent: { id: key.id },
        value: { encoding: "base64", value: "AAECAw==" },
    });
    const before = await client.secret.access(key);
    const pointed = await fixture.point(caller, key, Numbered.number(added));
    const after = await client.secret.access(key);

    // delete the secret, and read it again once restored
    await client.secret.delete({
        ...key,
        revision: pointed.revision,
    });
    await client.secret.restore({ ...key });
    const restored = await client.secret.access(key);

    // destroy the first version, refusing its value and any change to it
    const destroyed = await client.version.destroy({
        scope: ids.space,
        id: written.id,
    });
    const unavailable = await refusal(client.secret.access({ ...key, version: 1 }));
    const disabled = await refusal(
        client.version.disable({
            scope: ids.space,
            id: written.id,
        }),
    );

    // refuse pointing the current alias at a missing or destroyed version, or unsetting it
    const unset = () =>
        client.secret.update({
            ...key,
            currentVersion: null,
        });
    const pointing = [
        await refusal(fixture.point(caller, key, 9)),
        await refusal(fixture.point(caller, key, 1)),
        await refusal(unset()),
    ];
    expect({
        before,
        pointed,
        after,
        restored,
        destroyed,
        unavailable,
        disabled,
        pointing,
    }).toEqual({
        before: FIRST,
        pointed: { ...created, currentVersion: 2, revision: 3, updatedAt: time },
        after: { version: 2, value: { encoding: "base64", value: "AAECAw==" } },
        restored: { version: 2, value: { encoding: "base64", value: "AAECAw==" } },
        destroyed: { ...written, state: "destroyed", revision: 2, updatedAt: time },
        unavailable: [
            "PRECONDITION_FAILED",
            "VERSION_BLOCKED",
            "cannot read secret version: destroyed, disabled or expired",
        ],
        disabled: [
            "PRECONDITION_FAILED",
            "VERSION_BLOCKED",
            "cannot change secret version: destroyed",
        ],
        pointing: [
            ["NOT_FOUND", "VERSION_NOT_FOUND", "secret version not found"],
            [
                "PRECONDITION_FAILED",
                "VERSION_BLOCKED",
                "cannot read secret version: destroyed, disabled or expired",
            ],
            [
                "BAD_REQUEST",
                "CURRENT_VERSION_REQUIRED",
                "current version is required: a secret's current version cannot be unset",
            ],
        ],
    });

    // record the version each read disclosed, and no value, in commit order
    const { events } = await (
        await fixture.space.store()
    ).events.changes(call.eventKind(), { scopes: [ids.space] }, sequence);
    const reads = events
        .map((event) => CallEvent.parse(event.data))
        .filter((ended) => ended.method === "secret.access")
        .map((ended) => [ended.execution.category, ended.execution.details]);
    expect(reads).toEqual([
        ["access", { version: 1 }],
        ["access", { version: 2 }],
        ["access", { version: 2 }],
        ["access", {}],
    ]);
});

test("refuse expired versions", async () => {
    const fixture = await TestVault.open();
    const caller = await fixture.elevated();
    const client = caller.client(vaultPackage);
    const { key, request } = await fixture.createSecret(caller);

    // refuse a version that expires before it is written, and read one before its expiry
    const past = await refusal(
        client.version.create({
            ...request,
            expiresAt: fixture.clock.now() - 1000,
        }),
    );
    const expiresAt = fixture.clock.now() + 60_000;
    const expiring = await client.version.create({
        ...request,
        expiresAt,
    });
    await fixture.point(caller, key, Numbered.number(expiring));
    const live = await client.secret.access(key);

    // refuse reading the version once its expiry passed
    await fixture.space.simulation.run(expiresAt);
    expect([past, live, await refusal(client.secret.access(key))]).toEqual([
        [
            "BAD_REQUEST",
            "EXPIRY_IN_PAST_INVALID",
            "secret expiry is invalid: must be in the future",
        ],
        { version: 2, value: CREDENTIAL },
        [
            "PRECONDITION_FAILED",
            "VERSION_BLOCKED",
            "cannot read secret version: destroyed, disabled or expired",
        ],
    ]);
});

test("overlap rotated versions", async () => {
    const fixture = await TestVault.open();
    const caller = await fixture.elevated();
    const client = caller.client(vaultPackage);
    const { key, request } = await fixture.createSecret(caller);

    // add a second version as history, then rotate to a third with a minute's overlap
    const second = await client.version.create({
        ...request,
    });
    await fixture.point(caller, key, Numbered.number(second));
    const rotatedAt = fixture.clock.now();
    const value = { encoding: "text" as const, value: "rotated" };
    await client.secret.rotate({
        ...key,
        value,
        expiresIn: { minutes: 1 },
    });
    const during = await client.secret.versions(key);

    // drop the rotated-out version once its overlap ends
    await fixture.space.simulation.run(rotatedAt + Duration.milliseconds({ minutes: 1 }));
    const after = await client.secret.versions(key);

    // refuse rotating without a value a secret written as given, which has no algorithm
    const refused = await refusal(client.secret.rotate({ ...key }));

    expect({ during, after, refused }).toEqual({
        during: [
            { version: 3, value },
            { version: 2, value: CREDENTIAL },
        ],
        after: [{ version: 3, value }],
        refused: [
            "BAD_REQUEST",
            "VALUE_REQUIRED",
            "value is required: a secret without an algorithm rotates to a given value",
        ],
    });
});

test("rotate generated secrets", async () => {
    // install the application with a key the space generates, then rotate it as the owner
    const fixture = await TestVault.open({ secrets: [KEY] });
    const { database } = fixture.space;
    const row = single(await database.select().from(secret.table));
    const key = { scope: ids.space, id: row.id };
    const client = (await fixture.elevated()).client(vaultPackage);
    const [first] = await client.secret.versions(key);
    const rotatedAt = fixture.clock.now();
    await client.secret.rotate({ ...key });
    const rotated = await client.secret.versions(key);

    // read what a capture of the new version uses
    const versions = await database
        .select()
        .from(secretVersion.table)
        .orderBy(secretVersion.table.number);
    const uses = await secretBindingKind.uses(
        { scope: ids.space, target: row.id, version: 2 },
        database.snapshot(),
    );

    // generate signing keys, keeping the first live for a day beside the new one
    const texts = rotated.map((reading) => reading.value.value);
    const Jwk = schema.looseObject({ alg: schema.string() });
    expect({
        algorithm: single(await database.select().from(secret.table)).algorithm,
        versions: rotated.map((reading) => reading.version),
        algorithms: texts.map((text) => Jwk.parse(JSON.parse(text)).alg),
        retiring: rotated[1],
        isNew: texts[0] !== texts[1],
        expiries: versions.map((version) => version.expiresAt),
        uses,
    }).toEqual({
        algorithm: "ES256",
        versions: [2, 1],
        algorithms: ["ES256", "ES256"],
        retiring: first,
        isNew: true,
        expiries: [rotatedAt + Duration.milliseconds(ROTATION_OVERLAP), null],
        uses: [
            secret.reference(ids.space, row.id),
            ...[versions[1], versions[0]].map((version) =>
                secretVersion.reference(ids.space, String(version?.id)),
            ),
        ],
    });
});

test("refuse taken restores", async () => {
    const fixture = await TestVault.open();
    const client = fixture.owner.client(vaultPackage);
    const vaultId = await fixture.vault();
    const create = () =>
        client.secret.create({
            scope: ids.space,
            parent: { id: vaultId },
            name: "token",
        });

    // refuse the name while the first secret is live
    const first = await create();
    const taken = await refusal(create());

    // delete the first secret, which frees its name for a second one
    const key = { scope: ids.space, id: first.id };
    await client.secret.delete({
        ...key,
        revision: first.revision,
    });
    const second = await create();
    const restored = await refusal(client.secret.restore({ ...key }));

    // expect the name taken twice, and given to the second secret
    const conflict = [
        "CONFLICT",
        "OBJECT_EXISTS",
        "'secret' with the same 'parent and name' already exists",
    ];
    expect([taken, second.name, restored]).toEqual([conflict, "token", conflict]);
});

test("purge deleted secrets", async () => {
    const fixture = await TestVault.open();
    const client = fixture.owner.client(vaultPackage);
    const { database } = fixture.space;
    const { key, version: written } = await fixture.createSecret(fixture.owner);

    // delete it at a paused time
    const deletedAt = fixture.clock.now();
    await client.secret.delete({
        ...key,
        revision: (await client.secret.get(key)).revision,
    });
    const deleted = await client.secret.get(key);

    // purge another deleted secret within its window
    const other = await client.secret.create({
        scope: ids.space,
        parent: { id: await fixture.vault() },
        name: "other",
    });
    const otherKey = { scope: ids.space, id: other.id };
    await client.secret.delete({
        ...otherKey,
        revision: other.revision,
    });
    const otherDeleted = await client.secret.get(otherKey);
    await client.secret.purge({ ...otherKey });
    const otherPurged = await client.secret.get(otherKey);

    // destroy every value once the window ends, keeping the secret and its versions as records
    const version = Table.record(
        secretVersion.table,
        single(
            await database
                .select()
                .from(secretVersion.table)
                .where(eq(secretVersion.table.id, written.id)),
        ),
    );
    const windowEnd = deletedAt + RECOVERY_MILLISECONDS;
    await fixture.space.simulation.jump(windowEnd);

    // sign the owner in again, as their sign-in lapsed within the window
    const owner = await fixture.space.universe.signIn(fixture.space.owner.email);
    const later = fixture.space.person(owner).client(vaultPackage);
    const kept = {
        secret: await later.secret.get(key),
        version: Table.record(
            secretVersion.table,
            single(
                await database
                    .select()
                    .from(secretVersion.table)
                    .where(eq(secretVersion.table.id, written.id)),
            ),
        ),
    };

    // read the code serving secrets, which destroys them
    const serving = (await fixture.space.store()).as(secret).subject;
    expect({ otherPurged, kept }).toEqual({
        otherPurged: { ...otherDeleted, purgedAt: deletedAt, revision: otherDeleted.revision + 1 },
        kept: {
            secret: {
                ...deleted,
                purgedAt: windowEnd,
                revision: deleted.revision + 1,
                updatedAt: windowEnd,
                updatedBy: Subject.object(serving),
            },
            version: {
                ...version,
                state: "destroyed",
                content: null,
                revision: version.revision + 1,
                updatedAt: windowEnd,
                updatedBy: Subject.object(serving),
            },
        },
    });
});

test("refuse deleting managed secrets", async () => {
    // install the application with a key generated in its vault, bound to the installation
    const fixture = await TestVault.open({ secrets: [KEY] });
    const client = fixture.owner.client(vaultPackage);
    const bound = single(await fixture.space.database.select().from(secret.table));
    const current = await client.secret.get({ scope: ids.space, id: bound.id });

    // refuse the deletion, which the installation's declaration alone retires
    const refused = await refusal(
        client.secret.delete({
            scope: ids.space,
            id: bound.id,
            revision: current.revision,
        }),
    );
    expect(refused).toEqual([
        "PRECONDITION_FAILED",
        "DECLARATION_BLOCKED",
        "cannot change 'secret': managed by its declaration, so detach it first",
    ]);
});

test("refuse copied values", async () => {
    // write two versions of a secret, the second current
    const fixture = await TestVault.open();
    const caller = await fixture.elevated();
    const client = caller.client(vaultPackage);
    const { database } = fixture.space;
    const { key, version: written } = await fixture.createSecret(caller);
    const second = await client.version.create({
        scope: ids.space,
        parent: { id: key.id },
        value: { encoding: "text", value: "rotated" },
    });
    await fixture.point(caller, key, Numbered.number(second));

    // copy the first version's stored value into the second, as a write to the database could
    const stored = single(
        await database
            .select({ content: secretVersion.table.content })
            .from(secretVersion.table)
            .where(eq(secretVersion.table.id, written.id)),
    );
    await database.transaction(
        async (transaction) =>
            await transaction
                .update(secretVersion.table)
                .set({ content: stored.content })
                .where(eq(secretVersion.table.id, second.id)),
    );

    // refuse the copied value as a hidden server fault, and keep reading the first version's own
    const copied = Table.record(
        secretVersion.table,
        single(
            await database
                .select()
                .from(secretVersion.table)
                .where(eq(secretVersion.table.id, second.id)),
        ),
    );
    expect([
        await refusal(
            Promise.resolve().then(() =>
                SecretVersion.requireReadable(copied, fixture.clock.now()),
            ),
        ),
        await refusal(client.secret.access(key)),
        await client.secret.access({ ...key, version: 1 }),
    ]).toEqual([
        [
            "INTERNAL_SERVER_ERROR",
            "VERSION_BROKEN",
            `secret version '${second.id}' contains the value of another version`,
        ],
        ["INTERNAL_SERVER_ERROR", "INTERNAL_SERVER_ERROR", "internal server error"],
        FIRST,
    ]);

    // report the hidden fault the server read refused
    fixture.space.expectRefusals([
        [
            "INTERNAL_SERVER_ERROR",
            "VERSION_BROKEN",
            `secret version '${second.id}' contains the value of another version`,
        ],
    ]);
});

test("refuse reveals until allowed", async () => {
    // store a secret as the owner, and read it stepped up and on a sign-in without the second factor
    const fixture = await TestVault.open();
    const { key } = await fixture.createSecret(fixture.owner);
    const metadata = await fixture.owner.client(vaultPackage).secret.get(key);
    const owner = (await fixture.elevated()).client(vaultPackage);
    await fixture.space.simulation.run(fixture.clock.now() + Duration.milliseconds({ minutes: 2 }));
    const unelevated = await refusal(fixture.owner.client(vaultPackage).secret.access(key));
    const revealed = await owner.secret.access(key);

    // read as a member who may see the secret but not its value, then a missing version before and after reading is allowed
    const person = await fixture.member(CONCEALING);
    const member = (await fixture.elevated(person)).client(vaultPackage);
    const memberMetadata = await member.secret.get(key);
    const refused = await refusal(member.secret.access(key));
    const missing = { ...key, version: 2 };
    const concealed = await refusal(member.secret.access(missing));
    await fixture.allow(person, VAULT_PERMISSIONS);
    const told = await refusal(member.secret.access(missing));

    // suspend the space at its primary, then resume it
    await fixture.space.change("suspend");
    const suspended = [await refusal(owner.secret.access(key)), await owner.secret.get(key)];
    await fixture.space.change("resume");
    const resumed = await owner.secret.access(key);

    const denied = [
        "FORBIDDEN",
        "PERMISSION_DENIED",
        `permission 'secret.access' is forbidden: user '${person.subject.scope}/${person.subject.id}' cannot access secret '${key.scope}/${key.id}'`,
    ];
    expect({
        unelevated,
        revealed,
        memberMetadata,
        refused,
        concealed,
        told,
        suspended,
        resumed,
    }).toEqual({
        unelevated: [
            "UNAUTHORIZED",
            "ASSURANCE_UNAUTHENTICATED",
            "authentication required: authentication assurance is too low",
        ],
        revealed: FIRST,
        // show the metadata, refuse the value, and refuse a missing version alike, telling it missing once readable
        memberMetadata: metadata,
        refused: denied,
        concealed: denied,
        told: ["NOT_FOUND", "VERSION_NOT_FOUND", "secret version not found"],
        suspended: [
            ["FORBIDDEN", "SCOPE_DENIED", `scope '${fixture.space.id}' is forbidden: suspended`],
            metadata,
        ],
        resumed: FIRST,
    });
});

test("generate declared keys", async () => {
    // install the application declaring its credentials vault and a key generated in it
    const fixture = await TestVault.open({ secrets: [KEY] });
    const { database } = fixture.space;

    // read the generated key, its binding and what a capture of each version uses
    const row = single(await database.select().from(secret.table));
    const version = Table.record(
        secretVersion.table,
        single(await database.select().from(secretVersion.table)),
    );
    const value = SecretVersion.requireReadable(version, fixture.clock.now());
    const jwk = schema
        .looseObject({ kty: schema.string(), crv: schema.string(), alg: schema.string() })
        .parse(JSON.parse(value.value));
    const bound = (await targetedBindings(database))
        .filter((entry) => entry.target === row.id)
        .map((entry) => ({ installationId: entry.installationId, name: entry.name }));
    const snapshot = database.snapshot();
    const uses = (captured: number | null) =>
        secretBindingKind.uses({ scope: ids.space, target: row.id, version: captured }, snapshot);
    expect({
        secret: [row.parentId, row.name, row.currentVersion],
        key: [jwk.kty, jwk.crv, jwk.alg],
        bound,
        versions: [secretBindingKind.version(row, null), secretBindingKind.version(row, 3)],
        uses: [await uses(null), await uses(1)],
    }).toEqual({
        secret: [await fixture.vault(), "key", 1],
        key: ["EC", "P-256", "ES256"],
        bound: [{ installationId: fixture.installation, name: "key" }],
        versions: [1, 3],
        uses: [
            [secret.reference(ids.space, row.id)],
            [secret.reference(ids.space, row.id), secretVersion.reference(ids.space, version.id)],
        ],
    });
});

test("deploy once the vault arrives", async () => {
    // install the application declaring its credentials vault before the space serves vaults
    const space = await TestSpace.open(TestPackage.options([VAULT]));
    await space.serve();
    const build = await TestVault.build(
        APPLICATION,
        [TestVault.declare(CREDENTIALS)],
        [],
        space.environment.crypto,
    );
    const application = await space.install(build);

    // install the vault, which serves the declared vault
    await space.install(VAULT.build);
    const installed = await space.database
        .select()
        .from(installation.table)
        .where(eq(installation.table.id, application));

    // deploy the application on its ready vault, without another change to wake it
    expect(installed.map((row) => installation.progress(row))).toEqual(["current"]);
});

test("read a bound secret", async () => {
    // install the application with a generated key, and another application with its own
    const fixture = await TestVault.open({ secrets: [KEY] });
    const other = CONSUMER;
    const otherKey = defineSecret(
        { name: "key", generated: { vault: CREDENTIALS, algorithm: "ES256" } },
        { package: other },
    );
    const built = await TestVault.build(
        other,
        [defineVault({ name: CREDENTIALS }, { package: other })],
        [otherKey],
        fixture.environment.crypto,
    );
    const otherInstallation = await fixture.space.install(built);

    // connect the application to its own key and to the other application's, as its server in process
    const { database } = fixture.space;
    const store = Promise.resolve(await fixture.space.store());
    const snapshot = database.snapshot();
    const rows = await snapshot
        .read(installation.table)
        .findMany({ where: { id: fixture.installation } });
    const row = single(rows);
    const keyOf = async (installationId: Identifier<"installation">) =>
        single(
            (await Binding.targeted(database.snapshot(), ids.space, installationId)).filter(
                (entry) => entry.name === "key",
            ),
        );
    const strayBinding = await keyOf(otherInstallation);
    const strayId = strayBinding.target;
    const ownBinding = await keyOf(fixture.installation);
    const own = await secretBindingKind.connect(store, row, ownBinding);
    const stray = await secretBindingKind.connect(store, row, strayBinding);

    // read its own key's stored value, and find no secret of the other's, which it may not see
    const read = await own.read();
    const stored = Table.record(
        secretVersion.table,
        single(
            await database
                .select()
                .from(secretVersion.table)
                .where(eq(secretVersion.table.parentId, secret.identifier(ownBinding.target))),
        ),
    );
    expect({ read, refused: await refusal(stray.read()) }).toEqual({
        read: { version: 1, value: SecretVersion.requireReadable(stored, fixture.clock.now()) },
        refused: ["NOT_FOUND", "OBJECT_NOT_FOUND", `secret '${strayId}' not found`],
    });
});

test("refuse undeclared vaults", async () => {
    // install the application declaring a key generated in a vault it lacks, and read the installation's failures
    const lost = defineSecret(
        { name: "key", generated: { vault: "mail", algorithm: "ES256" } },
        { package: APPLICATION },
    );
    const refused = await TestSpace.refusals(TestVault.open({ secrets: [lost] }));
    expect(refused).toEqual([
        ["BAD_REQUEST", "DECLARATION_INVALID", "vault 'mail' is invalid: unknown"],
    ]);
});

test("pin secret versions", async () => {
    // create a secret in the application's vault with two versions
    const fixture = await TestVault.open();
    const caller = await fixture.elevated();
    const client = caller.client(vaultPackage);
    const created = await client.secret.create({
        scope: ids.space,
        parent: { id: await fixture.vault() },
        name: "github",
    });
    for (const value of ["first", "second"]) {
        await client.version.create({
            scope: ids.space,
            parent: { id: created.id },
            value: { encoding: "text", value },
        });
    }

    // install the consumer bound to the first version of the secret
    const consumer = await fixture.space.install(
        await TestVault.build(
            CONSUMER,
            [],
            [defineSecret({ name: "token" }, { package: CONSUMER })],
            fixture.environment.crypto,
        ),
        {
            bindings: {
                [CONSUMER.id]: {
                    token: { target: { type: "secret", id: created.id }, version: 1 },
                },
            },
        },
    );
    const bound = (await targetedBindings(fixture.space.database))
        .filter((entry) => entry.name === "token")
        .map((entry) => ({
            installationId: entry.installationId,
            target: entry.target,
            version: entry.version,
        }));
    expect(bound).toEqual([{ installationId: consumer, target: created.id, version: 1 }]);
});

/** Read the bindings of the space's targeted revisions, with their installations. */
async function targetedBindings(database: DatabaseConnection) {
    const snapshot = database.snapshot();
    const rollouts = await snapshot
        .read(installation.table)
        .findMany({ where: { scope: ids.space } });

    return (
        await Promise.all(
            rollouts.map(async (row) =>
                (await Binding.targeted(snapshot, ids.space, row.id)).map((entry) => ({
                    ...entry,
                    installationId: row.id,
                })),
            ),
        )
    ).flat();
}
