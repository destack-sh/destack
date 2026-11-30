import { fileURLToPath } from "node:url";
import { join } from "node:path";
import { expect, test } from "@destack/test";
import { testHost } from "@destack/test/host";
import { CompilerPool, Workspace } from "@destack/build";
import { testStore } from "@destack/build/test";
import { Toolchain } from "@destack/check/toolchain";
import { schema } from "@destack/schema";

/** The notes package, whose view's component the scenario edits. */
const NOTES = fileURLToPath(new URL("../../tests/fixture/notes/", import.meta.url));

/** The path a page loads development modules below. */
const DEVELOPMENT = "/.destack/development";

/** The token Vite's client sends when it opens its hot update socket. */
const TOKEN_PATTERN = /const wsToken = "([^"]+)"/u;

/** A message on Vite's hot update socket, by its type. */
const HotMessage = schema.looseObject({
    type: schema.string(),
    updates: schema
        .array(schema.looseObject({ type: schema.string(), path: schema.string() }))
        .exactOptional(),
});

test("serve a view live, sending a component's hot update when it is saved", async () => {
    // serve the notes package and load its component, as a page does
    await using store = await testStore();
    await using compilers = await CompilerPool.open(store, async () => Toolchain.workspace());
    const workspace = await Workspace.open(NOTES, compilers, {});
    await using server = await (await workspace.package()).serve({ isUnreleased: true });
    const { network, files } = testHost();
    const fetch = (path: string) =>
        network.fetch(new Request(`http://localhost${DEVELOPMENT}${path}`), {
            unix: server.socket,
        });
    const component = await (await fetch("/src/view/app.tsx")).text();
    const client = await (await fetch("/@vite/client")).text();

    // open the hot update socket, then save the component
    const token = TOKEN_PATTERN.exec(client)?.[1];
    const socket = network.websocket(`ws+unix://${server.socket}:${DEVELOPMENT}/?token=${token}`, [
        "vite-hmr",
    ]);
    const messages: schema.Infer<typeof HotMessage>[] = [];
    const updated = Promise.withResolvers<void>();
    socket.addEventListener("message", (event) => {
        // keep each message, resolving at the first update
        const message = HotMessage.parse(JSON.parse(String(event.data)));
        messages.push(message);
        if (message.type === "update") {
            updated.resolve();
        }
    });
    const path = join(NOTES, "src/view/app.tsx");
    const source = await files.readTextFile(path);
    try {
        await files.writeTextFile(path, `${source}\n`);
        await updated.promise;
    } finally {
        await files.writeTextFile(path, source);
        socket.close();
    }

    // expect the component refreshable, and one update of it after the connection
    expect({
        isRefreshable: component.includes("import.meta.hot"),
        messages: messages.map((message) => [
            message.type,
            message.updates?.map((update) => [update.type, update.path]),
        ]),
    }).toEqual({
        isRefreshable: true,
        messages: [
            ["connected", undefined],
            ["update", [["js-update", "/src/view/app.tsx"]]],
        ],
    });
});
