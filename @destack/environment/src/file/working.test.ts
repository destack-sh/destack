import { expect, test } from "@destack/test";
import { SimulatedClock } from "../clock/simulated.ts";
import { SimulatedRandom } from "../random/simulated.ts";
import { MemoryFileSystem } from "./memory.ts";
import { WorkingFileSystem } from "./working.ts";

test("resolve relative paths against the working directory", async () => {
    // work in a directory apart from the one the files start at
    const source = MemoryFileSystem.create({
        clock: new SimulatedClock(0),
        random: new SimulatedRandom(1),
        workingDirectory: "/machine",
        directories: ["/work"],
    });
    const files = new WorkingFileSystem(source, "/work");

    // write by a relative and an absolute path, then move, link and copy
    await files.mkdir("notes");
    await files.writeTextFile("notes/draft.txt", "hello");
    await files.writeTextFile("/machine/other.txt", "apart");
    await files.rename("notes/draft.txt", "notes/final.txt");
    await files.symlink("final.txt", "notes/link");
    await files.copyFile("notes/link", "../work/copy.txt");

    // read them through the files below
    const list = async (path: string) =>
        (await source.readDirectory(path, { recursive: true })).map(({ name }) => name);
    expect({
        work: await list("/work"),
        machine: await list("/machine"),
        copy: await source.readTextFile("/work/copy.txt"),
        path: await files.realPath("notes/link"),
        isBeside: await files.exists("other.txt"),
    }).toEqual({
        work: ["copy.txt", "notes", "notes/final.txt", "notes/link"],
        machine: ["other.txt"],
        copy: "hello",
        path: "/work/notes/final.txt",
        isBeside: false,
    });
});
