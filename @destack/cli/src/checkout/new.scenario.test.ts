import { starterHome } from "../test/home.ts";
import { join } from "node:path";
import { PackageId } from "@destack/package";
import { schema } from "@destack/schema";
import { Workspace } from "@destack/build";
import { expect, test, vi } from "@destack/test";
import { TestCli } from "../test/cli.ts";
import { testHost } from "@destack/test/host";
import { HOME, TestWorld } from "@destack/machine/test";
import { DESKTOP_OBJECTS } from "@destack/desktop/server";

/** The identifier of Example's template, which a package made from it replaces. */
const STARTER_ID = "package-01996ab0-0000-7000-8000-0000000000d5";

/** The name in a package's manifest. */
const Named = schema.looseObject({ name: schema.string() });

/** What `new --json` prints. */
const Created = schema.object({
    name: schema.string(),
    directory: schema.string(),
    checkout: schema.identifier("checkout"),
});

/** Run git in a working tree, answering its trimmed output. */
async function git(directory: string, ...command: readonly string[]): Promise<string> {
    const ran = testHost().process.spawn(["git", "-C", directory, ...command]);
    const [output, code] = await Promise.all([new Response(ran.stdout).text(), ran.exited]);
    expect(code).toBe(0);

    return output.trim();
}

test("make a package from a template", async () => {
    // open the owner's home, the template published by their example organization
    const world = await TestWorld.open(starterHome, { localObjects: DESKTOP_OBJECTS });
    const terminal = await TestCli.open(await world.computer(HOME), world.owner, { NO_COLOR: "1" });

    // make a package from the template in a new repository, checked out in a directory
    const directory = join(terminal.device.home, "notes");
    const options = ["--template", "@example/starter", "--json"];
    const printed = await terminal.run(["new", "@example/notes", directory, ...options]);
    expect([printed.code, printed.error]).toEqual([0, ""]);
    const created = Created.parse(JSON.parse(printed.output));

    // read what it wrote, its fresh identifier aside
    const files = terminal.device.environment.files;
    const read = async (path: string) => files.readTextFile(join(created.directory, path));
    const manifest: unknown = JSON.parse(await read("package.json"));
    const { id, ...definition } = schema
        .looseObject({ id: PackageId })
        .parse(JSON.parse(await read("destack.json")));
    const entries = await files.readDirectory(created.directory);
    const { universe } = await terminal.computer.machine.enrolled("making a package");
    expect({
        code: [printed.code, printed.error],
        name: created.name,
        entries: entries.map((entry) => entry.name).toSorted(),
        manifest,
        definition,
        isOwn: id !== STARTER_ID,
        bunfig: await read("bunfig.toml"),
        readme: await read("README.md"),
        origin: /url = (?<url>\S+)/u.exec(await read(".git/config"))?.groups?.["url"],
        commit: await git(created.directory, "log", "-1", "--format=%s"),
        status: await git(created.directory, "status", "--porcelain", "--branch"),
    }).toEqual({
        code: [0, ""],
        name: "@example/notes",
        entries: [
            ".git",
            ".gitignore",
            ".oxfmtrc.json",
            ".oxlintrc.json",
            "README.md",
            "bunfig.toml",
            "destack.json",
            "node_modules",
            "package.json",
            "src",
            "tsconfig.json",
        ],
        manifest: {
            name: "@example/notes",
            type: "module",
            description: "Start a package of Example's.",
            exports: { "./package": "./src/package.ts" },
            engines: { destack: ">=2026.11.0" },
        },
        definition: {
            $schema: "https://destack.app/schemas/destack.json",
            role: "app",
            language: "typescript",
            runtimes: ["bun"],
        },
        isOwn: true,
        bunfig: '[install.scopes]\n"@example" = { url = "$DESTACK_REGISTRY" }\n',
        readme: "# @example/notes\n\nStart a package of Example's.\n",
        origin: `${universe.origin}/@example/notes.git`,
        commit: "Introduce @example/notes",
        // track the branch at the universe
        status: `## main...${universe.origin.replace("https://", "")}/main`,
    });
});

