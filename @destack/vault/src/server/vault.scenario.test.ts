import { Account } from "@destack/account/object";
import { eq, type Table } from "@destack/db";
import { type Identifier } from "@destack/schema";
import { PackageVersion } from "@destack/package";
import { ids, TestSpace } from "@destack/machine/test";
import { RequestId } from "@destack/sync";
import { expect, refusal, single, test } from "@destack/test";
import { defineSecret, defineVault } from "../declare/index.ts";
import { secret, secretVersion, vault } from "../object/index.ts";
import vaultPackage from "../package.ts";
import { FORGE_HOME_STACK, FORGE_HOME_TYPES, TestPackage, VAULT } from "@destack/machine/test";
import { APPLICATION, CONSUMER, CREDENTIAL, CREDENTIALS, TestVault } from "../test/index.ts";

/** A vault the space's stack declares beside the application's, deleted at once on removal. */
const shared = defineVault({ name: "shared" });

/** A package whose installation binds nothing. */
const STRANGER = PackageVersion.parse({
    id: "package-01996ab0-0000-7000-8000-0000000000c3",
    name: "@example/stranger",
    version: "2026.10.0",
});

/** The consumer's vault, bound to a vault of another installation. */
const CONSUMER_VAULT = defineVault({ name: CREDENTIALS }, { package: CONSUMER });

/** The consumer's secret, bound to a secret of another installation. */
const CONSUMER_SECRET = defineSecret({ name: "token" }, { package: CONSUMER });

/** Install the consumer bound to an existing vault or secret, answering its installation. */
async function installConsumer(
    fixture: TestVault,
    target: { readonly type: "vault" | "secret"; readonly id: string },
): Promise<Identifier<"installation">> {
    // declare the vault or the secret the consumer binds, by the target's type
    const isVault = target.type === "vault";
    const build = await TestVault.build(
        CONSUMER,
        isVault ? [CONSUMER_VAULT] : [],
        isVault ? [] : [CONSUMER_SECRET],
        fixture.environment.crypto,
    );
    const name = isVault ? CONSUMER_VAULT.name : CONSUMER_SECRET.name;

    return fixture.space.install(build, {
        bindings: { [CONSUMER.id]: { [name]: { target } } },
    });
}

/** Put a value of a secret named token through a vault as an installation. */
function put(
    fixture: TestVault,
    installation: Identifier<"installation">,
    target: { readonly vault: Identifier<"vault">; readonly secret: Identifier<"secret"> },
    value: string,
): Promise<void> {
    return fixture.mutate(
        installation,
        vault.call("put", {
            ...vault.target({ scope: ids.space, id: target.vault }),
            secret: target.secret,
            name: "token",
            value: { encoding: "text", value },
        }),
    );
}

test("read secrets by vault", async () => {
    // keep a secret of the same name in the credentials vault and another one
    const fixture = await TestVault.open({
        vaults: [TestVault.declare(CREDENTIALS), TestVault.declare("other")],
    });
    const caller = await fixture.elevated();
    const client = caller.client(vaultPackage);
    await fixture.createSecret(caller);
    const credentials = await fixture.vault();
    const other = await fixture.vault("other");
    const created = await client.secret.create({
        scope: ids.space,
        parent: { id: other },
        name: "first",
        requestId: RequestId.create(fixture.environment),
    });
    await client.version.create({
        scope: ids.space,
        parent: { id: created.id },
        requestId: RequestId.create(fixture.environment),
        value: { encoding: "text", value: "other credential" },
    });
    const read = (id: Identifier<"vault">, name: string) =>
        client.vault.read({ scope: ids.space, id, name, version: 1 });

    // read each vault's own secret, and nothing the vault lacks
    expect({
        own: await read(credentials, "first"),
        another: await read(other, "first"),
        missing: await refusal(read(credentials, "second")),
    }).toEqual({
        own: { version: 1, value: CREDENTIAL },
        another: { version: 1, value: { encoding: "text", value: "other credential" } },
        missing: ["NOT_FOUND", "SECRET_NOT_FOUND", "secret 'second' not found"],
    });
});

