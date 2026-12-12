import { expect, onTestFinished, test } from "@destack/test";
import { frame, render } from "../test/dom.ts";
import { renderOnServer } from "../test/hydration.ts";
import { EmailForm } from "./script.fixture.tsx";

/** The server's HTML of the fixtures: the hydration scripts and the email form. */
const { Head: script = "", EmailForm: html = "" } = await renderOnServer(
    "src/document/script.fixture.tsx",
);

test("defer a submit before hydration, then submit what was typed once hydrated", async () => {
    // run the head's scripts
    const head = document.createElement("template");
    head.innerHTML = script;
    for (const each of head.content.querySelectorAll("script")) {
        // oxlint-disable-next-line typescript/no-implied-eval, typescript/no-unsafe-call -- happy-dom runs no scripts
        new Function(each.textContent)();
    }

    // type and submit before hydration
    const container = document.createElement("div");
    container.innerHTML = html;
    document.body.append(container);
    const form = container.querySelector("form");
    const input = container.querySelector("input");
    if (input !== null) {
        input.value = "ada@destack.test";
        input.dispatchEvent(new InputEvent("input", { bubbles: true }));
    }
    const early = new SubmitEvent("submit", { bubbles: true, cancelable: true });
    form?.dispatchEvent(early);
    onTestFinished(() => void Reflect.deleteProperty(globalThis, "_$HY"));

    // hydrate it, then run the next frame, which submits the deferred form
    const submitted: string[] = [];
    render(() => <EmailForm onSubmit={(email) => submitted.push(email)} />, {
        container,
        hydrate: true,
    });
    const before = [...submitted];
    await frame();

    // expect the typed email after hydration
    expect({
        isDeferred: early.defaultPrevented,
        before,
        shown: input?.value,
        submitted,
    }).toEqual({
        isDeferred: true,
        before: [],
        shown: "ada@destack.test",
        submitted: ["ada@destack.test"],
    });
});
