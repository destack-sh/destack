import { join } from "node:path";
import { LocalBuildStore } from "@destack/build/store";
import { connectPostgres, PostgresPool } from "@destack/db/postgres";
import { TestDatabase } from "@destack/db/test";
import { LocalKeyring } from "@destack/identity";
import { PackageMount } from "@destack/object";
import { CONNECTION_PING, CONNECTION_PONG, STORE_FORMAT } from "@destack/object/client";
import { BuildImage, BuildLayer, BuildManifest } from "@destack/package/manifest";
import { Identifier } from "@destack/schema";
import { Scope } from "@destack/sync";
import { expect, onTestFinished, test } from "@destack/test";
import { testHost } from "@destack/test/host";
import accountPackage from "@destack/account/package";
import { TestUniverse } from "../test/index.ts";
import { TEST_UNIVERSE } from "../test/universe.ts";
import { Universe } from "./index.ts";

test("answer a WebSocket at Universe.run", async () => {
    // provision an isolated PostgreSQL database and migrate the universe schema
    const host = testHost();
    const directory = await host.files.makeTemporaryDirectory("universe-run-ws-");
    onTestFinished(() => host.files.remove(directory, { recursive: true, force: true }));
    const name = `destack_run_${Identifier.create("universe", host).slice(-12)}`;
    const address = new URL(TestDatabase.address());
    address.pathname = `/${name}`;
    await TestDatabase.provision(address.href);
    onTestFinished(async () => {
        const maintenance = new URL(address.href);
        maintenance.pathname = "/postgres";
        const pool = new PostgresPool(maintenance.href, host, { connections: 1 });
        try {
            await pool.drop(name, host);
        } finally {
            await pool.end();
        }
    });
    const migrated = await connectPostgres(address.href, Universe.database, {
        environment: host,
        schema: "public",
    });
    try {
        await migrated.migrate(Universe.database.tables, { scope: Scope.universe.id });
    } finally {
        await migrated.close();
    }

    // build a temporary builtin distribution layer and run Universe.run on a free port
    await using store = await LocalBuildStore.temporary(host);
    const builds = await TestUniverse.builtins(host.crypto);
    const distribution = await Promise.all(
        builds.map(async (build) => {
            const image = await store.putImage(BuildImage.of(await store.put(build)));

            return { package: BuildManifest.package(build.manifest), image };
        }),
    );
    const layer = await BuildLayer.open(
        await store.cacheLayer(
            distribution.map((release) => release.image),
            [],
        ),
        host,
    );
    const rootKey = LocalKeyring.generate(host);
    const stopping = new AbortController();
    const listening = Promise.withResolvers<URL>();
    const running = Universe.run({
        definition: {
            regions: [
                { code: "eu", name: "Europe", relay: "http://127.0.0.1:1", countries: ["DE"] },
            ],
            platform: {
                name: "Destack",
                handle: "destack",
                regionId: "eu",
                operator: "operator@destack.test",
                reserved: [],
                transfers: {},
                clients: [],
                installations: [],
                domains: [],
                hostnames: [],
                publishers: [],
                machines: [],
            },
        },
        origin: TEST_UNIVERSE,
        database: address.href,
        rootKey,
        mail: {
            signIn: async () => {},
            security: async () => {},
        },
        providers: {},
        directory,
        report: () => {},
        distribution,
        layer,
        isPublicOnly: false,
        environment: { ...host, process: { ...host.process, parent: undefined } },
        hostname: "127.0.0.1",
        port: 0,
        signal: stopping.signal,
        ready: (url) => {
            listening.resolve(url);
        },
    });
    running.catch((error: unknown) => listening.reject(error));

    // upgrade a store WebSocket against the real listener and verify ping/pong over WS
    try {
        const bound = await listening.promise;
        const url = new URL(`${PackageMount.url(bound.href, accountPackage.id)}/store/connect`);
        url.protocol = "ws:";
        const socket = host.network.websocket(url.href, [STORE_FORMAT.protocol]);
        const frame = await new Promise<string>((resolve, reject) => {
            socket.addEventListener("open", () => socket.send(CONNECTION_PING), { once: true });
            socket.addEventListener("message", (event) => resolve(String(event.data)), {
                once: true,
            });
            socket.addEventListener(
                "close",
                (event) => reject(new Error(`websocket closed: ${event.code} '${event.reason}'`)),
                { once: true },
            );
            socket.addEventListener("error", () => reject(new Error("websocket upgrade failed")), {
                once: true,
            });
        });
        socket.close();

        expect(frame).toBe(CONNECTION_PONG);
    } finally {
        stopping.abort();
        await running;
    }
});