test("put secrets through a vault", async () => {
    // keep a secret in the application's vault, bind the consumer to it, and install a stranger binding nothing
    const fixture = await TestVault.open();
    await fixture.createSecret(fixture.owner);
    const credentials = await fixture.vault();
    const consumer = await installConsumer(fixture, { type: "vault", id: credentials });
    const stranger = await fixture.space.install(
        await TestVault.build(STRANGER, [], [], fixture.environment.crypto),
    );

    // read the kept secret by name as each installation
    const readByName = (installation: Identifier<"installation">) =>
        fixture
            .installed(installation)
            .client(vaultPackage)
            .vault.read({ scope: ids.space, id: credentials, name: "first" });
    const bound = [await readByName(consumer), await refusal(readByName(stranger))];

    // put a secret twice through the vault as the application, and read it as the application and the stranger
    const target = { vault: credentials, secret: secret.generateId(fixture.environment) };
    await put(fixture, fixture.installation, target, "first");
    await put(fixture, fixture.installation, target, "second");
    const read = (installation: Identifier<"installation">) =>
        fixture
            .installed(installation)
            .client(vaultPackage)
            .secret.read({ scope: ids.space, id: target.secret });
    const live = await read(fixture.installation);
    const concealed = await refusal(read(stranger));
    const versions = await fixture.space.database
        .select({ number: secretVersion.table.number, state: secretVersion.table.state })
        .from(secretVersion.table)
        .where(eq(secretVersion.table.parentId, target.secret))
        .orderBy(secretVersion.table.number);

    // refuse putting it again under another name, and the consumer replacing or removing it
    const putTarget = vault.target({ scope: ids.space, id: credentials });
    const renamed = await refusal(
        fixture.mutate(
            fixture.installation,
            vault.call("put", {
                ...putTarget,
                secret: target.secret,
                name: "other",
                value: { encoding: "text", value: "third" },
            }),
        ),
    );
    const replaced = await refusal(put(fixture, consumer, target, "stolen"));
    const removedByConsumer = await refusal(
        fixture.mutate(consumer, vault.call("remove", { ...putTarget, secret: target.secret })),
    );
    const unchanged = await read(fixture.installation);

    // remove it as the application at a paused time, with its values
    const time = fixture.clock.now();
    await fixture.mutate(
        fixture.installation,
        vault.call("remove", { ...putTarget, secret: target.secret }),
    );
    const removed = await fixture.space.database
        .select({
            deletedAt: secret.table.deletedAt,
            purgedAt: secret.table.purgedAt,
        })
        .from(secret.table)
        .where(eq(secret.table.id, target.secret));

    expect({
        bound,
        live,
        concealed,
        versions,
        renamed,
        replaced,
        removedByConsumer,
        unchanged,
        removed,
    }).toEqual({
        bound: [
            { version: 1, value: CREDENTIAL },
            ["NOT_FOUND", "NOT_FOUND", `vault '${credentials}' not found`],
        ],
        live: { version: 2, value: { encoding: "text", value: "second" } },
        concealed: ["NOT_FOUND", "NOT_FOUND", `secret '${target.secret}' not found`],
        versions: [
            { number: 1, state: "destroyed" },
            { number: 2, state: "enabled" },
        ],
        renamed: [
            "PRECONDITION_FAILED",
            "SECRET_BLOCKED",
            `cannot update secret '${target.secret}' as 'other': 'token' in this vault`,
        ],
        replaced: [
            "FORBIDDEN",
            "PERMISSION_DENIED",
            `permission 'secret.update' is forbidden: installation '${ids.space}/${consumer}' cannot update secret '${ids.space}/${target.secret}'`,
        ],
        removedByConsumer: ["NOT_FOUND", "NOT_FOUND", `secret '${target.secret}' not found`],
        unchanged: { version: 2, value: { encoding: "text", value: "second" } },
        removed: [{ deletedAt: time, purgedAt: time }],
    });
});

test("refuse puts from bound installations", async () => {
    // bind a stranger's installation to one secret of the application's vault
    const fixture = await TestVault.open();
    const credentials = await fixture.vault();
    const declared = await fixture.createSecret(fixture.owner);
    const reader = await fixture.space.install(
        await TestVault.build(
            STRANGER,
            [],
            [defineSecret({ name: "token" }, { package: STRANGER })],
            fixture.environment.crypto,
        ),
        {
            bindings: {
                [STRANGER.id]: {
                    token: { target: { type: "secret", id: declared.key.id } },
                },
            },
        },
    );

    // refuse the stranger planting a secret in the whole vault
    const planted = await refusal(
        put(
            fixture,
            reader,
            { vault: credentials, secret: secret.generateId(fixture.environment) },
            "planted",
        ),
    );
    expect(planted).toEqual(["NOT_FOUND", "NOT_FOUND", `vault '${credentials}' not found`]);
});

