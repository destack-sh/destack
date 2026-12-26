import * as accountObject from "@destack/account/object";
import { SpaceAddress } from "@destack/account/address";
import { APPROVING } from "@destack/account/test";
import { DESKTOP_OBJECTS } from "@destack/desktop/server";
import { installation } from "@destack/installation/object";
import { TestWorld } from "@destack/machine/test";
import { Location } from "@destack/object";
import { type Identifier, nth, present, schema } from "@destack/schema";
import { expect, test } from "@destack/test";
import { HOST_PARAMETER, ViewAddress } from "@destack/view/declare";
import { join } from "node:path";
import { jsonLines, TestCli } from "../test/cli.ts";
import { notesHome } from "../test/home.ts";

/** An address of the installation's origin a page or a module names. */
const ADDRESS = /"(\/\.destack\/[^"]+)"/gu;

/** The start of the address of a view's entry on the development server. */
const ENTRY_PATH = "/.destack/development/@id/virtual:@destack/view/view/";

/** The address of the module of a page's device on the development server. */
const DEVICE_PATH = "/.destack/development/@id/virtual:@destack/view/device";

/** What `dev --json` prints of the installation it develops. */
const Development = schema.looseObject({
    id: schema.identifier("installation"),
    space: schema.identifier("space"),
    name: schema.string(),
    url: schema.url(),
});

test("serve the page of a new app and its modules", async () => {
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
    const signedIn = await device.session(terminal.login.id);
    const locate = (spaceId: Identifier<"space">) => device.locate(spaceId);
    const spaced = Location.of(accountObject.PlacementEndpoint.space(await locate(space)));
    const address = SpaceAddress.parse(await signedIn.address(spaced, undefined, locate));
    const opened = ViewAddress.of({ space: address, installation: name, path: "/notebooks" });
    const located = await signedIn.resolve(opened, undefined, locate);
    const launched = await device.launch(signedIn, located, [], APPROVING);

    // open it in a frame of the space, as Home does
    const framed = new URL(launched.url);
    framed.searchParams.set(HOST_PARAMETER, new URL(url).origin.replace(`${name}--`, ""));
    const answer = ({ href }: URL, cookie: string) =>
        world.simulation.wait(computer.computer.fetch(new Request(href, { headers: { cookie } })));
    const entered = await answer(framed, "");
    await entered.body?.cancel();
    const session = entered.headers.getSetCookie().map((each) => nth(each.split(";"), 0));
    const cookie = session.join("; ");
    const location = present(entered.headers.get("location"), "the page's address");
    const page = await answer(new URL(location, framed), cookie);

    // load what the page links, then what its entry imports
    const loaded = new Map<string, readonly [number, string | null]>();
    const load = async (text: string): Promise<string[]> =>
        await Promise.all(
            [...text.matchAll(ADDRESS)].map(async ([, path = ""]) => {
                const loading = await answer(new URL(path, framed), cookie);
                const code = await loading.text();
                loaded.set(path, [loading.status, loading.headers.get("content-type")]);

                return path.startsWith(ENTRY_PATH) ? code : "";
            }),
        );
    const entries = await load(await page.text());
    await load(entries.join("\n"));
    const missing = [...loaded].filter(([, [status]]) => status !== 200);

    // expect all of them to answer, the device's module among them, without building the scenarios
    const { spans } = world.simulation.telemetry;
    expect({
        missing,
        device: loaded.get(DEVICE_PATH),
        scenarios: spans.filter((span) => span.name === "destack.test.page.build").length,
    }).toEqual({ missing: [], device: [200, "text/javascript"], scenarios: 0 });
});
