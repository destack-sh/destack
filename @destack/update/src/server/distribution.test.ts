import { Profile } from "../release/index.ts";
import { testHost } from "@destack/test/host";
import { join } from "node:path";
import { Deadline, REQUEST_TIMEOUT_MILLISECONDS } from "@destack/environment";
import { principal } from "@destack/access";
import { TestObjectStore } from "@destack/object/test";
import { Identifier, present } from "@destack/schema";
import { Scope } from "@destack/sync";
import { afterAll, beforeAll, expect, onTestFinished, refusal, test } from "@destack/test";
import { Install } from "../distribution/index.ts";
import {
    checkForUpdates,
    Distribution,
    distribution,
    restartToUpdate,
    STAGED_CONDITION,
} from "../object/index.ts";
import updatePackage from "../package.ts";
import { ReleaseRepository, type SigningKey } from "../publish/index.ts";
import { Release } from "../release/index.ts";
import { createRootKey, TestUpdate } from "../test/index.ts";
import { serveUpdate } from "./server.ts";
import { DistributionHost } from "./distribution.ts";

/** Offline signers shared as immutable key material. */
let rootKeys: SigningKey[];
/** The compiled fixture distribution, reporting version 2026.9.1. */
let fixture: string;

beforeAll(async () => {
    rootKeys = await Promise.all(Array.from({ length: 3 }, () => createRootKey(testHost().crypto)));
    fixture = await TestUpdate.compile();
});

afterAll(async () => {
    await testHost().files.remove(fixture, { recursive: true });
});

test("stage and offer a release", async () => {
    // run 2026.9.0 of a distribution following the fixture's repository
    await using repository = await TestUpdate.open(
        fixture,
        rootKeys,
        "2026.9.1",
        TestUpdate.world(),
    );
    const home = await repository.environment.files.makeTemporaryDirectory("destack-distribution-");
    onTestFinished(() => repository.environment.files.remove(home, { recursive: true }));
    const installed = new Install({
        home,
        repository: repository.options.repository,
        root: ReleaseRepository.encode(repository.root).toString(),
        running: new Release("2026.9.0", repository.target),
        executable: join(home, "bin", "destack"),
        applications: join(home, "Applications"),
        profile: new Profile("release"),
        environment: repository.environment,
    });

    // serve the distribution in a device's own scope, record it, and let its controller stage it
    const deviceId = Identifier.create("device", repository.environment);
    const device = principal.device.reference(Scope.universe.id, deviceId);
    const host = { distribution: installed, activate: () => {} };
    await using served = await TestObjectStore.open({
        packages: [serveUpdate(host)],
        scope: device,
        visibility: "private",
        simulation: repository.simulation,
    });
    await DistributionHost.record(served.store, deviceId, host);
    await served.simulation.idle();

    // read the row and the update actions applying to it as the device, and refuse another device
    const offer = async () => {
        const offered = await Promise.all(
            [checkForUpdates, restartToUpdate].map(async (action) => {
                const call = present(action.call, "the action's call");
                const { items } = await served
                    .as(device)
                    .procedures(updatePackage)
                    .distribution.list({ deviceId, ...call.query() });

                return items.length === 1 ? [action.name] : [];
            }),
        );

        return offered.flat();
    };
    const offered = await offer();
    const other = principal.device.reference(
        Scope.universe.id,
        Identifier.create("device", repository.environment),
    );
    const rows = await served.store.database.select().from(distribution.table);
    const refused = await refusal(
        served.as(other).client(updatePackage).distribution.findMany({ scope: deviceId }),
    );

    // fail the daily check without a feed, which leaves the staged release as it is
    await repository.listener.stop(true);
    await repository.simulation.sleep(25 * 60 * 60_000);
    const [failing] = await served.store.database.select().from(distribution.table);
    const messages = new Set(served.telemetry.take().map(({ message }) => message));
    expect({
        rows: rows.map((row) => [row.scope, row.installed, row.staged, row.status]),
        offered,
        refused,
        failing: [
            failing?.status,
            failing?.staged,
            failing !== undefined && Distribution.failure(failing) !== undefined,
        ],
        messages: [...messages],
        stillOffered: await offer(),
    }).toEqual({
        rows: [[deviceId, "2026.9.0", "2026.9.1", "staged"]],
        offered: ["distribution.restartToUpdate"],
        refused: ["NOT_FOUND", "SCOPE_NOT_FOUND", `scope '${deviceId}' not found`],
        failing: ["staged", "2026.9.1", true],
        messages: [
            `could not verify metadata: fetch failed: nothing serves ${repository.options.repository.origin}`,
        ],
        stillOffered: ["distribution.restartToUpdate"],
    });
});

