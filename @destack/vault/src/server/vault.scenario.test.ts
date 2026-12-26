import { accessRelationship, principal } from "@destack/access";
import { and, eq } from "@destack/db";
import { type Identifier } from "@destack/schema";
import { PackageVersion } from "@destack/package";
import { ids, TestSpace } from "@destack/machine/test";
import { expect, refusal, test } from "@destack/test";
import { defineSecret, defineVault } from "../declare/index.ts";
import { secret, secretVersion, vault } from "../object/index.ts";
import vaultPackage from "../package.ts";
import { APPLICATION, CONSUMER, CREDENTIAL, CREDENTIALS, TestVault } from "../test/index.ts";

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
    target: {
        readonly type: "vault" | "secret";
        readonly id: Identifier<"vault"> | Identifier<"secret">;
    },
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

/** Read a package at another version. */
function releaseAt(released: PackageVersion, version: string): PackageVersion {
    return PackageVersion.parse({ ...released, version });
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
    });
    await client.version.create({
        scope: ids.space,
        parent: { id: created.id },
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
            .secret.access({ scope: ids.space, id: target.secret });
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
            ["NOT_FOUND", "OBJECT_NOT_FOUND", `vault '${credentials}' not found`],
        ],
        live: { version: 2, value: { encoding: "text", value: "second" } },
        concealed: ["NOT_FOUND", "OBJECT_NOT_FOUND", `secret '${target.secret}' not found`],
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
            `permission 'secret.write' is forbidden: installation '${ids.space}/${consumer}' cannot write secret '${ids.space}/${target.secret}'`,
        ],
        removedByConsumer: ["NOT_FOUND", "OBJECT_NOT_FOUND", `secret '${target.secret}' not found`],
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
    expect(planted).toEqual(["NOT_FOUND", "OBJECT_NOT_FOUND", `vault '${credentials}' not found`]);
});

test("refuse deleting bound secrets", async () => {
    // keep a secret in the application's vault, bound by the consumer's installation
    const fixture = await TestVault.open();
    const client = (await fixture.elevated()).client(vaultPackage);
    const token = await client.secret.create({
        scope: ids.space,
        parent: { id: await fixture.vault() },
        name: "token",
    });
    await installConsumer(fixture, { type: "secret", id: token.id });

    // refuse its deletion, keeping it
    const refused = await refusal(client.secret.delete({ scope: ids.space, id: token.id }));
    expect({
        refused,
        kept: await fixture.space.database
            .select({ deletedAt: secret.table.deletedAt })
            .from(secret.table),
    }).toEqual({
        refused: [
            "PRECONDITION_FAILED",
            "BINDING_BLOCKED",
            `cannot remove '${token.id}': in use, bound by 'consumer'`,
        ],
        kept: [{ deletedAt: null }],
    });
});

test("refuse uninstalling bound vaults", async () => {
    // bind the consumer to the application's vault
    const fixture = await TestVault.open();
    const provisioned = await fixture.vault();
    await installConsumer(fixture, { type: "vault", id: provisioned });

    // refuse uninstalling the application declaring it, keeping the vault
    const refused = await TestSpace.refusals(fixture.space.uninstall("application"));
    const client = (await fixture.elevated()).client(vaultPackage);
    const kept = await client.vault.findMany({ scope: ids.space });
    expect({
        refused,
        kept: kept.map((each) => each.id),
    }).toEqual({
        refused: [
            [
                "PRECONDITION_FAILED",
                "BINDING_BLOCKED",
                `cannot remove '${provisioned}': in use, bound by 'consumer'`,
            ],
        ],
        kept: [provisioned],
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

test("keep an installation's consumers across its update", async () => {
    // bind the consumer to a declared secret, and to a granted secret with its version
    const fixture = await TestVault.open();
    const { space } = fixture;
    const client = fixture.owner.client(vaultPackage);
    const credentials = await fixture.vault();
    const create = async (name: string) => {
        const created = await client.secret.create({
            scope: ids.space,
            parent: { id: credentials },
            name,
        });
        const version = await client.version.create({
            scope: ids.space,
            parent: { id: created.id },
            value: { encoding: "text", value: name },
        });

        return { secret: created.id, version: version.id };
    };
    const declared = await create("declared");
    const granted = await create("granted");
    const installation = await installConsumer(fixture, { type: "secret", id: declared.secret });
    const consumer = principal.installation.reference(ids.space, installation);
    await client.secret.bindConsumer({ scope: ids.space, id: granted.secret, consumer });
    await client.version.bindConsumer({ scope: ids.space, id: granted.version, consumer });

    // put a secret as the application, which grants it the secret and its version
    const target = { vault: credentials, secret: secret.generateId(fixture.environment) };
    await put(fixture, fixture.installation, target, "kept");
    const consumed = async (id: Identifier<"installation">) =>
        (
            await space.database
                .select({ id: accessRelationship.objectId })
                .from(accessRelationship)
                .where(
                    and(
                        eq(accessRelationship.relation, "consumer"),
                        eq(accessRelationship.subjectId, id),
                    ),
                )
        )
            .map((row) => row.id)
            .toSorted();
    const before = [await consumed(installation), await consumed(fixture.installation)];

    // update both twice, the consumer to releases declaring no secret
    const { crypto } = fixture.environment;
    const vaults = [TestVault.declare(CREDENTIALS)];
    for (const version of ["2026.11.0", "2026.12.0"]) {
        await space.update(
            await TestVault.build(releaseAt(APPLICATION, version), vaults, [], crypto),
        );
        await space.update(await TestVault.build(releaseAt(CONSUMER, version), [], [], crypto));
    }
    const after = [await consumed(installation), await consumed(fixture.installation)];
    const read = await fixture
        .installed(fixture.installation)
        .client(vaultPackage)
        .secret.access({ scope: ids.space, id: target.secret });

    // remove the consumer
    await space.uninstall("consumer");

    expect({
        declared: before[0]?.includes(declared.secret),
        after,
        read,
        removed: await consumed(installation),
    }).toEqual({
        declared: true,
        after: [before[0]?.filter((id) => id !== declared.secret), before[1]],
        read: { version: 1, value: { encoding: "text", value: "kept" } },
        removed: [],
    });
    expect(after[0]).toEqual([granted.secret, granted.version].toSorted());
});
