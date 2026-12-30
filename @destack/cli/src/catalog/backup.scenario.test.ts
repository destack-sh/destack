import { join } from "node:path";
import { principal } from "@destack/access";
import { Table } from "@destack/db";
import { TerminalSize } from "@destack/environment";
import { GitStorage } from "@destack/git/host";
import { Worktree } from "@destack/git/test";
import { bucket, gitStorage } from "@destack/installation/object";
import { Tarball, TarballEntry } from "@destack/package/archive";
import { ChangeCount } from "@destack/resource";
import { Identifier, schema } from "@destack/schema";
import { Scope } from "@destack/sync";
import { expect, test } from "@destack/test";
import { create, open } from "../test/catalog.ts";
import { TERMINAL_NODE, type TerminalInput, type TestCli } from "../test/cli.ts";
import { boardHome } from "../test/home.ts";

/** The drawings that a terminal erased before the next one. */
const ERASED = /(?:[^\n]*\n){4}\u001B\[4F\u001B\[J|[^\n]*\n\u001B\[1F\u001B\[J/gu;

/** The lines that ask a person to confirm in the browser. */
const CONFIRMING = / {2}◐ {2}(?:Confirm in|Opening) your browser[^\n]*\n/gu;

/** The erasure of such a line, which wraps over several rows. */
const ERASURE = /\u001B\[\d+F\u001B\[J/gu;

/** How long a person takes to confirm: longer than a request may take. */
const CONFIRM_MILLISECONDS = 40_000;

/** How long a space takes at most to provision a resource. */
const PROVISION_MILLISECONDS = 60_000;

/** What a restore of a backup prints as JSON. */
const Restored = schema.object({
    id: schema.string(),
    undo: schema.string().nullable(),
    changes: schema.array(schema.looseObject({ type: schema.string() })),
    resources: schema.array(schema.looseObject({ name: schema.string() })),
    people: schema.tuple([]),
    other: ChangeCount,
    file: schema.null(),
});

/** Declare a bucket and a Git storage in the home of a computer's owner, and open both. */
async function openResources({ computer }: TestCli) {
    // declare them as an app of the space does
    const { world, machine } = computer;
    const { home } = world.owner;
    const environment = world.simulation.environment(TERMINAL_NODE);
    const { database } = await machine.space(home);
    const now = environment.clock.now();
    const declared = {
        scope: home,
        createdAt: now,
        updatedAt: now,
        owner: principal.space.reference(Scope.universe.id, home),
        definitionPackageId: bucket.package.id,
        definitionVersion: bucket.package.version,
        spec: {},
    };
    const files = Identifier.create("bucket", environment);
    const repositories = Identifier.create("git", environment);
    await database.transaction(async (transaction) => {
        for (const [{ table }, name, id] of [
            [bucket, "photos", files],
            [gitStorage, "code", repositories],
        ] as const) {
            const row = Table.values(table, { ...declared, id, name, definitionName: name });
            await transaction.insert(table).values(Table.completeRow(table, row));
        }
    });

    // wait until the space provisions them
    const space = async () => await machine.space(home);
    const isProvisioned = async () => (await (await space()).resources()).length === 2;
    await computer.waitUntil(database, isProvisioned, PROVISION_MILLISECONDS);

    return {
        bucket: async () => await (await space()).buckets.open({ bucketId: files }),
        storage: new GitStorage(join(machine.data, "git", repositories), environment),
    };
}

/** Run a command line, confirming in the browser each time it opens one. */
async function confirmed(terminal: TestCli, words: readonly string[], input: TerminalInput = {}) {
    // start it
    const { world } = terminal.computer;
    let opened = terminal.links().length;
    const job = terminal.start(["--space", "home", ...words], input);
    const state = { isEnded: false };
    const ended = job.result.finally(() => (state.isEnded = true));
    const isNext = () => state.isEnded || terminal.links().length > opened;

    // serve each page it opens until it ends
    while (!state.isEnded) {
        await world.simulation.until(isNext, 120_000);
        const page = terminal.links()[opened];
        if (page !== undefined) {
            opened += 1;
            await world.simulation.sleep(CONFIRM_MILLISECONDS);
            const back = await world.universe.approve(page, world.owner);

            // pass over a response that the command closed once it had the code
            await terminal.computer.browse(new Request(back)).then(
                (answered) => answered.body?.cancel(),
                () => undefined,
            );
        }
    }

    return await ended;
}

test("back up a space, restore it and undo the restore", async () => {
    // write what a person sees, without the identifiers of backups
    const terminal = await open(boardHome);
    const space = `@${terminal.computer.world.owner.handle}`;
    const show = async (words: readonly string[]) => {
        const { code, output } = await confirmed(terminal, words, { terminal: TerminalSize.VT100 });
        const shown = output.replaceAll(ERASED, "").replaceAll(/backup-[-0-9a-f]+/gu, "<id>");

        return [code, ...shown.trimEnd().split("\n")];
    };
    const titles = async () =>
        (await confirmed(terminal, ["cards", "--fields", "title"])).output.trimEnd().split("\n");

    // back up a card, a file and a repository, then add others and lose the repository
    await create(terminal, "Plans");
    const { bucket: photos, storage } = await openResources(terminal);
    await (await photos()).put("lake.jpg", "lake");
    const worktree = await Worktree.open();
    await worktree.commit("README.md", "one\n");
    await worktree.push(await storage.create("notes"), "main");
    await terminal.computer.world.simulation.idle();
    const none = await show(["backups"]);
    const created = await show(["backup", "new", "Before the trip"]);
    await create(terminal, "Later");
    await (await photos()).put("hill.jpg", "hill");
    await storage.delete("notes");
    expect({ none, created }).toEqual({
        none: [0, "     No backups yet", "  →  destack backup new"],
        created: [0, `  ✓  “Before the trip” created   #1   today 00:00   ${space.slice(1)}`],
    });

    // refuse a restore that no person confirms
    const words = ["backup", "Before the trip", "restore"];
    const { code, output, error } = await confirmed(terminal, words);
    expect([code, output, error]).toEqual([
        1,
        "",
        `error  cannot restore '${space.slice(1)}': confirm it with --yes\n`,
    ]);

    // restore it
    const restored = await show([...words, "--yes"]);
    expect({ restored, titles: await titles() }).toEqual({
        restored: [
            0,
            `  ${space.slice(1)}   Before the trip   today 00:00`,
            "     cards             −1",
            "     files in photos   −1",
            "     code              +1",
            `  ✓  ${space.slice(1)} restored`,
            `  →  destack --space ${space} backup 2 restore`,
        ],
        titles: ["Plans"],
    });

    // restore it again, which changes nothing, then once a file alone differs
    const equal = await show([...words, "--yes"]);
    await (await photos()).delete("lake.jpg");
    const files = await show([...words, "--yes"]);
    const lake = await (await photos()).get("lake.jpg");
    expect({ equal, files, text: await lake?.text() }).toEqual({
        equal: [0, "  ○  Nothing to change"],
        files: [
            0,
            `  ${space.slice(1)}   Before the trip   today 00:00`,
            "     files in photos   +1",
            `  ✓  ${space.slice(1)} restored`,
            `  →  destack --space ${space} backup 3 restore`,
        ],
        text: "lake",
    });

    // undo the restore with the copy, by its number
    const copy = ["backup", "2", "restore", "--yes", "--json"];
    const undone = await confirmed(terminal, copy);
    const { undo, changes } = Restored.parse(JSON.parse(undone.output));
    expect({ code: undone.code, isCopied: undo !== null, titles: await titles() }).toEqual({
        code: 0,
        isCopied: true,
        titles: ["Plans", "Later"],
    });
    expect(changes.map(({ type }) => type)).toEqual(["card"]);

    // list the backup and the copies
    expect(await show(["backups"])).toEqual([
        0,
        "     ID   Title             Created          Reason             Expires",
        "     #4                     today 00:02      Before a restore   October 31 00:02",
        "     #3                     today 00:01      Before a restore   October 31 00:01",
        "     #2                     today 00:00:40   Before a restore   October 31 00:00",
        "     #1   Before the trip   today 00:00:00   Manual",
        "",
        "     4 backups",
    ]);
});

test("export a space and import the file", async () => {
    // write what a person sees, without what differs in each run
    const terminal = await open(boardHome);
    const { files, compression } = terminal.computer.world.simulation.environment(TERMINAL_NODE);
    const directory = await files.makeTemporaryDirectory("export-");
    const person = { terminal: TerminalSize.VT100 };
    const home = terminal.computer.world.owner.handle;
    const show = async (words: readonly string[], input: TerminalInput = person) => {
        const { code, output, error } = await confirmed(terminal, words, input);
        const shown = `${error}${output}`
            .replaceAll(ERASED, "")
            .replaceAll(CONFIRMING, "")
            .replaceAll(ERASURE, "")
            .replaceAll(`${directory}/`, "")
            .replaceAll(/\d+(?:\.\d+)? [kM]B/gu, "<size>")
            .replaceAll(/backup-[-0-9a-f]+/gu, "<id>");

        return [code, ...shown.trimEnd().split("\n")];
    };
    await create(terminal, "Plans");

    // export it, but never over a file that is there
    const path = files.join(directory, "trip.destack");
    const exported = await show(["export", path]);
    const again = await show(["export", path]);
    const listed = await files.readDirectory(directory);

    // refuse an import that nobody confirms, and a file of another kind
    const foreign = files.join(directory, "notes.txt");
    await files.writeTextFile(foreign, "notes");
    const unconfirmed = await show(["import", path], {});
    const refused = await show(["import", foreign]);

    // refuse a file of an older and of a newer format
    const refusedAt = async (format: string) => {
        const name = "other.destack";
        const header = TarballEntry.of(
            "space.json",
            new TextEncoder().encode(JSON.stringify({ format })),
        );
        const entries = async function* () {
            yield await Promise.resolve(header);
        };
        const other = Tarball.gzip(entries(), compression);
        await files.writeFile(files.join(directory, name), await new Response(other).bytes());

        return await show(["import", files.join(directory, name)]);
    };
    const older = await refusedAt("destack.machine.archive/1");
    const newer = await refusedAt("destack.machine.archive/99");

    // refuse half of the file before a space is created
    const half = files.join(directory, "half.destack");
    const bytes = await files.readFile(path);
    await files.writeFile(half, bytes.slice(0, bytes.byteLength / 2));
    const damaged = await show(["import", half, "--name", "Half", "--yes"]);
    const spaces = await show(["spaces", "--fields", "title"], {});

    // stop at a no, which changes nothing
    await create(terminal, "Later");
    const declined = await show(["import", path], { ...person, stdin: "n" });

    // import it into its own space, which undoes a change, then into a new one
    const restored = await show(["import", path, "--yes"]);
    const created = await show(["import", path, "--name", "Copy", "--yes"]);
    const cards = await show(["--space", "copy", "cards", "--fields", "title"], {});
    expect({
        exported,
        again,
        files: listed.map(({ name }) => name),
        unconfirmed,
        refused,
        older,
        newer,
        damaged,
        spaces,
        declined,
        restored,
        created,
        cards,
    }).toEqual({
        exported: [0, "  ✓  trip.destack   <size>", "     cards   1", "     not encrypted"],
        again: [2, "  ✕  “trip.destack” exists already", "  →  destack export trip-2.destack"],
        files: ["trip.destack"],
        unconfirmed: [1, "error  cannot import 'trip.destack': confirm it with --yes"],
        refused: [2, "  ✕  “notes.txt” is not an export of a space"],
        older: [2, "  ✕  “other.destack” is from an earlier version of Destack"],
        newer: [2, "  ✕  “other.destack” is from a newer Destack", "  →  destack upgrade"],
        damaged: [2, "  ✕  “half.destack” is incomplete or damaged"],
        spaces: [0, home],
        declined: [
            130,
            `  ${home}   today 00:00   <size>`,
            "     cards   −1",
            "  ○  Nothing imported",
        ],
        restored: [
            0,
            `  ${home}   today 00:00   <size>`,
            "     cards   −1",
            `  ✓  ${home} imported`,
            `  →  destack --space @${home} backup 4 restore`,
        ],
        created: [
            0,
            "  Copy   today 00:00   <size>   new address",
            "     cards   +1",
            "     apps    work",
            "     apps    forge, home, observability   part of Destack",
            "  ✓  Copy imported",
            `  →  destack switch @${home}/copy`,
        ],
        cards: [0, "Plans"],
    });
});
