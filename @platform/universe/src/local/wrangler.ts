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

    // require every option, which the local universe always passes
    const required = (name: keyof typeof values): string => {
        const value = values[name];
        if (value === undefined) {
            throw new Error(`option '--${name}' is missing`);
        }

        return value;
    };

    // start the Worker locally with its assets unwatched, since the local universe restarts it on each release
    await unstable_startWorker({
        config: required("config"),
        dev: {
            remote: false,
            server: { hostname: required("ip"), port: Number(required("port")) },
            inspector: { port: Number(required("inspector-port")) },
            persist: required("persist-to"),
            registry: required("registry"),
            watch: false,
        },
    });
}

await main();