test("stage a release that takes longer than a request", async () => {
    // follow a feed whose every answer takes twenty seconds
    await using repository = await TestUpdate.open(
        fixture,
        rootKeys,
        "2026.9.1",
        TestUpdate.world(),
    );
    const { simulation } = repository;
    const { environment } = repository;
    const { clock, network, telemetry } = environment;
    const home = await environment.files.makeTemporaryDirectory("destack-distribution-");
    onTestFinished(() => environment.files.remove(home, { recursive: true }));
    const slow = {
        ...network,
        fetch: async (request: Request) => {
            await clock.sleep(20_000);

            return await network.fetch(request);
        },
    };
    const installed = new Install({
        home,
        repository: repository.options.repository,
        root: ReleaseRepository.encode(repository.root).toString(),
        running: new Release("2026.9.0", repository.target),
        executable: join(home, "bin", "destack"),
        applications: join(home, "Applications"),
        profile: new Profile("release"),
        environment: { ...environment, network: slow },
    });
    const deviceId = Identifier.create("device", environment);
    const device = principal.device.reference(Scope.universe.id, deviceId);
    const host = { distribution: installed, activate: () => {} };
    await using served = await TestObjectStore.open({
        packages: [serveUpdate(host)],
        scope: device,
        visibility: "private",
        simulation,
    });
    const read = async () => {
        const [row] = await served.store.database.select().from(distribution.table);

        return row;
    };

    // let the controller find it by itself
    const start = clock.now();
    await DistributionHost.record(served.store, deviceId, host);
    await simulation.sleep(10 * 60_000);
    const daily = await read();

    // ask for another check within a request's deadline, which the check outlives
    const { id } = present(daily, "the recorded distribution");
    const context = Deadline.set(
        telemetry.context.active(),
        Deadline.after(REQUEST_TIMEOUT_MILLISECONDS, clock),
    );
    const asked = await telemetry.context.with(context, () =>
        served.as(device).client(updatePackage).distribution.stage({ deviceId, id }),
    );
    const answered = clock.now() - start - 10 * 60_000;
    await simulation.sleep(10 * 60_000);
    const later = await read();

    expect({
        daily: [daily?.status, daily?.staged, daily?.conditions[STAGED_CONDITION]?.status],
        asked: [asked.checkStartedAt !== null, answered < 1000],
        later: [later?.status, later?.staged, later?.conditions[STAGED_CONDITION]?.status],
    }).toEqual({
        daily: ["staged", "2026.9.1", "true"],
        asked: [true, true],
        later: ["staged", "2026.9.1", "true"],
    });
});

test("wait longer after each failed try, until a person asks", async () => {
    // follow a feed that answers nothing but refusals
    const simulation = TestUpdate.world();
    const environment = simulation.environment("device");
    const { files } = environment;
    let requests = 0;
    const refusing = simulation.environment("feed").server.http({
        hostname: "127.0.0.1",
        fetch: () => {
            requests += 1;

            return new Response(null, { status: 503 });
        },
    });
    onTestFinished(() => refusing.stop(true));
    const home = await files.makeTemporaryDirectory("destack-distribution-");
    onTestFinished(() => files.remove(home, { recursive: true, force: true }));
    await using fixtures = await TestUpdate.create(home, rootKeys, simulation);
    const installed = new Install({
        home,
        repository: refusing.url,
        root: ReleaseRepository.encode(fixtures.root).toString(),
        running: new Release("2026.9.0", fixtures.target),
        executable: join(home, "bin", "destack"),
        applications: join(home, "Applications"),
        profile: new Profile("release"),
        environment,
    });
    const deviceId = Identifier.create("device", environment);
    const device = principal.device.reference(Scope.universe.id, deviceId);
    const host = { distribution: installed, activate: () => {} };
    await using served = await TestObjectStore.open({
        packages: [serveUpdate(host)],
        scope: device,
        visibility: "private",
        simulation,
    });
    await DistributionHost.record(served.store, deviceId, host);

    // count the tries of an hour, then ask in the middle of a wait
    await simulation.sleep(60 * 60_000);
    const hour = requests;
    await simulation.sleep(60_000);
    const before = requests;
    const [row] = await served.store.database.select().from(distribution.table);
    const recorded = present(row, "the recorded distribution");
    await served.as(device).client(updatePackage).distribution.stage({ deviceId, id: recorded.id });
    await simulation.sleep(1000);
    served.telemetry.take();

    expect({
        isPaced: hour < 60,
        isRunning: recorded.checkStartedAt !== null,
        isAsked: requests > before,
    }).toEqual({
        isPaced: true,
        isRunning: true,
        isAsked: true,
    });
    expect(hour).toBeGreaterThan(5);
});
