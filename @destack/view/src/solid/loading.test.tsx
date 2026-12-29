import { expect, test } from "@destack/test";
import type * as web from "@solidjs/web";
import { createMemo, flush } from "solid-js";
import { render, wait } from "../test/index.ts";
import { ShellContext } from "../frame/shell.tsx";
import { frameShell } from "../test/shell.ts";
import { Reveal } from "./flow.ts";
import { Loading } from "./loading.ts";

/** Render a text once it arrives. */
function Child(properties: { readonly of: Promise<string> }): web.JSX.Element {
    const text = createMemo(async () => await properties.of);

    return <i>{text()}</i>;
}

test("show the app once each boundary with a fallback has its children", async () => {
    // draw a list and an endless decoration
    const { shell, contents } = await frameShell("/");
    const answer = Promise.withResolvers<string>();
    const later = Promise.withResolvers<string>();
    const endless = new Promise<string>(() => {});
    const line = (text: Promise<string>, fallback: string | null) => () => (
        <ShellContext value={shell}>
            <Loading fallback={fallback}>
                <Child of={text} />
            </Loading>
        </ShellContext>
    );
    render(line(answer.promise, "Loading"));
    render(line(endless, null));
    flush();

    // end the first render, then answer
    shell.endLoading();
    await wait(0);
    const before = [...contents];
    answer.resolve("Groceries");
    await expect.poll(() => contents).toEqual(["Groceries"]);
    expect(before).toEqual([]);

    // load another part
    render(line(later.promise, "Loading"));
    flush();
    later.resolve(" and wine");
    await expect.poll(() => document.body.textContent).toBe("Groceries and wine");
    expect(contents).toEqual(["Groceries"]);
});

test("show what follows a decoration in an order while the decoration loads", () => {
    // order an endless decoration and an endless part, each before a text
    const endless = new Promise<string>(() => {});
    render(() => (
        <Reveal collapsed>
            <Loading fallback={null}>
                <Child of={endless} />
            </Loading>
            <Loading fallback="Loading a title">Title</Loading>
            <Loading fallback="Loading comments">
                <Child of={endless} />
            </Loading>
            <Loading fallback="Loading links">Links</Loading>
        </Reveal>
    ));
    flush();

    // show the title, and nothing behind the part that loads
    expect(document.body.textContent).toBe("TitleLoading comments");
});
