import { expect, test } from "@destack/test";
import type * as web from "@solidjs/web";
import { action, createMemo, createOptimistic, createSignal, flush, Show } from "solid-js";
import { render, wait } from "../test/index.ts";
import { ShellContext } from "../frame/shell.tsx";
import { ViewBoundary } from "../page/mount.ts";
import { frameShell } from "../test/shell.ts";
import { Loading } from "./loading.ts";

/** Render a text once it arrives. */
function Child(properties: { readonly of: Promise<string> }): web.JSX.Element {
    const text = createMemo(async () => await properties.of);

    return <i>{text()}</i>;
}

test("show the app with its own content even when a background load never answers", async () => {
    // draw the view's own content beside a background load that never answers
    const { shell, contents } = await frameShell("/");
    const endless = new Promise<string>(() => {});
    render(() => (
        <ShellContext value={shell}>
            <ViewBoundary>
                <b>Calendar</b>
                <Loading fallback="Loading">
                    <Child of={endless} />
                </Loading>
            </ViewBoundary>
        </ShellContext>
    ));
    flush();

    // end the first render and confirm the page shows immediately
    shell.endLoading();
    await expect.poll(() => contents).toEqual(["CalendarLoading"]);
});

test("hold the app until its own content arrives", async () => {
    // draw a view whose own content is late
    const { shell, contents } = await frameShell("/");
    const answer = Promise.withResolvers<string>();
    const later = Promise.withResolvers<string>();
    const view = (text: Promise<string>) => () => (
        <ShellContext value={shell}>
            <ViewBoundary>
                <Child of={text} />
            </ViewBoundary>
        </ShellContext>
    );
    render(view(answer.promise));
    flush();

    // end the first render while the view's own content is still pending, then answer
    shell.endLoading();
    await wait(0);
    const before = [...contents];
    answer.resolve("Groceries");
    await expect.poll(() => contents).toEqual(["Groceries"]);
    expect(before).toEqual([]);

    // load another view later without notifying first content again
    render(view(later.promise));
    flush();
    later.resolve(" and wine");
    await expect.poll(() => document.body.textContent).toBe("Groceries and wine");
    expect(contents).toEqual(["Groceries"]);
});

test("remove a loading part", async () => {
    // load a part after another one that waits for the same answer
    const answer = Promise.withResolvers<string>();
    const [count, setCount] = createSignal(0);
    const [isOpen, setOpen] = createSignal(true);
    const Page = () => {
        const read = createMemo(async () => (count() === 0 ? "" : await answer.promise));
        const isReady = createMemo(() => read() !== undefined);

        return (
            <>
                <p>{`Count ${count()}`}</p>
                <Loading fallback={null}>
                    <Show when={isReady()}>
                        <b>Ready</b>
                    </Show>
                    <Show when={count() > 0 && isOpen()}>
                        <Child of={answer.promise} />
                    </Show>
                </Loading>
            </>
        );
    };
    const { container } = render(() => <Page />);
    await expect.poll(() => container.textContent).toBe("Count 0Ready");
    setCount(1);
    await wait(0);

    // remove the part while it loads, then answer
    setOpen(false);
    await wait(0);
    const before = container.textContent;
    answer.resolve("Groceries");
    await expect.poll(() => container.textContent).toBe("Count 1Ready");
    expect(before).toBe("Count 0Ready");
});

test("load after an optimistic write", async () => {
    // load a part during a write
    const written = Promise.withResolvers<void>();
    const endless = new Promise<string>(() => {});
    const [isWritten, setWritten] = createOptimistic(false);
    const write = action(function* () {
        setWritten(true);
        yield written.promise;
    });
    const part = (fallback: string) => (
        <Loading fallback={fallback}>
            <Child of={endless} />
        </Loading>
    );
    const first = render(() => <Show when={isWritten()}>{part("Upload")}</Show>);
    const writing = write();
    await expect.poll(() => first.container.textContent).toBe("Upload");

    // remove it before the write ends
    first.unmount();
    await wait(0);
    written.resolve();
    await writing;
    await wait(0);

    // load another part
    const next = render(() => part("Loading"));
    await wait(0);
    expect(next.container.innerHTML).toBe(
        '<span data-slot="loading" aria-busy="true" style="display: contents;">Loading</span>',
    );
});
