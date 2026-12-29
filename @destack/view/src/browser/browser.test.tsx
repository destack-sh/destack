import { principal } from "@destack/access";
import { BrowserSimulation } from "@destack/environment/browser/simulation";
import { t } from "@destack/locale";
import { schema } from "@destack/schema";
import { Scope } from "@destack/sync";
import { expect, onTestFinished, test, vi } from "@destack/test";
import { testSimulation } from "@destack/test/world";
import { defineView } from "../declare/view.ts";
import { ViewModule } from "../page/context.ts";
import { testMount } from "../test/frame.ts";
import { mount } from "./browser.ts";
import { PageDevice } from "./device.ts";

/** A logs export, read down to each record's event name. */
const LogsExport = schema.looseObject({
    resourceLogs: schema.array(
        schema.looseObject({
            scopeLogs: schema.array(
                schema.looseObject({
                    logRecords: schema.array(schema.looseObject({ eventName: schema.string() })),
                }),
            ),
        }),
    ),
});

/** List the events of a logs export. */
function eventsOf(body: unknown): string[] {
    return LogsExport.parse(body).resourceLogs.flatMap(({ scopeLogs }) =>
        scopeLogs.flatMap(({ logRecords }) => logRecords.map(({ eventName }) => eventName)),
    );
}

test("send a leaving page's records to its origin", async () => {
    // record the logs the origin receives
    const simulation = testSimulation({ start: Math.ceil(performance.timeOrigin) });
    onTestFinished(() => simulation[Symbol.asyncDispose]());
    const browser = new BrowserSimulation(simulation).environment("page");
    const received: string[][] = [];
    const network = {
        ...browser.network,
        fetch: async (request: Request) => {
            if (request.url.endsWith("/v1/logs")) {
                received.push(eventsOf(await request.json()));
            }

            return Response.json({});
        },
    };
    const environment = { ...browser, network };

    // read whether each request outlives the page
    const requests = vi.spyOn(globalThis, "Request");
    onTestFinished(() => requests.mockRestore());

    // mount a visitor's page whose device never answers
    const context = {
        ...testMount(null).context,
        user: principal.anonymous.reference(Scope.universe.id, "anonymous"),
    };
    const worker = new URL("https://app.test/worker.js");
    simulation.workers.define(worker, () => undefined);
    const authorization = { root: "https://app.test", session: null };
    const device = PageDevice.start(
        worker,
        context,
        authorization,
        Promise.resolve(undefined),
        environment,
    );
    const view = defineView({
        name: "main",
        title: t`Main`,
        component: async () => ({ default: () => <main>Notes</main> }),
    });
    const module = new ViewModule(view, { package: null, actions: [], icons: [] }, worker);
    mount(module, device, environment).catch(reportError);
    await simulation.sleep(100);

    // leave it, as a browser tells its listeners and its window
    const before = received.length;
    browser.display.leave();
    window.dispatchEvent(new Event("pagehide"));
    await simulation.sleep(100);
    const sent = requests.mock.calls.filter(
        ([url]) => typeof url === "string" && url.endsWith("/v1/logs"),
    );

    // expect every record to reach the origin as the page leaves, the session's end last
    expect({
        before,
        received,
        isKeepalive: sent.map(([, options]) => options?.keepalive),
    }).toEqual({
        before: 0,
        received: [
            ["session.start", "destack.device.persisted", "destack.view.visited", "session.end"],
        ],
        isKeepalive: [true],
    });
});
