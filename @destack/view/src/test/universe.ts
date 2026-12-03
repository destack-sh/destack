import { fileURLToPath } from "node:url";
import { UniverseOrigin } from "@destack/account/address";
import { CODE_PATH, CODE_SIGN_IN_PATH } from "@destack/account/authentication";
import { Outbox } from "@destack/mail/outbox";
import type { TestProject } from "@destack/test";
import { testHost } from "@destack/test/host";
import { REALITY_VARIABLE, SHOW_VARIABLE } from "@destack/test/plan";
import { chromium } from "playwright";
import { rolldown } from "rolldown";
import { Reality } from "../scenario/index.ts";

/** Start Chromium, sign the run's person in once by a mailed code, and bundle the page's screen. */
export default async function setup(project: TestProject): Promise<() => Promise<void>> {
    // read the universe, space and person the run plays in
    const host = testHost();
    const reality = Reality.parse(JSON.parse(host.process.variables[REALITY_VARIABLE] ?? "null"));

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

    // sign the person in by the next code the universe mails them, keeping the session's cookies
    const outbox = Outbox.file(reality.outbox, host.files);
    const before = (await outbox.codes()).filter((code) => code.email === reality.email).length;
    const connected = await chromium.connect(browser.wsEndpoint());
    const context = await connected.newContext();
    const issuer = UniverseOrigin.issuer(reality.universe);
    const headers = { origin: new URL(reality.universe).origin };
    await requireOk(
        await context.request.post(`${issuer}${CODE_PATH}`, {
            headers,
            data: { email: reality.email, type: "sign-in" },
        }),
    );
    const otp = await outbox.code(reality.email, before, host.clock);
    await requireOk(
        await context.request.post(`${issuer}${CODE_SIGN_IN_PATH}`, {
            headers,
            data: { email: reality.email, otp },
        }),
    );
    const storage = await context.storageState();
    await connected.close();

    // give each scenario the Chromium, the script and the signed-in session
    project.provide("reality", {
        ...reality,
        endpoint: browser.wsEndpoint(),
        script: chunk.code,
        storage,
    });

    return async () => started.disposeAsync();
}

/** Refuse an answer of the issuer that is not a success, with its body. */
async function requireOk(response: {
    readonly ok: () => boolean;
    readonly url: () => string;
    readonly status: () => number;
    readonly text: () => Promise<string>;
}): Promise<void> {
    if (!response.ok()) {
        const status = String(response.status());
        const body = await response.text();
        throw new Error(`the issuer answered '${status}' at '${response.url()}': '${body}'`);
    }
}
