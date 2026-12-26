import * as accountObject from "@destack/account/object";
import { SpaceAddress } from "@destack/account/address";
import { APPROVING } from "@destack/account/test";
import { DESKTOP_OBJECTS } from "@destack/desktop/server";
import { installation } from "@destack/installation/object";
import { TestWorld } from "@destack/machine/test";
import { Location } from "@destack/object";
import { type Identifier, present, schema } from "@destack/schema";
import { expect, onTestFinished, test } from "@destack/test";
import { testHost } from "@destack/test/host";
import { HOST_PARAMETER, ViewAddress } from "@destack/view/declare";
import { join } from "node:path";
import { chromium } from "playwright";
import { jsonLines, TestCli } from "../test/cli.ts";
import { notesHome } from "../test/home.ts";

/** The path of the page that frames the app, as Home does. */
const FRAME_PATH = "/frame";

/** What `dev --json` prints of the installation it develops. */
const Development = schema.looseObject({
    id: schema.identifier("installation"),
    space: schema.identifier("space"),
    name: schema.string(),
    url: schema.url(),
});

test("show a new app's rows in a browser", async () => {
    // make the notes from their template
    const world = await TestWorld.open(notesHome, { localObjects: DESKTOP_OBJECTS });
    const terminal = await TestCli.open(await world.open("laptop"), world.owner, { NO_COLOR: "1" });
    const directory = join(terminal.device.home, "notes");
    const { owner } = terminal.computer.world;
    const template = ["--template", "@example/notes"];
    const made = await terminal.run(["new", `@${owner.handle}/notes`, directory, ...template]);
    expect([made.code, made.error]).toEqual([0, ""]);

    // develop them until they run
    const developed = await terminal.run(["dev", directory, "--json"]);
    expect([developed.code, developed.error]).toEqual([0, ""]);
    const { id, space, name, url } = Development.parse(jsonLines(developed.output)[0]);
    await terminal.installation(id, (row) => installation.progress(row) === "current", space);

    // launch their view as the owner
    const { device, computer } = terminal;
    const session = await device.session(terminal.login.id);
    const locate = (spaceId: Identifier<"space">) => device.locate(spaceId);
    const spaced = Location.of(accountObject.PlacementEndpoint.space(await locate(space)));
    const address = SpaceAddress.parse(await session.address(spaced, undefined, locate));
    const opened = ViewAddress.of({ space: address, installation: name, path: "/notebooks" });
    const located = await session.resolve(opened, undefined, locate);
    const launched = await device.launch(session, located, [], APPROVING);

    // frame it from the space's origin, as the page of an app opens in Home alone
    const { origin, port } = new URL(url);
    const shell = origin.replace(`${name}--`, "");
    const framed = new URL(launched.url);
    framed.searchParams.set(HOST_PARAMETER, shell);
    const frame = `<iframe src="${framed.href.replaceAll("&", "&amp;")}"></iframe>`;

    // answer the computer's origins on a port of the host
    const sockets = present(computer.computer.machine.hibernation, "the computer's sockets");
    const listener = testHost().server.http({
        hostname: "127.0.0.1",
        port: 0,
        ...sockets.listen(async (request) =>
            new URL(request.url).pathname === FRAME_PATH
                ? new Response(frame, { headers: { "content-type": "text/html" } })
                : await computer.computer.fetch(request),
        ),
    });
    onTestFinished(() => listener.stop(true));

    // open the page in Chromium, resolving the origins to that port
    const rule = `MAP *:${port} 127.0.0.1:${new URL(listener.url).port}`;
    const browser = await chromium.launch({ args: [`--host-resolver-rules=${rule}`] });
    onTestFinished(() => browser.close());
    const page = await browser.newPage();
    await page.goto(`${shell}${FRAME_PATH}`);

    // add a notebook, which the page's device stores and shows
    const app = page.frameLocator("iframe");
    await app.getByRole("button", { name: "Add" }).click();
    await app.getByRole("listitem").waitFor();
    expect(await app.getByRole("listitem").allTextContents()).toEqual(["Notebook 0001"]);
});
