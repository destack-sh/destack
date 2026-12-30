import { schema } from "@destack/schema";
import { expect, test } from "@destack/test";
import { testHost } from "@destack/test/host";
import type { Environment } from "@destack/environment";
import { MachineRunner } from "../machine/runner.ts";
import { Computer } from "./computer.ts";

/** Build a host environment with given environment variables. */
function hostWith(variables: Readonly<Record<string, string>>): Environment<"process" | "host"> {
    const base = testHost();
    const merged: Readonly<Record<string, string | undefined>> = {
        DESTACK_PROFILE: "release",
        DESTACK_DIRECTORY: "/tmp/destack-test",
        DESTACK_DISTRIBUTION: "/tmp/destack-dist",
        DESTACK_UNIVERSE_ORIGIN: "https://universe.test",
        ...variables,
    };
    const process = new Proxy(base.process, {
        get: (target, property): unknown =>
            property === "variables" ? merged : Reflect.get(target, property, target),
    });

    return new Proxy(base, {
        get: (target, property): unknown =>
            property === "process" ? process : Reflect.get(target, property, target),
    });
}

test("configure self-hosted database URL, roles, and public endpoint", () => {
    // configure a headless server with Postgres, public endpoint, and deduplicated roles
    const server = Computer.configure(
        hostWith({
            DESTACK_DATABASE_URL: "postgres://postgres@127.0.0.1:5432/destack",
            DESTACK_ENDPOINT: "https://eu.example.com",
            DESTACK_ROLES: "host, runner, host",
        }),
    );

    // configure a runner-only machine using the default region tunnel and SQLite files
    const runner = Computer.configure(hostWith({ DESTACK_ROLES: "runner" }));

    expect([
        {
            databases: server.databases instanceof URL ? server.databases.href : server.databases,
            endpoint: server.endpoint,
            isPublicOnly: server.isPublicOnly,
            relay: server.relay,
            roles: server.roles,
        },
        {
            databases: runner.databases,
            endpoint: runner.endpoint,
            isPublicOnly: runner.isPublicOnly,
            relay: runner.relay,
            roles: runner.roles,
        },
    ]).toEqual([
        {
            databases: "postgres://postgres@127.0.0.1:5432/destack",
            endpoint: "https://eu.example.com",
            isPublicOnly: false,
            relay: undefined,
            roles: ["host", "runner"],
        },
        {
            databases: "files",
            endpoint: undefined,
            isPublicOnly: false,
            relay: { kind: "region" },
            roles: ["runner"],
        },
    ]);
});

test("refuse invalid DESTACK_DATABASE_URL, DESTACK_ENDPOINT, and DESTACK_ROLES", () => {
    // refuse non-URL database and endpoint values, empty roles, and unknown roles
    expect(() => Computer.configure(hostWith({ DESTACK_DATABASE_URL: "not-a-url" }))).toThrow(
        "DESTACK_DATABASE_URL is not a URL: 'not-a-url'",
    );
    expect(() => Computer.configure(hostWith({ DESTACK_ENDPOINT: "not-a-url" }))).toThrow(
        "DESTACK_ENDPOINT is not a URL: 'not-a-url'",
    );
    expect(() => Computer.configure(hostWith({ DESTACK_ROLES: " , " }))).toThrow(
        "DESTACK_ROLES is empty: ' , '",
    );
    expect(() => Computer.configure(hostWith({ DESTACK_ROLES: "host,bogus" }))).toThrow(
        "DESTACK_ROLES has an invalid role: 'bogus'",
    );
});

test("skip runner shapes when no jobs are registered", () => {
    // build shapes without and with space jobs
    const machineId = schema
        .identifier("machine")
        .parse("machine-01996ab0-0000-7000-8000-000000000011");
    const empty = MachineRunner.shapes(machineId, false);
    const withJobs = MachineRunner.shapes(machineId, true);

    expect([empty.length, withJobs.length]).toEqual([0, 2]);
});
