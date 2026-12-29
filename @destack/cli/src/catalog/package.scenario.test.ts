import { expect, test } from "@destack/test";
import { account } from "@destack/account/object";
import { line, open } from "../test/catalog.ts";
import { notebooksHome } from "../test/home.ts";

test("add and remove an app", async () => {
    // publish the app to everybody
    const terminal = await open(notebooksHome);
    const input = JSON.stringify({ visibility: "public" });
    await line(terminal, ["package", "@example/notebooks", "edit", "--input", input, "--json"]);

    // list the apps to add, and find one by its objects and by a wrong name
    const person = async (...words: string[]) => {
        // leave out the steps a later line writes over
        const { code, output, error } = await line(terminal, words, true);

        return [code, output.split("\u001B[1F\u001B[J").at(-1), error];
    };
    const listed = await person("install");
    const meant = await person("notebook");
    const missing = await person("install", "nothing");

    const plural = await person("notebookss");
    const searched = await person("install", "note");
    const full = await person("install", "@example/nothing");

    // add it by its full name, once more, and use it
    const added = await person("install", "@example/notebooks");
    const again = await person("install", "notebooks");
    const used = await person("notebooks");

    // remove it, refusing a program without a yes, then once more
    const unasked = await line(terminal, ["uninstall", "notebooks"]);
    const removed = await person("uninstall", "notebooks", "--yes");
    const gone = await person("uninstall", "notebooks", "--yes");

    // tell one sentence for each command
    const space = `@${terminal.computer.world.owner.handle}`;
    const absent = [
        "  ✕  Could not find the app “notebooks”",
        "     This space does not have it.",
        "  →  destack installations",
        "",
    ].join("\n");
    expect({
        listed,
        meant,
        missing,
        plural,
        searched,
        full,
        added,
        again,
        used,
        unasked: [unasked.code, unasked.output, unasked.error],
        removed,
        gone,
    }).toEqual({
        listed: [0, "     Notebooks   Keep notebooks\n", ""],
        meant: [
            2,
            "",
            "  ✕  Could not find the command “notebook”\n  →  destack install notebooks\n",
        ],
        missing: [
            1,
            "",
            [
                "  ✕  Could not find the app “nothing”",
                "     You cannot add an app by this name.",
                "  →  destack install",
                "",
            ].join("\n"),
        ],
        plural: [
            2,
            "",
            "  ✕  Could not find the command “notebookss”\n  →  destack install notebooks\n",
        ],
        searched: [0, "     Notebooks   Keep notebooks\n  →  destack install notebooks\n", ""],
        full: [
            1,
            "",
            [
                "  ✕  Could not find the app “@example/nothing”",
                "     You cannot add an app by this name.",
                "  →  destack install",
                "",
            ].join("\n"),
        ],
        added: [0, `  ✓  “Notebooks” added to ${space}\n`, ""],
        again: [0, `  ○  “Notebooks” is already in ${space}\n`, ""],
        used: [0, "     No notebooks yet\n  →  destack notebook new\n", ""],
        unasked: [1, "", "error  cannot run 'delete' on 'notebooks': confirm it with --yes\n"],
        removed: [0, `  ✓  “Notebooks” removed from ${space}\n`, ""],
        gone: [1, "", absent],
    });
});

test("refuse uninstalling the space's Home before asking", async () => {
    // remove it as a program without a yes, then as a person
    const terminal = await open();
    const asked = await line(terminal, ["uninstall", "home"]);
    const person = await line(terminal, ["uninstall", "home"], true);

    expect([asked, person]).toEqual([
        {
            code: 1,
            output: "",
            error: "error  cannot uninstall 'home': it is the space's Home, removed only with the space\nreason  @destack/installation HOME_BLOCKED\n",
        },
        {
            code: 1,
            output: "",
            error: "  ✕  Could not remove “Start”\n     Every space has a Home.\n",
        },
    ]);
});

test("list a page of many apps", async () => {
    // publish more apps than a page lists
    const terminal = await open(notebooksHome);
    const { owner } = terminal.computer.world;
    const named = Array.from({ length: 25 }, (_, index) => ({
        account: account.reference(owner.subject.id, owner.account),
        name: `app-${String(index).padStart(2, "0")}`,
        visibility: "public",
        role: "app",
    }));
    const created = await line(terminal, ["package", "new", "--input", JSON.stringify(named)]);
    expect([created.code, created.error]).toEqual([0, ""]);

    // list the first page, and find a later one by its name and by its beginning
    const listed = await line(terminal, ["install"], true);
    const later = await line(terminal, ["install", "app-2"], true);
    const completed = await terminal.run(["__complete", "install", "app-2"]);
    const names = (from: number, to: number) =>
        named.slice(from, to).map(({ name }) => `     @${owner.handle}/${name}`);
    expect([listed.output, later.output, completed.output]).toEqual([
        [...names(0, 20), "", "     5 more, find one with “destack install <name>”", ""].join("\n"),
        `${names(20, 25).join("\n")}\n`,
        named
            .slice(20)
            .map(({ name }) => `${name}\tapp\n`)
            .join(""),
    ]);
});

test("list apps alone, and find a bridge by its name", async () => {
    // publish an app, a bridge and a library to everybody
    const terminal = await open(notebooksHome);
    const { owner } = terminal.computer.world;
    const packages = [
        ["calendar", "app"],
        ["feeds", "bridge"],
        ["shapes", "library"],
    ].map(([name, role]) => ({
        account: account.reference(owner.subject.id, owner.account),
        name,
        role,
        visibility: "public",
    }));
    const created = await line(terminal, ["package", "new", "--input", JSON.stringify(packages)]);
    expect([created.code, created.error]).toEqual([0, ""]);

    // list the app, find the bridge by its name and a search, and find no library
    const listed = await line(terminal, ["install"], true);
    const found = await line(terminal, ["install", "feed"], true);
    const library = await line(terminal, ["install", "shapes"], true);
    expect([listed.output, found.output, library.error]).toEqual([
        `     @${owner.handle}/calendar\n`,
        `     @${owner.handle}/feeds\n  →  destack install feeds\n`,
        "  ✕  Could not find the app “shapes”\n     You cannot add an app by this name.\n  →  destack install\n",
    ]);
});
