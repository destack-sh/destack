import { expect, test } from "bun:test";
import { MemoryStorageArea } from "@destack/environment/browser";
import { BrowserSimulation } from "@destack/environment/browser/simulation";
import { testSimulation } from "@destack/test/world";
import { WindowStorage } from "./window.ts";

/** Open tabs of one browser, which share its device storage and locks. */
function browser(simulation: ReturnType<typeof testSimulation>) {
    const nodes = new BrowserSimulation(simulation);
    const local = new MemoryStorageArea();
    let count = 0;

    return {
        local,
        /** Open a tab with a session, a new one by default, until it closes. */
        open: async (user = "ada", session = new MemoryStorageArea()) => {
            count += 1;
            const node = nodes.environment(`tab-${String(count)}`);
            const closing = new AbortController();
            const storage = { local, session, persist: async () => true };
            const { locks, random } = node;
            const window = await WindowStorage.open(
                user,
                { storage, locks, random },
                closing.signal,
            );

            return {
                window,
                session,
                close: async () => {
                    closing.abort();
                    await Promise.resolve();
                },
            };
        },
    };
}

/** Copy a tab's session, as a browser does for a duplicated tab. */
function copy(session: MemoryStorageArea): MemoryStorageArea {
    const copied = new MemoryStorageArea();
    copied.setItem("destack.window", session.getItem("destack.window") ?? "");

    return copied;
}

test("keep a window across a reload and a restart", async () => {
    await using simulation = testSimulation();
    const { open } = browser(simulation);

    // write, reload in the same session, then restart in a new one
    const first = await open();
    first.window.setItem("entries", "one");
    await first.close();
    const reloaded = await open("ada", first.session);
    const afterReload = reloaded.window.getItem("entries");
    reloaded.window.setItem("entries", "two");
    await reloaded.close();
    const restarted = await open();

    expect([afterReload, restarted.window.getItem("entries")]).toEqual(["one", "two"]);
});

test("start a second window empty, and never share one between tabs", async () => {
    await using simulation = testSimulation();
    const { open } = browser(simulation);
    const first = await open();
    first.window.setItem("entries", "first");

    // open a new tab and a duplicated one beside it
    const second = await open();
    const duplicate = await open("ada", copy(first.session));
    const started = [second, duplicate].map(({ window }) => window.getItem("entries"));

    // write in the duplicate, which leaves the window it copied
    duplicate.window.setItem("entries", "duplicate");
    await Promise.all([first, second, duplicate].map((tab) => tab.close()));
    const reopened = [await open("ada", first.session), await open("ada", duplicate.session)].map(
        ({ window }) => window.getItem("entries"),
    );

    expect({ started, reopened }).toEqual({
        started: [null, "first"],
        reopened: ["first", "duplicate"],
    });
});

test("tell a window the desktop opens again from a new one and from a reload", async () => {
    await using simulation = testSimulation();
    const { open } = browser(simulation);

    // open a window as the desktop does, in a new session each time the application starts
    const start = async () => {
        const session = new MemoryStorageArea();
        session.setItem("destack.window", "window-1");
        session.setItem("destack.window.opening", "again");

        return await open("ada", session);
    };
    const first = await start();
    first.window.setItem("entries", "first");
    await first.close();
    const again = await start();
    await again.close();
    const reloaded = await open("ada", again.session);

    expect([first, again, reloaded].map(({ window }) => window.isReopened)).toEqual([
        false,
        true,
        false,
    ]);
});

test("give two tabs opened at once different windows", async () => {
    await using simulation = testSimulation();
    const { open } = browser(simulation);
    const before = await open();
    before.window.setItem("entries", "before");
    await before.close();

    const tabs = await Promise.all([open(), open()]);

    expect(tabs.map(({ window }) => window.getItem("entries"))).toEqual(["before", null]);
});

test("keep each person's windows apart", async () => {
    await using simulation = testSimulation();
    const { open } = browser(simulation);
    const ada = await open("ada");
    ada.window.setItem("entries", "ada");
    await ada.close();

    const ben = await open("ben", ada.session);

    expect(ben.window.getItem("entries")).toBeNull();
});

test("remove the windows used longest ago", async () => {
    await using simulation = testSimulation();
    const { local, open } = browser(simulation);

    // write in 22 windows, all open at once
    const tabs = [];
    for (let index = 0; index < 22; index += 1) {
        const tab = await open();
        tab.window.setItem("entries", String(index));
        tabs.push(tab);
    }
    const ids = tabs.map(({ session }) => session.getItem("destack.window"));
    const stored = ids.map((id) => local.getItem(`destack.window/ada/${String(id)}`));

    expect(stored).toEqual([
        null,
        null,
        ...Array.from({ length: 20 }, (_, index) => `{"entries":"${String(index + 2)}"}`),
    ]);
});
