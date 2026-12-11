import { afterEach } from "@destack/test";

/** The warnings and errors the running test logged. */
const logged: string[] = [];

// keep each warning and error with where it was logged, printing it as before
for (const level of ["warn", "error"] as const) {
    const log = console[level];
    console[level] = (...values: unknown[]) => {
        const text = values.map(String).join(" ");
        logged.push(`${text}\nlogged ${new Error("here").stack ?? ""}`);
        log.apply(console, values);
    };
}

// fail a test that logged a warning or error, which a test expecting one spies on instead
afterEach(() => {
    const lines = logged.splice(0);
    if (lines.length > 0) {
        throw new Error(`the test logged ${lines.length} warnings or errors:\n${lines.join("\n")}`);
    }
});
