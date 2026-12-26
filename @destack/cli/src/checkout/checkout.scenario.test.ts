import { starterHome } from "../test/home.ts";
import { join } from "node:path";
import { type JsonValue, present, schema } from "@destack/schema";
import { type Installation, installation } from "@destack/installation/object";
import { expect, test } from "@destack/test";
import { testHost } from "@destack/test/host";
import { TestCli, type TerminalInput } from "../test/cli.ts";
import { HOME, TestWorld } from "@destack/machine/test";
import { DESKTOP_OBJECTS } from "@destack/desktop/server";

/** The first release of the fixture clock's month, which the registry assigns a new package. */
const NEXT_RELEASE = "2026.10.0";

/** A printed installation's identifier. */
const Created = schema.looseObject({ id: schema.identifier("installation") });

/** A printed release's version and image. */
const PublishOutput = schema.looseObject({
    releases: schema.array(
        schema.looseObject({
            package: schema.looseObject({ version: schema.string() }),
            image: schema.string(),
        }),
    ),
});

/** A printed release list's identifiers. */
const ReleaseOutput = schema.array(schema.looseObject({ id: schema.identifier("release") }));

/** A printed installation revision's build. */
const RevisionOutput = schema.looseObject({
    build: schema.looseObject({ id: schema.identifier("build") }),
});

/** A printed build's source, image and state. */
const Built = schema.looseObject({
    /** What the build compiled. */
    source: schema.jsonObject(),
    /** The digest of the stored build's image. */
    image: schema.string(),
    /** How the build ended. */
    state: schema.string(),
});

/** Run a command line in the owner's home, printing JSON. */
async function json(
    terminal: TestCli,
    words: readonly string[],
    input: TerminalInput = {},
): Promise<JsonValue> {
    // run it, refusing a failure
    const printed = await terminal.run(["--space", "home", ...words, "--json"], input);
    expect({ code: printed.code, error: printed.error }).toEqual({ code: 0, error: "" });

    // read the last line, past any progress it showed
    const last = present(printed.output.trim().split("\n").at(-1), `${words.join(" ")}'s output`);

    return schema.json().parse(JSON.parse(last));
}

/** Read the build an installation's targeted revision runs, through the command line. */
async function build(terminal: TestCli, target: Installation) {
    // read the revision, then its build
    const revisionId = present(target.desired, `the revision of ${target.name}`).id;
    const revision = RevisionOutput.parse(
        await json(terminal, ["installation-revision", revisionId]),
    );
    const built = Built.parse(await json(terminal, ["installation:build", revision.build.id]));

    return { source: built.source, image: built.image, state: built.state };
}

/** Make the owner's notebooks package from the starter template, with a change when asked. */
async function notebooks(terminal: TestCli, state: "committed" | "uncommitted") {
    // make it under the owner's handle in a new directory
    const { files } = terminal.device.environment;
    const name = `@${terminal.computer.world.owner.handle}/notebooks-${state}`;
    const directory = join(terminal.device.home, `notebooks-${state}`);
    const template = ["--template", "@example/starter"];
    const made = await terminal.run(["new", name, directory, ...template]);
    expect([made.code, made.error]).toEqual([0, ""]);

    // leave a change uncommitted when asked
    if (state === "uncommitted") {
        await files.writeTextFile(join(directory, "src/change.ts"), "export const change = 1;\n");
    }

    return { name, directory };
}

/** Run git in a working tree, answering its trimmed output. */
async function git(directory: string, ...command: readonly string[]): Promise<string> {
    const ran = testHost().process.spawn(["git", "-C", directory, ...command]);
    const [output, code] = await Promise.all([new Response(ran.stdout).text(), ran.exited]);
    expect(code).toBe(0);

    return output.trim();
}

/** Read an installation's name, its version and its status. */
function readiness(target: Installation) {
    const { name, version, generation } = target;
    const versionType = version?.type ?? null;
    const cause = installation.cause(target)?.condition ?? null;

    return {
        name,
        versionType,
        ready: { generation, reason: cause?.reason ?? null, message: cause?.message ?? "" },
    };
}

/** Report whether an installation is current with its latest change. */
function isReady(target: Installation): boolean {
    return installation.progress(target) === "current";
}

test("follow latest then pin", async () => {
    // open the owner's terminal in the world publishing the starter template
    const world = await TestWorld.open(starterHome, { localObjects: DESKTOP_OBJECTS });
    const terminal = await TestCli.open(await world.computer(HOME), world.owner, { NO_COLOR: "1" });

    // publish a committed checkout, allowing the stack to publish
    const { name, directory } = await notebooks(terminal, "committed");
    const published = PublishOutput.parse(
        await json(terminal, ["publish", directory], { stdin: "yes\n" }),
    );
    const released = present(published.releases.at(-1), "the published checkout");

    // install the notebooks following their latest release
    const install = ["installations", "new", "--package-id", name, "--name", "notebooks"];
    const following = Created.parse(await json(terminal, install));
    const first = await terminal.installation(following.id, isReady);

    // pin it to the release instead, until it runs it at the new generation
    const { image } = released;
    const { version } = released.package;
    const pin = JSON.stringify({ source: { kind: "release", version } });
    await json(terminal, ["installation", "notebooks", "update", "--input", pin]);
    const second = await terminal.installation(
        following.id,
        (target) => isReady(target) && target.source.kind === "release",
    );

    // run the one release, following latest and then pinned, on a build of the release
    const builds = [await build(terminal, first), await build(terminal, second)];
    const { files } = terminal.device.environment;
    const declared = schema
        .looseObject({ id: schema.string() })
        .parse(JSON.parse(await files.readTextFile(join(directory, "destack.json"))));
    const source = { kind: "release", package: declared.id, version, image };
    const ready = { generation: 1, reason: null, message: "" };
    expect({
        version,
        installations: [readiness(first), readiness(second)],
        builds,
    }).toEqual({
        version: NEXT_RELEASE,
        installations: [
            { name: "notebooks", versionType: "release", ready },
            {
                name: "notebooks",
                versionType: "release",
                ready: { ...ready, generation: 2 },
            },
        ],
        builds: [
            { source, image, state: "succeeded" },
            { source, image, state: "succeeded" },
        ],
    });
});

