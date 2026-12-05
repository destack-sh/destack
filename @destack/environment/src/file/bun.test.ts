import { join } from "node:path";
import { expect, refusal, test } from "@destack/test";
import type { DirectoryEntry } from "./file.ts";
import { Simulation } from "../simulation/index.ts";
import { BunFileSystem } from "./bun.ts";
import { testSimulationOptions } from "@destack/test/world";

/** The simulations' start: 2026-10-24 at midnight UTC. */
const START = Date.UTC(2026, 9, 24);

/** The process's user, which every test system has. */
const USER = process.getuid?.() ?? 0;

/** Sort directory entries by name. */
function sorted(entries: readonly DirectoryEntry[]): DirectoryEntry[] {
    return entries.toSorted((left, right) => (left.name < right.name ? -1 : 1));
}

test("classify file errors", async () => {
    // write a file in a temporary directory of a world
    await using simulation = new Simulation({
        ...testSimulationOptions(),
        seed: 1,
        start: START,
    });
    const { files } = simulation.environment("host");
    const directory = await files.makeTemporaryDirectory("files-");
    await files.writeTextFile(join(directory, "present.json"), "{}");

    expect({
        missing: await refusal(files.readTextFile(join(directory, "missing.json"))),
        taken: await refusal(
            files.writeTextFile(join(directory, "present.json"), "{}", { createNew: true }),
        ),
        directory: await refusal(files.readTextFile(directory)),
    }).toEqual({
        missing: [
            "NOT_FOUND",
            "FILE_NOT_FOUND",
            `cannot read ${join(directory, "missing.json")}: ENOENT`,
        ],
        taken: [
            "CONFLICT",
            "FILE_EXISTS",
            `cannot write ${join(directory, "present.json")}: EEXIST`,
        ],
        directory: [
            "INTERNAL_SERVER_ERROR",
            "FILE_SYSTEM_BROKEN",
            `cannot read ${directory}: EISDIR`,
        ],
    });
});

test("create a private runtime directory", async () => {
    // create the user's directory twice, and prepare another's, an opened one and a link
    await using simulation = new Simulation({
        ...testSimulationOptions(),
        seed: 1,
        start: START,
    });
    const { files } = simulation.environment("host");
    const parent = await files.makeTemporaryDirectory("runtime-");
    const own = join(parent, "own");
    const created = [await BunFileSystem.trust(own, USER), await BunFileSystem.trust(own, USER)];
    const opened = join(parent, "opened");
    await files.mkdir(opened, { mode: 0o700 });
    await files.chmod(opened, 0o755);
    const linked = join(parent, "linked");
    await files.symlink(own, linked);

    expect({
        created,
        mode: (await files.stat(own)).mode & 0o777,
        other: await refusal(BunFileSystem.trust(join(parent, "other"), USER + 1)),
        opened: await refusal(BunFileSystem.trust(opened, USER)),
        linked: await refusal(BunFileSystem.trust(linked, USER)),
    }).toEqual({
        created: [own, own],
        mode: 0o700,
        other: [
            "INTERNAL_SERVER_ERROR",
            "FILE_SYSTEM_BROKEN",
            `cannot trust runtime directory '${join(parent, "other")}': EACCES`,
        ],
        opened: [
            "INTERNAL_SERVER_ERROR",
            "FILE_SYSTEM_BROKEN",
            `cannot trust runtime directory '${opened}': EACCES`,
        ],
        linked: [
            "INTERNAL_SERVER_ERROR",
            "FILE_SYSTEM_BROKEN",
            `cannot trust runtime directory '${linked}': EACCES`,
        ],
    });
});

test("remove empty directories", async () => {
    // make an empty and a full directory, with names that sort apart from their walk order
    const files = new BunFileSystem();
    const directory = await files.makeTemporaryDirectory("remove-");
    await files.mkdir(join(directory, "empty"));
    await files.mkdir(join(directory, "full/inner"), { recursive: true });
    await files.writeTextFile(join(directory, "full-note.txt"), "x");
    const listed = (await files.readDirectory(directory, { recursive: true })).map(
        (entry) => entry.name,
    );

    // remove the empty one, refuse the full one, then remove it recursively
    await files.remove(join(directory, "empty"));
    const refused = await refusal(files.remove(join(directory, "full")));
    await files.remove(directory, { recursive: true });

    expect({ listed, refused }).toEqual({
        listed: ["empty", "full", "full/inner", "full-note.txt"],
        refused: ["CONFLICT", "FILE_EXISTS", `cannot remove ${join(directory, "full")}: ENOTEMPTY`],
    });
});