test("start two universe servers concurrently against one database", async () => {
    // provision one shared PostgreSQL database and migrate the universe schema
    const host = testHost();
    const directory = await host.files.makeTemporaryDirectory("destack-universe-ha-");
    onTestFinished(() => host.files.remove(directory, { recursive: true, force: true }));
    const name = `destack_ha_${Identifier.create("universe", host).slice(-12)}`;
    const address = new URL(TestDatabase.address());
    address.pathname = `/${name}`;
    await TestDatabase.provision(address.href);
    onTestFinished(async () => {
        const maintenance = new URL(address.href);
        maintenance.pathname = "/postgres";
        const pool = new PostgresPool(maintenance.href, host, { connections: 1 });
        try {
            await pool.drop(name, host);
        } finally {
            await pool.end();
        }
    });
    const migrated = await connectPostgres(address.href, Universe.database, {
        environment: host,
        schema: "public",
    });
    try {
        await migrated.migrate(Universe.database.tables, { scope: Scope.universe.id });
    } finally {
        await migrated.close();
    }

    // build a temporary builtin distribution layer shared by both universe servers
    await using store = await LocalBuildStore.temporary(host);
    const builds = await TestUniverse.builtins(host.crypto);
    const distribution = await Promise.all(
        builds.map(async (build) => {
            const image = await store.putImage(BuildImage.of(await store.put(build)));

            return { package: BuildManifest.package(build.manifest), image };
        }),
    );
    const layer = await BuildLayer.open(
        await store.cacheLayer(
            distribution.map((release) => release.image),
            [],
        ),
        host,
    );
    const rootKey = LocalKeyring.generate(host);
    const definition = {
        regions: [{ code: "eu", name: "Europe", relay: "http://127.0.0.1:1", countries: ["DE"] }],
        platform: {
            name: "Destack",
            handle: "destack",
            regionId: "eu",
            operator: "operator@destack.test",
            reserved: [],
            transfers: {},
            clients: [],
            installations: [],
            domains: [],
            hostnames: [],
            publishers: [],
            machines: [],
        },
    };
    const startServer = (subdir: string) => {
        const stopping = new AbortController();
        const listening = Promise.withResolvers<URL>();
        const running = Universe.run({
            definition,
            origin: TEST_UNIVERSE,
            database: address.href,
            rootKey,
            mail: {
                signIn: async () => {},
                security: async () => {},
            },
            providers: {},
            directory: join(directory, subdir),
            report: () => {},
            distribution,
            layer,
            isPublicOnly: false,
            environment: { ...host, process: { ...host.process, parent: undefined } },
            hostname: "127.0.0.1",
            port: 0,
            signal: stopping.signal,
            ready: (url) => {
                listening.resolve(url);
            },
        });
        running.catch((error: unknown) => listening.reject(error));

        return { stopping, listening, running };
    };

    // start two universe servers at the same time and verify both bind and answer health checks
    const first = startServer("u1");
    const second = startServer("u2");
    try {
        const [url1, url2] = await Promise.all([first.listening.promise, second.listening.promise]);
        const [health1, health2] = await Promise.all([
            host.network.fetch(new Request(new URL("/readyz", url1).href)),
            host.network.fetch(new Request(new URL("/readyz", url2).href)),
        ]);
        expect([health1.status, health2.status]).toEqual([200, 200]);
    } finally {
        first.stopping.abort();
        second.stopping.abort();
        await Promise.all([first.running, second.running]);
    }
});