test("publish checkouts with --yes", async () => {
    // point a committed checkout's remote of the universe at a repository the universe lacks
    const world = await TestWorld.open(starterHome, { localObjects: DESKTOP_OBJECTS });
    const terminal = await TestCli.open(await world.computer(HOME), world.owner, { NO_COLOR: "1" });
    const { name, directory } = await notebooks(terminal, "committed");
    const [remote = "", url = ""] = (await git(directory, "remote", "-v")).split(/\s+/u);
    const pointed = new URL(`/${name}.git`, url).href;
    await git(directory, "remote", "set-url", remote, new URL("/@gone/notebooks.git", url).href);

    // publish it, then try one with uncommitted changes
    const published = PublishOutput.parse(await json(terminal, ["publish", directory, "--yes"]));
    const uncommitted = await notebooks(terminal, "uncommitted");
    const refused = await terminal.run([
        "--space",
        "home",
        "publish",
        uncommitted.directory,
        "--yes",
    ]);

    expect({
        version: present(published.releases.at(-1), "the published checkout").package.version,
        remote: await git(directory, "remote", "get-url", remote),
        refused: [refused.code, refused.error.split("\n")[0]],
    }).toEqual({
        // release at the month's first, pointing the remote at the package's own repository again
        version: NEXT_RELEASE,
        remote: pointed,
        // refuse to release the uncommitted changes, since a release is a commit
        refused: [
            1,
            `error  cannot release checkout '${uncommitted.directory}': uncommitted changes in 'src/change.ts'`,
        ],
    });
});

test("publish a checkout again only once it changes", async () => {
    // publish a committed checkout twice
    const world = await TestWorld.open(starterHome, { localObjects: DESKTOP_OBJECTS });
    const terminal = await TestCli.open(await world.computer(HOME), world.owner, { NO_COLOR: "1" });
    const { directory } = await notebooks(terminal, "committed");
    const first = PublishOutput.parse(await json(terminal, ["publish", directory, "--yes"]));
    const again = PublishOutput.parse(await json(terminal, ["publish", directory, "--yes"]));

    // yank the release, then publish the same commit
    const where = ["--where", `version = ${NEXT_RELEASE}`];
    const listed = ReleaseOutput.parse(
        await json(terminal, ["--space", "home", "releases", ...where]),
    );
    const newest = present(listed[0], "the first release");
    const yank = await terminal.run(["release", newest.id, "yank", "--is-yanked"]);
    expect([yank.code, yank.error]).toEqual([0, ""]);
    const afterYank = PublishOutput.parse(await json(terminal, ["publish", directory, "--yes"]));

    // commit a change the build reads, then publish it
    const { files } = terminal.device.environment;
    const definition = join(directory, "src/package.ts");
    const source = await files.readTextFile(definition);
    await files.writeTextFile(definition, source.replace("Start a package", "Begin a package"));
    await git(
        directory,
        "-c",
        "user.name=Ada",
        "-c",
        "user.email=ada@destack.test",
        "commit",
        "--quiet",
        "--all",
        "--message",
        "change description",
    );
    const afterChange = PublishOutput.parse(await json(terminal, ["publish", directory, "--yes"]));
    const status = await git(directory, "status", "--porcelain", "--branch");

    // publish again from a branch without the released commit
    await git(directory, "reset", "--quiet", "--hard", "HEAD~1");
    const behind = await terminal.run(["publish", directory, "--yes"]);
    const author = ["-c", "user.name=Ada", "-c", "user.email=ada@destack.test"];
    const empty = ["commit", "--quiet", "--allow-empty", "--message", "leave the branch"];
    await git(directory, ...author, ...empty);
    const refused = await terminal.run(["publish", directory, "--yes"]);

    // expect no release while the image matches, then the next versions after the yank and the change
    const versions = (output: typeof first) =>
        output.releases.map((release) => release.package.version);
    expect([first, again, afterYank, afterChange].map(versions)).toEqual([
        [NEXT_RELEASE],
        [],
        ["2026.10.1"],
        ["2026.10.2"],
    ]);

    // expect the branch at the released commit, and a refusal once HEAD is behind it or left it
    const [remote = ""] = (await git(directory, "remote")).split("\n");
    const blocked = [
        1,
        `error  cannot release checkout '${directory}': branch 'main' at '${remote}' has other commits, so pull 'main' from '${remote}' first`,
    ];
    expect([
        status,
        ...[behind, refused].map(({ code, error }) => [code, error.split("\n")[0]]),
    ]).toEqual([`## main...${remote}/main`, blocked, blocked]);
});
