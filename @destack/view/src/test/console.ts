import { afterEach } from "@destack/test";
import { OBSERVE } from "solid-js";

/** The warnings and errors the running test logged. */
const logged: string[] = [];

// record each warning and error with its stack, and print it as before
for (const level of ["warn", "error"] as const) {
    const log = console[level];
    console[level] = (...values: unknown[]) => {
        const text = values.map(String).join(" ");
        logged.push(`${text}\nlogged ${new Error("here").stack ?? ""}`);
        log.apply(console, values);
    };
}

// record each error Solid finds with the stack that met it, as a site that throws one may see it caught,
//  leaving server rendering's to the stream that reports them
OBSERVE?.diagnostics.subscribe((event) => {
    if (event.severity === "error" && event.kind !== "ssr") {
        logged.push(`${event.code}: ${event.message}\nmet ${new Error("here").stack ?? ""}`);
    }
});

// fail a test that logs a warning or error, unless it spies on the console
afterEach(() => {
    const lines = logged.splice(0);
    if (lines.length > 0) {
        throw new Error(`the test logged ${lines.length} warnings or errors:\n${lines.join("\n")}`);
    }
});
