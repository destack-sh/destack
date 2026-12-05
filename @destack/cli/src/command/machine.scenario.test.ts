import { join } from "node:path";
import { PART_BYTES } from "@destack/object";
import { schema } from "@destack/schema";
import { expect, onTestFinished, test } from "@destack/test";
import { testHost } from "@destack/test/host";
import { WORK_BOARD } from "@destack/machine/computer/test";
import { TerminalFixture } from "../test/terminal.ts";

test("print a command line's output from the machine as in the terminal", async () => {
    // print who is signed in, on a pipe and on a terminal, here and through the machine
    const terminal = await TerminalFixture.open({ NO_COLOR: "1" });
    const piped = ["whoami", "--json"];
    const shown = { terminal: { columns: 80, rows: 24 } };

    // print the same bytes and code both ways, a success here
    const printed = [await terminal.printed(piped), await terminal.printed(["whoami"], shown)];
    expect([
        printed.map((each) => each.code),
        [await terminal.sent(piped), await terminal.sent(["whoami"], shown)],
    ]).toEqual([[0, 0], printed]);
});

test("send and save the terminal's files through the machine", async () => {
    // write a picture longer than one part on the terminal's side
    const terminal = await TerminalFixture.open({ NO_COLOR: "1" }, WORK_BOARD);
    const { files } = testHost();
    const directory = await files.makeTemporaryDirectory("destack-cli-sent-");
    onTestFinished(() => files.remove(directory, { recursive: true }));
    const picture = join(directory, "picture.jpg");
    const bytes = new Uint8Array(PART_BYTES + 1000).map((_, place) => place % 251);
    await files.writeFile(picture, bytes);

    // create a card with it through the machine, then download it twice
    const home = ["--space", "home", "card"];
    const created = await terminal.sent([
        ...home,
        "create",
        "--title",
        "Lisbon",
        "--cover",
        picture,
        "--json",
    ]);
    const { id } = schema.looseObject({ id: schema.string() }).parse(JSON.parse(created.output));
    const copy = join(directory, "copy.jpg");
    const saved = await terminal.sent([...home, id, "download", "--output", copy]);
    const again = await terminal.sent([...home, id, "download", "--output", copy]);
    const missing = [...home, "create", "--title", "Porto", "--cover", join(directory, "none.png")];
    const lost = [...home, id, "download", "--output", join(directory, "none", "copy.jpg")];

    // save the same bytes, and refuse a missing file or folder as the terminal does
    expect({
        codes: [created.code, saved.code, again.code],
        isSame: (await files.readFile(copy)).toHex() === bytes.toHex(),
        missing: await terminal.sent(missing),
        lost: await terminal.sent(lost),
    }).toEqual({
        codes: [0, 0, 0],
        isSame: true,
        missing: await terminal.printed(missing),
        lost: await terminal.printed(lost),
    });
});
