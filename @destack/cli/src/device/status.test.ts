import { expect, test } from "@destack/test";
import type { Terminal } from "../terminal/index.ts";
import { renderStatus } from "./status.ts";

/** Plain terminal stub that returns text unstyled. */
const PLAIN: Pick<Terminal, "isTerminal" | "style"> = {
    isTerminal: false,
    style: (_kind, text) => text,
};

test("render stopped, signed-out, and active status snapshots", () => {
    // render a stopped machine snapshot
    const stopped = renderStatus(
        {
            machine: { status: "stopped" },
            universe: "https://destack.app",
            directory: "/home/florian/.destack",
            account: null,
            space: null,
        },
        PLAIN,
    );

    // render a running signed-in snapshot
    const running = renderStatus(
        {
            machine: { status: "up", version: "2026.12.0" },
            universe: "https://destack.app",
            directory: "/home/florian/.destack",
            account: { name: "Florian", user: "user-1", session: "active" },
            space: "home",
        },
        PLAIN,
    );

    expect([stopped, running]).toEqual([
        [
            "machine   stopped (run `destack self start`)",
            "universe  https://destack.app",
            "home      /home/florian/.destack",
            "account   -",
            "space     -",
        ].join("\n"),
        [
            "machine   up (2026.12.0)",
            "universe  https://destack.app",
            "home      /home/florian/.destack",
            "account   Florian (active)",
            "space     home",
        ].join("\n"),
    ]);
});
