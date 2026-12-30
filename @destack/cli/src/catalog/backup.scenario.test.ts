import { join } from "node:path";
import { principal } from "@destack/access";
import { Table, TABLE } from "@destack/db";
import { DatabaseDifference } from "@destack/db/database";
import { FileSystemError, TerminalSize } from "@destack/environment";
import { GitStorage } from "@destack/git/host";
import { Worktree } from "@destack/git/test";
import { bucket, build, gitStorage, installation } from "@destack/installation/object";
import { Space, SpaceSnapshot } from "@destack/machine";
import { Tarball, TarballEntry } from "@destack/package/archive";
import { ChangeCount } from "@destack/resource";
import { Commit, Digest, Identifier, present, schema } from "@destack/schema";
import { Scope } from "@destack/sync";
import { expect, test, vi } from "@destack/test";
import { secret, secretVersion, vault } from "@destack/vault/object";
import { create, open } from "../test/catalog.ts";
import { TERMINAL_NODE, type TerminalInput, type TestCli } from "../test/cli.ts";
import { boardHome } from "../test/home.ts";

/** The drawings that a terminal erased before the next one. */
const ERASED = /(?:[^\n]*\n){4}\u001B\[4F\u001B\[J|[^\n]*\n\u001B\[1F\u001B\[J/gu;

/** The lines that ask a person to confirm in the browser. */
const CONFIRMING = / {2}◐ {2}(?:Confirm in|Opening) your browser[^\n]*\n/gu;

/** The erasure of such a line, which wraps over several rows. */
const ERASURE = /\u001B\[\d+F\u001B\[J/gu;

/** The terminal of a person. */
const PERSON: TerminalInput = { terminal: TerminalSize.VT100 };

/** How long a person takes to confirm: longer than a request may take. */
const CONFIRM_MILLISECONDS = 40_000;

/** The time in which a person tries 5 codes, the CODE_RATE of @destack/account. */
const CODES_MILLISECONDS = 15 * 60_000;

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
    const job = terminal.start(
        [...(words.includes("--space") ? [] : ["--space", "home"]), ...words],
        input,
    );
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

/** Run a command line, and write what a person sees without what differs in each run. */
async function shownOf(
    terminal: TestCli,
    directory: string,
    words: readonly string[],
    input: TerminalInput,
) {
    const { code, output, error } = await confirmed(terminal, words, input);
    const shown = `${error}${output}`
        .replaceAll(ERASED, "")
        .replaceAll(CONFIRMING, "")
        .replaceAll(ERASURE, "")
        .replaceAll(`${directory}/`, "")
        .replaceAll(/\d+(?:\.\d+)? [kM]B/gu, "<size>")
        .replaceAll(/backup-[-0-9a-f]+/gu, "<id>");

    return [code, ...shown.trimEnd().split("\n")];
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
        "     Today 4",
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
    const home = terminal.computer.world.owner.handle;
    const show = async (words: readonly string[], input: TerminalInput = PERSON) =>
        await shownOf(terminal, directory, words, input);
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
    const declined = await show(["import", path], { ...PERSON, stdin: "n" });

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
            "     cards                     +1",
            "     settings and other data   +1  ~2",
            "     apps                      Board",
            "     Board                     Isolated from other apps, as its publisher is not",
            "                               verified",
            "                               Templates: Can create",
            "                               Spaces: Can see members (For each person)",
            "  ✓  Copy imported",
            `  →  destack switch @${home}/copy`,
        ],
        cards: [0, "Plans"],
    });
});

test("import a file on a full disk", async () => {
    // export a space, and change it
    const terminal = await open(boardHome);
    const { world } = terminal.computer;
    const { files } = world.simulation.environment(TERMINAL_NODE);
    const directory = await files.makeTemporaryDirectory("export-");
    const path = files.join(directory, "trip.destack");
    await create(terminal, "Plans");
    await confirmed(terminal, ["export", path]);
    await create(terminal, "Later");

    // fill the disk while the file is read, while it is compared and while the space is copied
    const full = FileSystemError.posix("ENOSPC", "write 'pack'");
    const failures: unknown[] = [];
    const run = async (...words: string[]) => {
        const [code, ...shown] = await shownOf(
            terminal,
            directory,
            ["import", path, ...words, "--yes"],
            PERSON,
        );
        const lines = shown.filter((line) => /[✕→✓]|^ {5}[A-Z]\S* \S/u.test(String(line)));
        failures.push([code, ...lines]);
    };
    {
        using _ = vi.spyOn(SpaceSnapshot, "write").mockRejectedValueOnce(full);
        await run("--name", "Copy");
    }
    {
        using _ = vi.spyOn(SpaceSnapshot, "create").mockRejectedValueOnce(full);
        await run("--name", "Copy");
    }
    {
        using _ = vi.spyOn(SpaceSnapshot, "create").mockRejectedValue(full);
        await run("--name", "Copy");
    }
    {
        using written = vi.spyOn(DatabaseDifference.prototype, "write");
        written.mockRejectedValueOnce(full);
        await run("--name", "Copy");
        written.mockRejectedValueOnce(full);
        await run();
    }
    const captured = new Set(world.telemetry.take().map(({ message }) => message));

    // delete each new space, and give its address to the next one
    const { output: spaces } = await terminal.run(["spaces", "--fields", "title"]);
    await world.simulation.sleep(CODES_MILLISECONDS);
    await run("--name", "Copy");
    const home = world.owner.handle;
    expect({ failures, captured, spaces }).toEqual({
        failures: [
            [
                1,
                "  ✕  Could not import “trip.destack”",
                "     The disk is full. Free some space.",
                "     Nothing imported",
                "  →  destack import trip.destack --name Copy",
            ],
            [
                1,
                "  ✕  Copy not imported",
                "     The disk is full. Free some space.",
                "     Nothing imported",
            ],
            [
                1,
                "  ✕  Copy not imported",
                "     The disk is full. Free some space.",
                "     Nothing imported",
            ],
            [
                1,
                "  ✕  Copy not imported",
                "     The disk is full. Free some space.",
                "     Nothing imported",
            ],
            [
                1,
                `  ✕  ${home} not imported`,
                "     The disk is full. Free some space.",
                "     Nothing imported",
            ],
            [0, "  ✓  Copy imported", `  →  destack switch @${home}/copy`],
        ],
        captured: new Set([full.message]),
        spaces: `${home}\n`,
    });
});

test("stop an import into a new space", async () => {
    // export a space
    const terminal = await open(boardHome);
    const { world } = terminal.computer;
    const { files } = world.simulation.environment(TERMINAL_NODE);
    const directory = await files.makeTemporaryDirectory("export-");
    const path = files.join(directory, "trip.destack");
    await create(terminal, "Plans");
    await confirmed(terminal, ["export", path]);

    // answer no, after something happened in the new space
    const decline = async (happen: () => Promise<unknown>) => {
        const answer = {
            pull: async (controller: ReadableStreamDefaultController<Uint8Array>) => {
                await happen();
                controller.enqueue(new TextEncoder().encode("n\n"));
                controller.close();
            },
        };
        const stdin = new ReadableStream<Uint8Array>(answer, { highWaterMark: 0 });
        const words = ["import", path, "--name", "Copy"];
        const shown = await shownOf(terminal, directory, words, { ...PERSON, stdin });

        return [shown[0], ...shown.filter((line) => /[○✕]/u.test(String(line)))];
    };
    const spaces = async () => (await terminal.run(["spaces", "--fields", "title"])).output;
    const nothing = await decline(async () => {});
    const deleted = await spaces();
    const agent = ["agent", "new", "--name", "Writer", "--json"];
    const created = schema
        .looseObject({ id: schema.string() })
        .parse(JSON.parse((await terminal.run(agent)).output));
    const shares: unknown[] = [];
    const shared = await decline(async () => {
        const words = ["space", "copy", "share", created.id, "--role", "viewer"];
        const { code, error } = await terminal.run(words);
        shares.push(code, error);
    });
    const remaining = await spaces();
    await terminal.run(["space", "copy", "delete", "--yes"]);
    const saved = await decline(async () => {
        await confirmed(terminal, ["--space", "copy", "backup", "new", "Mine"]);
    });
    expect({ nothing, deleted, shares, shared, remaining, saved, left: await spaces() }).toEqual({
        nothing: [130, "  ○  Nothing imported"],
        deleted: `${world.owner.handle}\n`,
        shares: [0, ""],
        shared: [130, "  ○  Nothing imported", "  ○  Copy has other content and stays"],
        remaining: `${world.owner.handle}\nCopy\n`,
        saved: [130, "  ○  Nothing imported", "  ○  Copy has other content and stays"],
        left: `${world.owner.handle}\nCopy\n`,
    });
});

test("show what an import leaves out", async () => {
    // connect an account, whose credential the vault has, and lose the image of a build
    const terminal = await open(boardHome);
    const { world, machine } = terminal.computer;
    const environment = world.simulation.environment(TERMINAL_NODE);
    const { home } = world.owner;
    const { database } = await machine.space(home);
    const now = environment.clock.now();
    const own = {
        scope: home,
        createdAt: now,
        updatedAt: now,
        owner: principal.space.reference(Scope.universe.id, home),
        definitionPackageId: bucket.package.id,
        definitionVersion: bucket.package.version,
        name: "calendar",
    };
    const connection = present(
        database.tables.find((table) => table[TABLE].sqlName === "destack__connection__connection"),
        "the connections",
    );
    const [keys] = await database.select().from(vault.table);
    const id = Identifier.create("connection", environment);
    const [built] = await database.select().from(build.table);
    const lost = {
        ...present(built, "a build"),
        id: Identifier.create("build", environment),
        key: "lost",
        source: {
            kind: "commit" as const,
            repository: Identifier.create("repository", environment),
            commit: Commit.parse("a".repeat(40)),
            directory: "src",
        },
        image: Digest.parse("b".repeat(64)),
    };
    await database.transaction(async (transaction) => {
        await transaction.insert(build.table).values(lost);
        const connected = Table.values(connection, {
            ...own,
            id,
            title: "ada@example.org",
            definitionName: "calendar",
            spec: {
                resource: "https://example.org",
                scopes: [],
                protocol: { kind: "key", header: "authorization", scheme: "Bearer" },
            },
        });
        await transaction.insert(connection).values(Table.completeRow(connection, connected));
        for (const [name, secretId] of [
            ["token", Identifier.create("secret", environment)],
            ["calendar", Identifier.derive("secret", Identifier.uuid(id))],
        ] as const) {
            const parent = vault.reference(home, present(keys, "the vault").id);
            const times = { scope: home, createdAt: now, updatedAt: now };
            const row = Table.values(secret.table, { ...times, id: secretId, parent, name });
            await transaction.insert(secret.table).values(Table.completeRow(secret.table, row));
            const versionId = Identifier.create("secret-version", environment);
            const version = Table.values(secretVersion.table, {
                ...times,
                id: versionId,
                parent: secret.reference(home, secretId),
                number: 1,
                content: {
                    secret: secretId,
                    version: versionId,
                    value: { kind: "text", text: "blue" },
                },
            });
            const { table } = secretVersion;
            await transaction.insert(table).values(Table.completeRow(table, version));
        }
    });

    // export the space
    const directory = await environment.files.makeTemporaryDirectory("export-");
    const path = environment.files.join(directory, "trip.destack");
    await create(terminal, "Plans");
    const narrow = { terminal: { columns: 60, rows: 24 } };
    const exported = await shownOf(terminal, directory, ["export", path], narrow);

    // import it on a narrow terminal, where the code of an app does not load
    const apps = await database.select().from(installation.table);
    const { packageId, source } = present(
        apps.find(({ name }) => name === "work"),
        "the app",
    );
    if (source.kind !== "release") {
        throw new TypeError("the source of the app is not a release");
    }
    const released = await machine.cache.release(packageId, source);
    const { image } = present(released, "the release");
    using _release = vi.spyOn(machine.cache, "release").mockResolvedValue(undefined);
    // oxlint-disable-next-line typescript/unbound-method -- the spy calls it on each space
    const { isLoadable } = Space.prototype;
    using _loadable = vi.spyOn(Space.prototype, "isLoadable").mockImplementation(async function (
        this: Space,
        digest,
    ) {
        return digest !== image && (await isLoadable.call(this, digest));
    });
    const words = ["import", path, "--name", "Copy", "--yes"];
    const imported = await shownOf(terminal, directory, words, narrow);
    expect({ exported, imported }).toEqual({
        exported: [
            0,
            "  ✓  trip.destack   <size>",
            "     cards      1",
            "     left out   1 connection, 1 password, 1 missing file",
            "     not encrypted",
        ],
        imported: [
            0,
            "  Copy   today 00:00   <size>   new address",
            "     settings and other data   +3  ~3",
            "     connections               ada@example.org",
            "                               Connect again",
            "     passwords                 token",
            "                               Enter it again",
            "     missing files             1 missing file",
            "                               Cannot be restored",
            "     missing apps              work",
            "                               Cannot run here",
            "  ✓  Copy imported",
            `  →  destack switch @${world.owner.handle}/copy`,
        ],
    });
});