test("make a package again after a failure", async () => {
    // open the owner's home, the template published by their example organization
    const world = await TestWorld.open(starterHome, { localObjects: DESKTOP_OBJECTS });
    const terminal = await TestCli.open(await world.computer(HOME), world.owner, { NO_COLOR: "1" });
    const { files } = terminal.device.environment;
    const parent = join(terminal.device.home, "work");
    const directory = join(parent, "notes");
    const list = async (path: string) =>
        (await files.readDirectory(path)).map((entry) => entry.name).toSorted();
    const make = async (name: string, target: string) => {
        const { code, error } = await terminal.run([
            "new",
            name,
            target,
            "--template",
            "@example/starter",
        ]);

        return { code, error };
    };

    // start a repository in the directory, with a setting of the person's
    await files.mkdir(directory, { recursive: true });
    await git(directory, "init", "--quiet", "--initial-branch=main");
    await git(directory, "config", "destack.test", "kept");

    // fail the install of the first attempt, which leaves the directory as it was
    const install = vi
        .spyOn(Workspace, "install")
        .mockRejectedValueOnce(new Error("network is down"));
    const failed = await make("@example/notes", directory);
    install.mockRestore();
    const left = [await list(parent), await list(directory)];
    const captured = world.telemetry.take().map(({ message }) => message);

    // make it in the same directory, on the person's repository
    const made = await make("@example/notes", directory);
    const setting = await git(directory, "config", "destack.test");
    const subject = await git(directory, "log", "--format=%s");
    const status = await git(directory, "status", "--porcelain");

    // follow the links to the engine's packages
    const scope = join(directory, "node_modules", "@destack");
    const linked = await list(scope);
    const targets = await Promise.all(
        linked.map(async (name) => {
            const manifest = await files.readTextFile(join(scope, name, "package.json"));

            return Named.parse(JSON.parse(manifest)).name;
        }),
    );

    // make another over it, and the same one elsewhere
    const over = await make("@example/other", directory);
    const elsewhere = await make("@example/notes", join(parent, "again"));

    // make one on a repository with commits and no files
    const emptied = join(parent, "emptied");
    await git(parent, "clone", "--quiet", "--no-checkout", directory, emptied);
    const published = await make("@example/other", emptied);

    // fail an install, then the copy of the person's repository back
    const lost = join(parent, "lost");
    await files.mkdir(lost);
    await git(lost, "init", "--quiet", "--initial-branch=main");
    const host = terminal.computer.environment.files;
    const copy = host.copy.bind(host);
    const copies: string[] = [];
    const copying = vi.spyOn(host, "copy").mockImplementation(async (from, to) => {
        copies.push(to);
        if (copies.includes(from)) {
            throw new Error("disk is full");
        }
        await copy(from, to);
    });
    const breaking = vi
        .spyOn(Workspace, "install")
        .mockRejectedValueOnce(new Error("network is down"));
    const unrestored = await make("@example/lost", lost);
    breaking.mockRestore();
    copying.mockRestore();
    const [copied = ""] = copies;
    const kept = [await list(parent), await list(emptied)];
    const head = await files.readTextFile(join(copied, "HEAD"));
    world.telemetry.take();
    const [first] = await files
        .readDirectory(directory)
        .then((entries) => entries.filter((entry) => entry.name !== ".git"));

    const engine = { isLinked: linked.length > 0, targets };
    expect({ failed: failed.code, left, captured, made, setting, subject, status, engine }).toEqual(
        {
            failed: 1,
            left: [["notes"], [".git"]],
            captured: ["network is down"],
            made: { code: 0, error: "" },
            setting: "kept",
            subject: "Introduce @example/notes",
            status: "",
            engine: { isLinked: true, targets: linked.map((name) => `@destack/${name}`) },
        },
    );
    expect({ over, elsewhere, published, unrestored }).toEqual({
        over: {
            code: 1,
            error: `error  cannot make '@example/other' in '${directory}': the directory has '${first?.name}'\nreason  @destack/machine DIRECTORY_BLOCKED\n`,
        },
        elsewhere: {
            code: 1,
            error: "error  package '@example/notes' already exists\nreason  @destack/machine PACKAGE_EXISTS\n",
        },
        published: {
            code: 1,
            error: `error  cannot make '@example/other' in '${emptied}': its Git repository has commits\nreason  @destack/machine DIRECTORY_BLOCKED\n`,
        },
        unrestored: {
            code: 1,
            error: `error  cannot restore '${lost}': the copy of its Git repository is '${copied}'\nreason  @destack/machine DIRECTORY_BLOCKED\n`,
        },
    });
    expect({ kept, head }).toEqual({
        kept: [["again", "emptied", "lost", "notes"], [".git"]],
        head: "ref: refs/heads/main\n",
    });
});
