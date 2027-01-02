import { ANONYMOUS, principal } from "@destack/access";
import { BrowserSimulation } from "@destack/environment/browser/simulation";
import { ObjectError } from "@destack/object/error";
import { Digest, schema } from "@destack/schema";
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
    const device = PageDevice.of(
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

test("leave the device to a later page on another platform", async () => {
    // start the device of a page, then of a later one whose build another platform links
    const simulation = testSimulation();
    onTestFinished(() => simulation[Symbol.asyncDispose]());
    const worker = new URL("https://home.example.test/worker.js");
    simulation.workers.define(worker, (scope) => {
        const answers = ["serving", "closed"];
        scope.addEventListener("message", () => scope.postMessage({ kind: answers.shift() }));
    });
    const { context } = testMount(null);
    const environment = new BrowserSimulation(simulation).environment("browser");
    const start = (link: Digest) =>
        PageDevice.of(
            worker,
            { ...context, link },
            { root: "https://home.example.test", session: null },
            Promise.resolve(undefined),
            environment,
        );
    const earlier = start(Digest.parse("a".repeat(64)));
    onTestFinished(() => earlier.close());
    void earlier.election;
    await simulation.sleep(1);
    const later = start(Digest.parse("b".repeat(64)));
    onTestFinished(() => later.close());
    void later.election;

    // expect the earlier page to leave its device to the later one
    const name = `${context.installation.id}.${context.user.id}`;
    await expect(earlier.election.failed).rejects.toEqual(
        ObjectError.of(
            "BUILD_CONFLICT",
            `cannot lead device '${name}': a later page runs build '${"b".repeat(64)}'`,
        ),
    );
});

test("open a visitor's device", async () => {
    // record the request of each page to its worker
    const simulation = testSimulation();
    onTestFinished(() => simulation[Symbol.asyncDispose]());
    const worker = new URL("https://home.example.test/worker.js");
    const requests: unknown[] = [];
    simulation.workers.define(worker, (scope) => {
        const answers = ["serving", "closed"];
        scope.addEventListener("message", ({ data }) => requests.push(data), { once: true });
        scope.addEventListener("message", () => scope.postMessage({ kind: answers.shift() }));
    });

    // make the device of a visitor's page, then of a person's, each leading at its first use
    const early: number[] = [];
    const root = "https://home.example.test";
    const { context } = testMount(null);
    const environment = new BrowserSimulation(simulation).environment("page");
    for (const user of [ANONYMOUS, context.user]) {
        const device = PageDevice.of(
            worker,
            { ...context, user },
            { root, session: null },
            Promise.resolve(undefined),
            environment,
        );
        onTestFinished(() => device.close());
        await simulation.sleep(1);
        early.push(requests.length);
        void device.election;
        await simulation.sleep(1);
    }

    // expect each worker to start with the election
    expect(early).toEqual([0, 1]);

    // expect the space for the visitor, and the person's own scope
    const { id } = context.installation;
    const { build, link } = context;
    const installation = context.installation.name;
    const page = { root, session: null, build, installation, link };
    const common = { ...page, log: null, logLevel: "info" };
    const { space, user } = context;
    expect(requests).toEqual([
        { ...common, name: `${id}.${space}`, scope: space, caller: ANONYMOUS },
        { ...common, name: `${id}.${user.id}`, scope: user.id, caller: user },
    ]);
});