test("destroy removed vaults", async () => {
    // keep a secret in a vault the space's stack declares, deleted at once on removal
    const fixture = await TestVault.open({ vaults: [] });
    await fixture.space.apply([vaultPackage], {
        vaults: { shared: shared.provision({ retention: "delete" }) },
    });
    const { database } = fixture.space;
    const provisioned = single(await database.select({ id: vault.table.id }).from(vault.table));
    const client = fixture.owner.client(vaultPackage);
    const created = await client.secret.create({
        scope: ids.space,
        parent: { id: provisioned.id },
        name: "token",
        requestId: RequestId.create(fixture.environment),
    });
    await client.version.create({
        scope: ids.space,
        parent: { id: created.id },
        requestId: RequestId.create(fixture.environment),
        value: CREDENTIAL,
    });

    // remove the vault from the stack, destroying its secret and its versions with it
    await fixture.space.apply([vaultPackage], { vaults: {} });
    const remaining = await Promise.all(
        [vault.table, secret.table, secretVersion.table].map((table: Table) =>
            database.select().from(table),
        ),
    );
    expect(remaining).toEqual([[], [], []]);
});

test("refuse removing bound secrets", async () => {
    // keep a secret in a vault the space's stack declares, bound by the consumer's installation
    const fixture = await TestVault.open({ vaults: [] });
    await fixture.space.apply([vaultPackage], {
        vaults: { shared: shared.provision({ retention: "delete" }) },
    });
    const provisioned = single(await fixture.space.database.select().from(vault.table));
    const token = await fixture.owner.client(vaultPackage).secret.create({
        scope: ids.space,
        parent: { id: provisioned.id },
        name: "token",
        requestId: RequestId.create(fixture.environment),
    });
    await installConsumer(fixture, { type: "secret", id: token.id });

    // refuse the vault's removal, the stack reporting why, keeping the vault and its secret
    const refused = await TestSpace.refusals(fixture.space.apply([vaultPackage], { vaults: {} }));
    expect({
        refused,
        kept: [
            await fixture.space.database
                .select({ deletedAt: vault.table.deletedAt })
                .from(vault.table),
            await fixture.space.database
                .select({ deletedAt: secret.table.deletedAt })
                .from(secret.table),
        ],
    }).toEqual({
        refused: [
            [
                "PRECONDITION_FAILED",
                "BINDING_BLOCKED",
                `cannot remove '${token.id}': in use, bound by 'consumer'`,
            ],
        ],
        kept: [[{ deletedAt: null }], [{ deletedAt: null }]],
    });
});

test("refuse removing bound vaults", async () => {
    // bind the consumer to a vault the space's stack declares
    const fixture = await TestVault.open({ vaults: [] });
    await fixture.space.apply([vaultPackage], {
        vaults: { shared: shared.provision({ retention: "delete" }) },
    });
    const provisioned = single(await fixture.space.database.select().from(vault.table));
    await installConsumer(fixture, { type: "vault", id: provisioned.id });

    // refuse the vault's removal, the stack reporting why, keeping the vault
    const refused = await TestSpace.refusals(fixture.space.apply([vaultPackage], { vaults: {} }));
    expect({
        refused,
        kept: await fixture.space.database
            .select({ deletedAt: vault.table.deletedAt })
            .from(vault.table),
    }).toEqual({
        refused: [
            [
                "PRECONDITION_FAILED",
                "BINDING_BLOCKED",
                `cannot remove '${provisioned.id}': in use, bound by 'consumer'`,
            ],
        ],
        kept: [{ deletedAt: null }],
    });
});

test("trash vaults with installations", async () => {
    // install the application with a key in its vault, then remove the installation at a paused time
    const fixture = await TestVault.open({
        secrets: [
            defineSecret(
                { name: "key", generated: { vault: CREDENTIALS, algorithm: "ES256" } },
                { package: APPLICATION },
            ),
        ],
    });
    const removedAt = fixture.clock.now();
    await fixture.space.uninstall("application");

    // trash the vault and its key in the same request
    const { database } = fixture.space;
    expect([
        await database.select({ deletedAt: vault.table.deletedAt }).from(vault.table),
        await database.select({ deletedAt: secret.table.deletedAt }).from(secret.table),
    ]).toEqual([[{ deletedAt: removedAt }], [{ deletedAt: removedAt }]]);
});

test("store home vaults in the account", async () => {
    // serve the account's home with the vault package, and declare a vault in its account
    const home = await TestSpace.open({
        id: Account.home(ids.account),
        ...TestPackage.options([VAULT]),
    });
    await home.serve();
    await home.install(VAULT.build, { isolation: "host" });
    const keys = defineVault({ name: "keys" });
    await home.apply([...FORGE_HOME_TYPES], {
        ...FORGE_HOME_STACK,
        vaults: { ...FORGE_HOME_STACK.vaults, keys: { ...keys.provision(), scope: "enclosing" } },
    });

    // store the vault in the account, below the home, beside the forge's own
    const rows = await home.database
        .select({ scope: vault.table.scope, name: vault.table.name })
        .from(vault.table)
        .where(eq(vault.table.name, "keys"));
    expect(rows).toEqual([{ scope: ids.account, name: "keys" }]);
});
