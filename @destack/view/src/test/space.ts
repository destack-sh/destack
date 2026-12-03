import { fileURLToPath } from "node:url";
import { UniverseOrigin } from "@destack/account/address";
import { Issuer } from "@destack/account/client";
import { LocalTransport } from "@destack/mail/local";
import type { Fetch } from "@destack/object";
import { Bookmark } from "@destack/object/client";
import type { TestProject } from "@destack/test";
import { testHost } from "@destack/test/host";
import { SHOW_VARIABLE, SPACE_VARIABLE } from "@destack/test/plan";
import { type APIRequestContext, chromium } from "playwright";
import { rolldown } from "rolldown";
import { ScenarioSpace } from "../scenario/index.ts";

/** Start Chromium, sign the run's person in once by a mailed code, and bundle the page's screen. */
export default async function setup(project: TestProject): Promise<() => Promise<void>> {
    // read the space and the person the run plays as
    const host = testHost();
    const space = ScenarioSpace.parse(JSON.parse(host.process.variables[SPACE_VARIABLE] ?? "null"));

    // bundle the script every page runs first, which exposes its screen
    const bundle = await rolldown({
        input: fileURLToPath(new URL("inject.ts", import.meta.url)),
        platform: "browser",
    });
    const { output } = await bundle.generate({ format: "iife", codeSplitting: false });
    const [chunk] = output;

    // launch the Chromium every scenario of the run connects to, the installed Chrome when the run shows its pages
    const started = new AsyncDisposableStack();
    const isShowing = host.process.variables[SHOW_VARIABLE] === "1";
    const browser = await chromium.launchServer(
        isShowing ? { headless: false, channel: "chrome" } : { headless: true },
    );
    started.defer(async () => browser.close());

    // sign the person in at the issuer by the next code the universe mails them, in the browser's session
    const mail = LocalTransport.file(space.mail, host.files);
    const before = (await mail.codes()).filter((code) => code.email === space.email).length;
    const connected = await chromium.connect(browser.wsEndpoint());
    const context = await connected.newContext();
    const issuer = new Issuer(
        UniverseOrigin.issuer(space.universe),
        sendFrom(context.request, new URL(space.universe).origin),
        host,
        new Bookmark(),
    );
    await issuer.sendCode(space.email);
    const code = await mail.code(space.email, before, host.clock);
    await issuer.signIn({ email: space.email, code });
    const storage = await context.storageState();
    await connected.close();

    // give each scenario the Chromium, the script and the signed-in session
    project.provide("host", {
        kind: "space",
        ...space,
        endpoint: browser.wsEndpoint(),
        script: chunk.code,
        storage,
    });

    return async () => started.disposeAsync();
}

/** Send requests through a browser context, keeping its cookies, from a page's origin. */
function sendFrom(request: APIRequestContext, origin: string): Fetch {
    return async (sent) => {
        // send it with the origin a page of the universe sends
        const headers = { ...Object.fromEntries(sent.headers), origin };
        const body = sent.body === null ? undefined : Buffer.from(await sent.arrayBuffer());
        const answered = await request.fetch(sent.url, {
            method: sent.method,
            headers,
            data: body,
        });

        // answer as fetch does, with no body for no content
        const status = answered.status();

        return new Response(status === 204 ? null : new Uint8Array(await answered.body()), {
            status,
            headers: answered.headers(),
        });
    };
}
