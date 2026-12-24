import { principal } from "@destack/access";
import { BrowserSimulation } from "@destack/environment/browser/simulation";
import { schema } from "@destack/schema";
import { Scope } from "@destack/sync";
import { expect, onTestFinished, test } from "@destack/test";
import { testSimulation } from "@destack/test/world";
import { testMount } from "../test/frame.ts";
import { PageDevice } from "./device.ts";

test("share a device with the views of its person alone", async () => {
    // start the device of a person's page
    const simulation = testSimulation();
    onTestFinished(() => simulation[Symbol.asyncDispose]());
    const { context } = testMount(null);
    const device = PageDevice.start(
        new URL("https://home.example.test/worker.js"),
        context,
        { root: "https://home.example.test", session: null },
        Promise.resolve(undefined),
        new BrowserSimulation(simulation).environment("page"),
    );
    onTestFinished(() => device.close());

    // ask for a view of the same person in another installation, then of another person
    const installation = {
        id: schema
            .identifier("installation")
            .parse("installation-01996ab0-0000-7000-8000-00000000f010"),
        name: "tasks",
    };
    const user = principal.user.reference(
        Scope.universe.id,
        "user-01996ab0-0000-7000-8000-000000000002",
    );

    expect([
        device.sharesUser({ ...context, installation }),
        device.sharesUser({ ...context, user }),
    ]).toEqual([true, false]);
});
