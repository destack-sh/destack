import { AccessContext, Caller } from "@destack/access";
import type { ObjectStore } from "@destack/object/server";
import { present } from "@destack/schema";
import { RequestId } from "@destack/sync";
import { expect, onTestFinished, refusal, test } from "@destack/test";
import { TestDatabase } from "@destack/db/test";
import { ObjectClient } from "@destack/object/device";
import { installation } from "@destack/stack/object";
import stackPackage from "@destack/stack/package";
import { Account } from "@destack/account/object";
import { board, ids, memo, TestPartition } from "../src/test/index.ts";

test("accept an account-bound token at the account's home, refusing it elsewhere", async () => {
    // host the account's home and another space of the account, each serving the cards
    const { home, other } = await TestPartition.open();

    // write an account card at the home with an account-bound token, and read the account's cards at the other space with one
    const created = await home
        .person(home.owner, ids.account)
        .client(board)
        .card.create({
            scope: ids.account,
            requestId: RequestId.create(home.environment),
            title: "Plan",
        });
    await home.simulation.idle();
    const refused = await refusal(
        other.person(home.owner, ids.account).client(board).card.list({ scope: ids.account }),
    );
    expect({ scope: created.scope, title: created.title, refused }).toEqual({
        scope: ids.account,
        title: "Plan",
        refused: [
            "FORBIDDEN",
            "PARTITION_TOKEN_DENIED",
            "partition is forbidden: the universe token is bound to another partition",
        ],
    });
});

test("write an account's propagated memo at the account's home, and refuse it as a replica at another space of the account", async () => {
    // host the account's home and another space of the account, each serving the memos
    const { home, other } = await TestPartition.open();

    // write an account memo at the home as its owner, and the same at the other space's store
    const write = (store: ObjectStore) =>
        store.mutate(AccessContext.of(Caller.of(home.owner.subject), store.clock.now()), {
            id: RequestId.create(store.environment),
            calls: [memo.call("create", { ...memo.in(ids.account), title: "Plan" })],
        });
    const [created] = await write(await home.store());
    const refused = await refusal(write(await other.store()));
    expect({ created: present(created, "the memo").scope, refused }).toEqual({
        created: ids.account,
        refused: [
            "PRECONDITION_FAILED",
            "REPLICA_BLOCKED",
            `cannot change memo rows of '${ids.account}': they are replicas here, so send changes to their home`,
        ],
    });
});

test("follow the installations of the account's home on its owner's device", async () => {
    // open a device replica of the home for its owner
    const { home } = await TestPartition.open();
    const homeId = Account.home(ids.account);
    const device = home.simulation.environment("device");
    const local = await TestDatabase.create(ObjectClient.tables({ installation }), {
        environment: device,
        dialect: "sqlite",
    });
    onTestFinished(() => local.close());
    const client = await ObjectClient.open({
        environment: device,
        database: local.database,
        objects: { installation },
        scope: homeId,
        caller: home.owner.subject,
        remote: home.as(home.owner.subject).connect(stackPackage, { scope: homeId }),
    });
    const stopping = new AbortController();
    const running = client.run(stopping.signal);
    onTestFinished(async () => {
        stopping.abort();
        await running;
        await client.close();
    });

    // follow every installation of the home, as the server lists them
    const installed = client.query.installation.findMany({ orderBy: { name: "asc" } }).subscribe();
    await installed.ready;
    expect((await installed.read()).map((row) => row.name)).toEqual([
        "board",
        "forge",
        "stack",
        "vault",
    ]);
});
