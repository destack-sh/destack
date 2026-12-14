import { expect, test } from "@destack/test";
import { Machine } from "./machine.ts";

test("select standing machines by name, role, runtime, and labels", () => {
    // build a fleet with mixed roles, statuses, runtimes, and labels
    const fleet = [
        {
            name: "mac-mini",
            status: "enabled" as const,
            deletedAt: null,
            roles: ["runner" as const],
            runtimes: ["bun" as const],
            labels: { gpu: "true", home: "office" },
        },
        {
            name: "hetzner-1",
            status: "enabled" as const,
            deletedAt: null,
            roles: ["host" as const, "runner" as const],
            runtimes: ["bun" as const],
            labels: { provider: "hetzner", region: "eu" },
        },
        {
            name: "cf-eu",
            status: "enabled" as const,
            deletedAt: null,
            roles: ["host" as const],
            runtimes: ["workerd" as const],
            labels: { provider: "cloudflare" },
        },
        {
            name: "draining-box",
            status: "draining" as const,
            deletedAt: null,
            roles: ["runner" as const],
            runtimes: ["bun" as const],
            labels: { gpu: "true" },
        },
        {
            name: "deleted-box",
            status: "enabled" as const,
            deletedAt: 1000,
            roles: ["runner" as const],
            runtimes: ["bun" as const],
            labels: { gpu: "true" },
        },
    ];

    // select by default role, host role, name, runtime, and labels
    const runners = Machine.select(fleet).map((row) => row.name);
    const hosts = Machine.select(fleet, { role: "host" }).map((row) => row.name);
    const gpuRunners = Machine.select(fleet, { labels: { gpu: "true" } }).map((row) => row.name);
    const named = Machine.select(fleet, { name: "mac-mini" }).map((row) => row.name);
    const workerdHosts = Machine.select(fleet, { role: "host", runtime: "workerd" }).map(
        (row) => row.name,
    );

    expect([runners, hosts, gpuRunners, named, workerdHosts]).toEqual([
        ["hetzner-1", "mac-mini"],
        ["cf-eu", "hetzner-1"],
        ["mac-mini"],
        ["mac-mini"],
        ["cf-eu"],
    ]);
});
