#!/usr/bin/env node

import { parseArgs } from "node:util";
import { unstable_startWorker } from "wrangler";

// NOTE #Architecture: runs on Node, since wrangler cannot forward requests under Bun's fetch

/** Start a Worker as `wrangler dev --local` does without watching its files. */
async function main(): Promise<void> {
    // read the configuration, persistence and registry directories, and ports
    const { values } = parseArgs({
        options: {
            config: { type: "string" },
            "persist-to": { type: "string" },
            registry: { type: "string" },
            ip: { type: "string" },
            port: { type: "string" },
            "inspector-port": { type: "string" },
        },
        strict: true,
    });

    // start the Worker locally with its assets unwatched, since the stage restarts it on each release
    await unstable_startWorker({
        config: values.config,
        dev: {
            remote: false,
            server: { hostname: values.ip, port: Number(values.port) },
            inspector: { port: Number(values["inspector-port"]) },
            persist: values["persist-to"],
            registry: values.registry,
            watch: false,
        },
    });
}

await main();
