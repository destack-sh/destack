import { Role } from "@destack/access";
import { space } from "@destack/account/object";
import accountPackage from "@destack/account/package";
import { SimulationImage } from "@destack/environment/simulation";
import { OWNER_EMAIL, TestPackage, TestSpace, VAULT } from "@destack/machine/test";
import {
    type Content,
    type Destination,
    endpoint,
    message,
    MessageKey,
} from "@destack/message/object";
import messagePackage from "@destack/message/package";
import { HOOKS_ORIGIN, PUSH_ORIGIN, subscribeBrowser, TestReceiver } from "@destack/message/test";
import { comment, layout, type ObjectType, reaction, relationship } from "@destack/object";
import objectPackage from "@destack/object/package";
import { testBuild } from "@destack/object/test";
import { t } from "@destack/locale";
import {
    article,
    articlesPackage,
    articlesServer,
    TestNotification,
} from "@destack/notification/test";
import { present, schema } from "@destack/schema";
import { defineVault } from "@destack/vault/declare";
import { secret } from "@destack/vault/object";
import vaultPackage from "@destack/vault/package";
import { APPLICATION, TestVault } from "@destack/vault/test";
import { expect, test } from "@destack/test";
import { testHost } from "@destack/test/host";
import { testImageStore } from "@destack/test/scenario";

/** The variable with the directory of the space a release stored, this checkout's by default. */
const DIRECTORY = "DESTACK_RELEASE_SPACE";

/** The types the space stores objects of. */
const STORED: readonly ObjectType[] = [
    article,
    comment,
    endpoint,
    layout,
    message,
    reaction,
    relationship,
    secret,
];

/** The packages the space installs, in dependency order. */
const PACKAGES: readonly TestPackage[] = [
    VAULT,
    ...(await TestNotification.packages(testHost().crypto)),
    {
        handle: articlesPackage,
        build: await testBuild(articlesPackage, testHost().crypto, {
            dependencies: [await TestNotification.build(testHost().crypto)],
        }),
        server: articlesServer,
        connectors: [],
        providers: [],
    },
];

/** The vault of the webhook endpoint's secret. */
const SECRETS = defineVault({ name: "secrets" }, { package: APPLICATION });

/** When the space's world starts: 16 October 2026, UTC. */
const START = Date.UTC(2026, 9, 16);

/** The options the space opens with. */
const OPTIONS = { ...TestPackage.options(PACKAGES), start: START };

/** The identifiers of the objects listed, by type. */
const Listing = schema.record(schema.string(), schema.array(schema.string()));

/** The space a release stores objects in. */
const FIXTURE = TestSpace.fixture(OPTIONS, {
    name: "release",
    spaces: [{ home: OWNER_EMAIL }],
    value: Listing,
    write: async (stored) => {
        await fill(stored);

        return await list(stored);
    },
});

