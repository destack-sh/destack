import { PUBLISHER } from "@destack/machine/computer/test";
import { join } from "node:path";
import { present, schema } from "@destack/schema";
import { expect, test } from "@destack/test";
import { testHost } from "@destack/test/host";
import { RELOAD_EVENT } from "@destack/view/declare";
import { jsonLines, TerminalFixture } from "../test/terminal.ts";

/** The world of every scenario: the example organization publishing the starter template. */
const PUBLISHED = { organizations: [PUBLISHER], published: ["starter", "viewer"] };

/** The view context a page's document carries, as its script element holds it. */
const CONTEXT_PATTERN = /<script type="application\/json" id="destack-view">(.*?)<\/script>/su;

/** The entry module a page's document loads. */
const ENTRY_PATTERN = /<script type="module" src="([^"]+)"><\/script>/u;

/** A printed build's state. */
const Progress = schema.looseObject({ state: schema.string() });

/** A printed build's summary. */
const Summary = schema.looseObject({
    space: schema.string(),
    package: schema.looseObject({ name: schema.string() }),
});

/** What `dev --json` prints first: the installation it develops, and where it answers. */
const Developing = schema.looseObject({
    id: schema.identifier("installation"),
    url: schema.string(),
});

/** The view context of a page, read for the build it shows. */
const PageContext = schema.looseObject({ build: schema.string() });

/** An installation as `installations --json` lists it. */
const Installation = schema.looseObject({
    name: schema.string(),
    versionType: schema.string().nullable(),
    versionId: schema.string().nullable(),
    conditions: schema
        .record(schema.string(), schema.looseObject({ message: schema.string().exactOptional() }))
        .exactOptional(),
});

/** A build as `builds --json` lists it. */
const Build = schema.looseObject({ state: schema.string() });

/** The identity of the scenarios' commits. */
const GIT_IDENTITY = ["-c", "user.name=Ada", "-c", "user.email=ada@example.test"] as const;

/** Run git in a working tree, answering its trimmed output. */
async function git(directory: string, ...command: readonly string[]): Promise<string> {
    const ran = testHost().process.spawn(["git", "-C", directory, ...GIT_IDENTITY, ...command]);
    const [output, code] = await Promise.all([new Response(ran.stdout).text(), ran.exited]);
    expect(code).toBe(0);

    return output.trim();
}

/** Make the owner's notes package from the starter template, committed and pushed by `new`. */
async function notes() {
    // make it in the person's home directory under the owner's handle
    const terminal = await TerminalFixture.open({ NO_COLOR: "1" }, [], PUBLISHED);
    const directory = join(terminal.native.home, "notes");
    const name = `@${terminal.computer.world.owner.handle}/notes`;
    const template = ["--template", "@example/starter"];
    const made = await terminal.printed(["new", name, directory, ...template]);
    expect([made.code, made.error]).toEqual([0, ""]);

    // list the version type and directory of the notes installation
    const versions = async () => {
        const listed = await terminal.printed(["--space", "home", "installations", "--json"]);

        return Installation.array()
            .parse(JSON.parse(listed.output))
            .filter((row) => row.name === "notes")
            .map((row) => row.versionType);
    };

    return { terminal, directory, name, versions };
}

test("build a checkout's working tree at the commit its push answers, until the build ends", async () => {
    // build the new package's checkout in the owner's home
    const { terminal, directory, name } = await notes();
    const built = await terminal.printed(["--space", "home", "build", directory, "--json"]);
    expect([built.code, built.error]).toEqual([0, ""]);

    // show the build's states to its summary
    const lines = built.output.trim().split("\n");
    const summary = Summary.parse(JSON.parse(lines.at(-1) ?? ""));
    const states = lines.slice(0, -1).map((line) => Progress.parse(JSON.parse(line)).state);
    expect([built.code, built.error, states.at(-1), summary.package.name]).toEqual([
        0,
        "",
        "succeeded",
        name,
    ]);
});

test("build an organization's package in a member's own home, its repository at the organization's", async () => {
    // make the organization's widget, whose repository the organization's home keeps
    const terminal = await TerminalFixture.open({ NO_COLOR: "1" }, [], PUBLISHED);
    const directory = join(terminal.native.home, "widget");
    const template = ["--template", "@example/starter"];
    const made = await terminal.printed(["new", "@example/widget", directory, ...template]);
    expect([made.code, made.error]).toEqual([0, ""]);

    // build it in the owner's home, which leases the repository at the organization's home
    const built = await terminal.printed(["--space", "home", "build", directory, "--json"]);
    const lines = built.output.trim().split("\n");
    const states = lines.slice(0, -1).map((line) => Progress.parse(JSON.parse(line)).state);
    const summary = Summary.parse(JSON.parse(lines.at(-1) ?? ""));

    // expect it built in the owner's home
    expect([built.code, built.error, states.at(-1), summary.package.name]).toEqual([
        0,
        "",
        "succeeded",
        "@example/widget",
    ]);
});

test("develop a checkout: run its first build, run each change, and pin the running build on an interrupt", async () => {
    // develop the new package's checkout, which this computer builds and runs as the person
    const { terminal, directory } = await notes();
    const job = terminal.start(["--space", "home", "dev", directory, "--json"]);
    await job.waitLines(1);
    const { id } = Developing.parse(jsonLines(job.output())[0]);
    const first = await terminal.installed(id, (row) => row.versionType === "build");

    // change the package's source on the computer, whose watch sees it, and wait until the installation runs its build
    const { files } = terminal.computer.environment;
    const source = join(directory, "src/package.ts");
    const changed = `${await files.readTextFile(source)}\nexport const note = 1;\n`;
    await files.writeTextFile(source, changed);
    const second = await terminal.installed(
        id,
        (row) => row.versionType === "build" && row.versionId !== first.versionId,
    );

    // stop as interrupted, pinning the build the installation runs, which followed the checkout before
    job.interrupt();
    const printed = await job.printed;
    const stopped = await terminal.installed(id, (row) => row.selection.kind === "build");
    expect({
        code: [printed.code, printed.error],
        followed: first.selection.kind,
        pinned: stopped.selection,
    }).toEqual({
        code: [130, ""],
        followed: "checkout",
        pinned: { kind: "build", build: second.versionId },
    });
});

