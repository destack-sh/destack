import accountPackage from "@destack/account/package";
import { EventTime } from "@destack/event";
import { usage } from "@destack/installation/object";
import installationPackage from "@destack/installation/package";
import { type Identifier, present } from "@destack/schema";
import { Scope } from "@destack/sync";
import { expect, refusal, test } from "@destack/test";
import { TestSpace } from "../test/space.ts";
import { foldUsage } from "./usage.ts";

/** The disk meter, by its declaration key. */
const DISK = "package-019f5530-8000-7000-8000-000000000401/disk.bytes";

/** The SKU rating the disk meter, by its declaration key. */
const DISK_SKU = "package-019f5530-8000-7000-8000-000000000402/disk";

test("append usage at the payer's home", async () => {
    // serve a space beside its account's home, and enroll a stranger's machine
    const fixture = await TestSpace.open();
    const { universe, owner, account } = fixture;
    const home = await fixture.home(account, owner);
    const ada = await universe.signIn("ada@example.org");
    const stranger = await universe.enroll(ada, ada.account, "https://ada.machine.test/");
    const partition = await fixture.space;
    const { machine } = partition;

    // read 3 units of a meter in the space
    const now = machine.clock.now();
    const keys = {
        meter: DISK,
        installationId: null,
        sku: DISK_SKU,
        accountId: account,
        accountScope: owner.subject.id,
        value: 3,
    };
    const page = {
        scope: fixture.id,
        claimedAt: now,
        events: [{ scope: fixture.id, id: "1", time: EventTime.of(now), keys, data: {} }],
        after: 0,
        through: 1,
    };

    // append the page, and again as a retry
    await partition.append(page);
    await partition.append(page);

    // place a space of the stranger's on the stranger's machine
    const own = await ada.client(accountPackage).space.create({
        accountId: ada.account,
        name: "own",
        title: "Own",
        machine: stranger.id,
    });
    const credential = stranger.identity.at(partition.universe.issuer, (request) =>
        machine.send(request),
    );
    const strange = partition
        .session(credential)
        .client(installationPackage, { partition: account, url: machine.directory });

    // append a use of the account's space and one of the stranger's as the stranger's machine
    const append = async (scope: Identifier<"space">) => {
        const events = page.events.map((event) => ({ ...event, scope }));
        const strangers = { ...page, scope, events };
        const [use] = await foldUsage(strangers, machine.environment.crypto);

        return await refusal(strange.usage.append(present(use, "the page's use")));
    };
    const refused = [await append(fixture.id), await append(own.id)];

    // refuse both, and expect the use once in the account's scope at its home
    const { database, events } = await home.store();
    const { sequence } = await database.log.position();
    const kind = usage.eventKind();
    const stored = await events.range(kind, { scopes: [account] }, 0, sequence);
    expect({
        refused,
        stored: stored.map(({ scope, time, keys: stamped, data }) => ({
            scope,
            time,
            keys: stamped,
            data,
        })),
    }).toEqual({
        refused: [
            ["NOT_FOUND", "OBJECT_NOT_FOUND", "items.0: usage not found"],
            ["NOT_FOUND", "OBJECT_NOT_FOUND", "items.0: usage not found"],
        ],
        stored: [
            {
                scope: account,
                time: EventTime.of(now),
                keys: {
                    meter: DISK,
                    sku: DISK_SKU,
                    spaceScope: Scope.universe.id,
                    spaceId: fixture.id,
                    machineScope: null,
                    machineId: null,
                    installationScope: null,
                    installationId: null,
                    quantity: 3,
                    level: null,
                },
                data: { from: now, to: now },
            },
        ],
    });
});