/** Store some objects of every type in a space, with a message to each kind of destination. */
async function fill(stored: TestSpace): Promise<void> {
    // install the packages
    await stored.serve();
    for (const { build } of PACKAGES) {
        await stored.install(build);
    }
    await stored.install(
        await TestVault.build(APPLICATION, [SECRETS], [], stored.environment.crypto),
    );
    await stored.serve();
    await stored.settle();

    // write an article, with a comment mentioning its owner, a reply and a reaction
    const { owner } = stored;
    const caller = stored.person(owner);
    const scope = stored.id;
    const written = await caller.call(
        article.call("create", { ...article.in(scope), title: "Launch plan" }),
    );
    const host = article.reference(scope, written.id);
    const { packageId, type, id } = host;
    const parent = { packageId, type, id };
    await caller.call(
        article.call("edit", {
            ...article.in(scope),
            id: written.id,
            field: "body",
            edits: [{ insert: "Our launch starts Monday.", run: "owner.1", start: 0 }],
        }),
    );
    const mention = { node: { type: "mention" as const, value: owner.subject } };
    const thread = await caller.call(
        comment.call("create", { scope, parent, body: [mention, { text: " Tighten the intro" }] }),
    );
    await caller.call(comment.call("reply", { scope, id: thread.id, body: [{ text: "Done" }] }));
    await caller.call(reaction.call("create", { scope, parent, emoji: "👍" }));

    // share it with a member, and save a layout grouping articles
    const member = await stored.universe.signIn("member@example.test");
    await caller.call(
        relationship.call("create", { object: host, role: Role.EDITOR, subject: member.subject }),
    );
    await caller.client(objectPackage).layout.create({
        scope,
        of: article.typeReference,
        name: "by-author",
        title: t`By author`,
        layout: { display: { kind: "list" }, groupBy: [{ field: "createdBy", by: "value" }] },
    });

    // subscribe a browser of the owner to pushes
    const clients = owner.client(accountPackage).client;
    const { id: browser } = await clients.create({
        scope: owner.id,
        name: "Firefox",
        kind: "browser",
    });
    const { keys } = await subscribeBrowser(stored.environment);
    const push = { url: `${PUSH_ORIGIN}/owner`, keys };
    await clients.subscribe({ scope: owner.id, id: browser, push });

    // store a secret in the application's vault, and create a webhook endpoint with it
    const vaults = caller.client(vaultPackage);
    const [declared] = await vaults.vault.findMany({
        scope,
        where: { definitionPackageId: APPLICATION.id, definitionName: SECRETS.name },
        limit: 1,
    });
    const signing = await vaults.secret.create({
        scope,
        parent: { id: present(declared, "the space's vault").id },
        name: "signing",
    });
    const version = await vaults.version.create({
        scope,
        parent: { id: signing.id },
        value: { encoding: "text", value: "launch" },
    });
    await vaults.secret.update({ scope, id: signing.id, currentVersion: version.number });

    // post to a webhook endpoint with the secret
    const { id: hook } = await caller.client(messagePackage).endpoint.create({
        scope,
        url: `${HOOKS_ORIGIN}/owner`,
        events: ["article.create"],
        authentication: { kind: "header", name: "X-Key" },
        secret: secret.reference(scope, signing.id),
    });

    // describe a message to each kind of destination
    const sent = {
        email: [
            { channel: "email", user: owner.id },
            { channel: "email", subject: "Launch plan", text: "Our launch starts Monday." },
        ],
        push: [
            { channel: "push", client: browser, user: owner.id },
            { channel: "push", data: "Launch plan", urgency: "normal", ttl: 60 },
        ],
        webhook: [
            { channel: "webhook" },
            { channel: "webhook", type: "article.created", format: "event", data: written.id },
        ],
        desktop: [{ channel: "desktop", client: browser }],
    } satisfies {
        [Channel in Destination["channel"]]: [Destination & { channel: Channel }, Content?];
    };

    // send them over a network answering every request
    TestReceiver.listen(stored.simulation, HOOKS_ORIGIN);
    TestReceiver.listen(stored.simulation, PUSH_ORIGIN);
    const messages = caller.client(messagePackage).message;
    const { key } = await messages.contentKey({ scope });
    const sealing = MessageKey.of(key, stored.environment);
    for (const [to, content] of Object.values(sent)) {
        await messages.create({
            ...message.target({ scope, id: message.generateId(stored.environment) }),
            to,
            source:
                to.channel === "webhook"
                    ? endpoint.reference(scope, hook)
                    : space.reference(stored.account, scope),
            ...(content === undefined ? {} : { ciphertext: await sealing.seal(content, scope) }),
        });
    }
}

/** List the identifiers of the objects of every stored type as the space's owner. */
async function list(stored: TestSpace): Promise<schema.Infer<typeof Listing>> {
    const caller = stored.person(stored.owner);
    const listed: [string, string[]][] = [];
    for (const type of STORED) {
        const page = schema
            .looseObject({ items: schema.array(schema.looseObject({ id: schema.string() })) })
            .parse(await caller.call(type.call("list", type.in(stored.id))));
        listed.push([type.name, page.items.map(({ id }) => id).toSorted()]);
    }

    return Object.fromEntries(listed);
}

test("start on the space of the last release", async () => {
    // read the space the last release stored, else store it with this checkout
    const { files, process } = testHost();
    const directory = process.variables[DIRECTORY];
    const images =
        directory === undefined
            ? await testImageStore()
            : SimulationImage.store({ directory, files, openedAt: 0 });
    const { space: started, world } = await TestSpace.copy(FIXTURE, OPTIONS, {
        directory: images.directory,
        image: (_, build) => images.image("release", build),
    });

    // list the objects it stored
    await started.serve();
    expect(await list(started)).toEqual(world);
});