test("serve a developed view live from its working tree, reloading its page at each saved change", async () => {
    // make a package with a view from its template, without dependencies as a fresh clone has none
    const terminal = await TerminalFixture.open({ NO_COLOR: "1" }, [], PUBLISHED);
    const directory = join(terminal.native.home, "viewer");
    const name = `@${terminal.computer.world.owner.handle}/viewer`;
    const made = await terminal.printed(["new", name, directory, "--template", "@example/viewer"]);
    expect([made.code, made.error]).toEqual([0, ""]);
    await terminal.computer.environment.files.remove(join(directory, "node_modules"), {
        recursive: true,
    });

    // develop it, which installs its dependencies first
    const job = terminal.start(["--space", "home", "dev", directory, "--json"]);
    await job.waitLines(1);
    const { id, url } = Developing.parse(jsonLines(job.output())[0]);
    await terminal.installed(id, (row) => row.conditions["Ready"]?.status === "true");

    // load the page, which shows the development build and loads its entry live
    const listener = terminal.computer.computer;
    const load = async () => {
        const response = await listener.fetch(new Request(`${url}/`));
        const html = await response.text();
        const found = present(
            CONTEXT_PATTERN.exec(html)?.[1],
            `the view context of the page answered ${response.status}: ${html.slice(0, 400)}`,
        );
        const context = PageContext.parse(JSON.parse(found));

        return { build: context.build, entry: ENTRY_PATTERN.exec(html)?.[1] ?? "" };
    };
    const loaded = await load();
    const module = await listener.fetch(new Request(new URL(loaded.entry, url).href));
    await module.arrayBuffer();

    // follow the page's reload stream while the view's file is saved again, then load the page again
    const reload = `${url}/.destack/reload?build=${loaded.build}`;
    const reloading = listener.fetch(new Request(reload)).then(async (response) => ({
        status: response.status,
        events: await response.text(),
    }));
    const { files } = terminal.computer.environment;
    const page = join(directory, "src/view/page.tsx");
    const saved = (await files.readTextFile(page)).replace("<h1>Page</h1>", "<h1>Saved</h1>");
    await files.writeTextFile(page, saved);
    const { status, events } = await reloading;
    const reloaded = await load();
    job.interrupt();
    await job.printed;

    // expect the entry served live from the development build, the stream ending with a reload at the save's build
    expect({
        entry: loaded.entry,
        module: [module.status, module.headers.get("cache-control")],
        status,
        last: events.trimEnd().split("\n\n").at(-1),
        isRebuilt: reloaded.build !== loaded.build,
    }).toEqual({
        entry: "/.destack/development/output/browser/view-page.js",
        module: [200, "no-store"],
        status: 200,
        last: `event: ${RELOAD_EVENT}\ndata:`,
        isRebuilt: true,
    });
});

test("build a pushed commit again when its last build failed", async () => {
    // commit a source file that fails to compile, so every push is HEAD itself
    const { terminal, directory } = await notes();
    const { files } = terminal.native.environment;
    await files.writeTextFile(join(directory, "src/note.ts"), "export const note = ;\n");
    await git(directory, "add", "--all");
    await git(directory, "commit", "--quiet", "--message=Break the note");
    const head = await git(directory, "rev-parse", "HEAD");

    // build it once, which fails, then develop it, which pushes the same commit
    const built = await terminal.printed(["--space", "home", "build", directory, "--json"]);
    const job = terminal.start(["--space", "home", "dev", directory, "--json"]);
    await job.waitLines(1);
    const { id } = Developing.parse(jsonLines(job.output())[0]);
    await terminal.installed(id, (row) => row.conditions["Synced"]?.status === "false");
    job.interrupt();
    await job.printed;

    // find two failed builds of the commit, the one dev created again failing as the first did
    const listed = await terminal.printed([
        "--space",
        "home",
        "builds",
        "--json",
        "--where",
        `commit = ${head}`,
    ]);
    const builds = Build.array().parse(JSON.parse(listed.output));
    const mirror = /'[^']*\/\.git\/destack-build\//gu;
    const captured = terminal.computer.world.telemetry
        .take()
        .map((exception) => exception.message.replaceAll(mirror, "'<mirror>/"))
        .toSorted();
    const listedInstallations = await terminal.printed([
        "--space",
        "home",
        "installations",
        "--json",
    ]);
    const installed = Installation.array()
        .parse(JSON.parse(listedInstallations.output))
        .find((row) => row.name === "notes");

    // expect both builds failed, and the installation refusing the one it selects, reported once
    const invalid = "module '<mirror>/src/note.ts' is invalid: Unexpected token";
    const selected = installed?.versionId;
    expect({
        built: built.code,
        builds: builds.map((build) => build.state),
        captured,
        synced: installed?.conditions?.["Synced"]?.message?.replaceAll(mirror, "'<mirror>/"),
    }).toEqual({
        built: 1,
        builds: ["failed", "failed"],
        captured: [`cannot deploy build '${selected}' of 'notes': it failed: ${invalid}`],
        synced: `@destack/stack BUILD_BLOCKED: cannot deploy build '${selected}' of 'notes': it failed: ${invalid}`,
    });
});
