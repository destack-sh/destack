import { expect, test } from "@destack/test";
import type * as web from "@solidjs/web";
import { createMemo, createSignal, flush } from "solid-js";
import { render, wait } from "../test/index.ts";
import { ShellContext } from "../frame/shell.tsx";
import { frameShell } from "../test/shell.ts";
import { For } from "./flow.ts";
import { Loading, LOADING_DELAY } from "./loading.ts";

/** Render a part of a page once it arrives. */
function Part(properties: { readonly name: string; readonly page: string }): web.JSX.Element {
    const text = createMemo(
        async () => await Promise.resolve(`${properties.name} ${properties.page}`),
    );

    return <b>{text()}</b>;
}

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

/** Read the text of a line with a loading name. */
function openLine(name: Promise<string>): () => string | null {
    const { container } = render(() => (
        <Loading fallback="Loading">
            <p>Created by </p>
            <Loading fallback="…" delay={LOADING_DELAY}>
                <Child of={name} />
            </Loading>
        </Loading>
    ));
    flush();

    return () => container.textContent;
}

test("load what is around until the children come or the delay ends", async () => {
    // answer one name within the delay, the other after it
    const [early, late] = [Promise.withResolvers<string>(), Promise.withResolvers<string>()];
    const [soon, slow] = [openLine(early.promise), openLine(late.promise)];
    expect([soon(), slow()]).toEqual(["Loading", "Loading"]);
    early.resolve("Ada");
    await expect.poll(soon).toBe("Created by Ada");
    expect(slow()).toBe("Loading");
    await wait(LOADING_DELAY);
    await expect.poll(slow).toBe("Created by …");
    late.resolve("Ada");
    await expect.poll(slow).toBe("Created by Ada");
});

test("show the next page's parts once they come, without the rest of the delay", async () => {
    // show a page whose parts load in boundaries of their own
    const [page, setPage] = createSignal("one");
    const Route = () => {
        const read = createMemo(async () => await Promise.resolve(`${page()}: `));

        return <i>{read()}</i>;
    };
    const { container } = render(() => (
        <Loading fallback="Loading">
            <p>
                <Route />
                <Loading on={page()} fallback="…" delay={LOADING_DELAY}>
                    <Part name="title" page={page()} />
                    <For each={[page()]}>
                        {(of) => (
                            <Loading fallback="…" delay={LOADING_DELAY}>
                                <Part name="tags" page={of} />
                            </Loading>
                        )}
                    </For>
                </Loading>
            </p>
        </Loading>
    ));
    await expect.poll(() => container.textContent).toBe("one: title onetags one");

    // show the next page without moving the clock
    setPage("two");
    await expect.poll(() => container.textContent).toBe("two: title twotags two");
});
