import { expect, test } from "@destack/test";
import { installHydration, render } from "../test/dom.ts";
import { renderOnServer } from "../test/hydration.ts";
import { EmailForm } from "./script.fixture.tsx";

/** The server's HTML of the fixtures: the hydration scripts and the email form. */
const { Head: script = "", EmailForm: html = "" } = await renderOnServer(
    "src/document/script.fixture.tsx",
);

test("defer a submit before hydration, then submit once hydrated", async () => {
    // run the head's scripts once, as the document does before the page loads
    const head = document.createElement("template");
    head.innerHTML = script;
    for (const each of head.content.querySelectorAll("script")) {
        // oxlint-disable-next-line typescript/no-implied-eval, typescript/no-unsafe-call -- happy-dom runs no scripts
        new Function(each.textContent)();
    }

    // submit the server's form before the page hydrates
    const container = document.createElement("div");
    container.innerHTML = html;
    document.body.append(container);
    const uninstall = installHydration(container);
    const form = container.querySelector("form");
    const early = new SubmitEvent("submit", { bubbles: true, cancelable: true });
    form?.dispatchEvent(early);
    uninstall();

    // hydrate it, then wait for the deferred submit, which runs at the next frame
    let submitted = 0;
    render(() => <EmailForm onSubmit={() => void (submitted += 1)} />, {
        container,
        hydrate: true,
    });
    const before = submitted;
    await expect.poll(() => submitted).toBe(1);

    // expect the native submit deferred, and the form's handler to run once it hydrated
    expect({ isDeferred: early.defaultPrevented, before, submitted }).toEqual({
        isDeferred: true,
        before: 0,
        submitted: 1,
    });
});
