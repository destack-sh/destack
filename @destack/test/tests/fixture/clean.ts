import { inject, onTestFinished, testOn } from "../../src/index.ts";

// run against one database
inject.provide({ targets: { database: "sqlite" } });

testOn("sqlite")("open something", () => {
    onTestFinished(() => {
        throw new Error("closed");
    });
});