test("clone directories and refuse taken targets", async () => {
    // make a directory with a file and a link
    const files = new BunFileSystem();
    const directory = await files.makeTemporaryDirectory("copy-");
    const source = join(directory, "source");
    await files.mkdir(join(source, "inner"), { recursive: true });
    await files.writeTextFile(join(source, "inner/note.txt"), "x");
    await files.symlink("inner/note.txt", join(source, "link"));

    // clone it twice through one file system, then once more onto a taken target
    await files.copy(source, join(directory, "first"));
    await files.copy(source, join(directory, "second"));
    const refused = await refusal(files.copy(source, join(directory, "first")));
    const listed = async (name: string) =>
        sorted(await files.readDirectory(join(directory, name), { recursive: true })).map(
            (entry) => `${entry.kind} ${entry.name}`,
        );

    expect({
        first: await listed("first"),
        second: await listed("second"),
        link: await files.readLink(join(directory, "second/link")),
        refused,
    }).toEqual({
        first: ["directory inner", "file inner/note.txt", "symlink link"],
        second: ["directory inner", "file inner/note.txt", "symlink link"],
        link: "inner/note.txt",
        refused: [
            "CONFLICT",
            "FILE_EXISTS",
            `cannot copy ${source} to ${join(directory, "first")}: EEXIST`,
        ],
    });
    await files.remove(directory, { recursive: true });
});

test("force-remove missing paths", async () => {
    // remove a path that never existed, forced and then not
    await using simulation = new Simulation({
        ...testSimulationOptions(),
        seed: 1,
        start: START,
    });
    const { files } = simulation.environment("host");
    const missing = join(await files.makeTemporaryDirectory("remove-"), "missing");

    expect({
        forced: await files.remove(missing, { force: true }),
        refused: await refusal(files.remove(missing)),
    }).toEqual({
        forced: undefined,
        refused: ["NOT_FOUND", "FILE_NOT_FOUND", `cannot remove ${missing}: ENOENT`],
    });
});

test("list entries recursively", async () => {
    // write a file beside a subdirectory with a file inside
    await using simulation = new Simulation({
        ...testSimulationOptions(),
        seed: 1,
        start: START,
    });
    const { files } = simulation.environment("host");
    const directory = await files.makeTemporaryDirectory("list-");
    await files.mkdir(join(directory, "nested"));
    await files.writeTextFile(join(directory, "top.txt"), "top");
    await files.writeTextFile(join(directory, "nested", "inner.txt"), "inner");

    expect({
        flat: sorted(await files.readDirectory(directory)),
        recursive: sorted(await files.readDirectory(directory, { recursive: true })),
    }).toEqual({
        flat: [
            { name: "nested", kind: "directory" },
            { name: "top.txt", kind: "file" },
        ],
        recursive: [
            { name: "nested", kind: "directory" },
            { name: "nested/inner.txt", kind: "file" },
            { name: "top.txt", kind: "file" },
        ],
    });
});

test("read and write at the cursor", async () => {
    // write a file, then overwrite one byte at an offset and append after it
    await using simulation = new Simulation({
        ...testSimulationOptions(),
        seed: 1,
        start: START,
    });
    const { files } = simulation.environment("host");
    const directory = await files.makeTemporaryDirectory("cursor-");
    const path = join(directory, "note.txt");
    await files.writeTextFile(path, "hello world");
    {
        await using file = await files.open(path, { read: true, write: true });
        await file.seek(5);
        await file.writable().getWriter().write(new TextEncoder().encode("!"));
    }
    {
        await using file = await files.open(path, { append: true });
        await file.writable().getWriter().write(new TextEncoder().encode(" again"));
    }

    // read from an offset into a buffer and as a stream, and flush the directory's entries
    await using reader = await files.open(path, { read: true });
    const offset = await reader.seek(6);
    const buffer = new Uint8Array(5);
    const counted = await reader.read(buffer);
    const tail = await new Response(reader.readable()).text();
    const end = await reader.read(buffer);
    await using entries = await files.open(directory, { read: true });
    await entries.sync();

    expect({
        whole: await files.readTextFile(path),
        offset,
        counted,
        word: new TextDecoder().decode(buffer),
        tail,
        end,
    }).toEqual({
        whole: "hello!world again",
        offset: 6,
        counted: 5,
        word: "world",
        tail: " again",
        end: null,
    });
});

test("create a temporary directory", async () => {
    // create one directory inside another temporary one
    await using simulation = new Simulation({
        ...testSimulationOptions(),
        seed: 1,
        start: START,
    });
    const { files } = simulation.environment("host");
    const parent = await files.makeTemporaryDirectory("parent-");
    const child = await files.makeTemporaryDirectory("child-", { directory: parent });

    expect(await files.readDirectory(parent)).toEqual([
        { name: child.slice(parent.length + 1), kind: "directory" },
    ]);
});

test("refuse unreadable directories", async () => {
    // write a file into a directory, then take every permission from the directory
    await using simulation = new Simulation({
        ...testSimulationOptions(),
        seed: 1,
        start: START,
    });
    const { files } = simulation.environment("host");
    const directory = await files.makeTemporaryDirectory("denied-");
    const locked = join(directory, "locked");
    const file = join(locked, "file.txt");
    await files.mkdir(locked);
    await files.writeTextFile(file, "private");
    await files.chmod(locked, 0);

    // refuse the status read and the exists check, then give the permissions back
    try {
        expect([await refusal(files.stat(file)), await refusal(files.exists(file))]).toEqual([
            ["FORBIDDEN", "PERMISSION_DENIED", `cannot read ${file}: EACCES`],
            ["FORBIDDEN", "PERMISSION_DENIED", `cannot read ${file}: EACCES`],
        ]);
    } finally {
        await files.chmod(locked, 0o700);
    }
});
