import { notebooksHome } from "../test/home.ts";
import { FIXTURE_RELEASE } from "@destack/machine/computer/test";
import { type JsonObject, present, schema } from "@destack/schema";
import { expect, test } from "@destack/test";
import { jsonLines, TestCli } from "../test/cli.ts";
import { HOME, TestWorld } from "@destack/machine/test";
import { DESKTOP_OBJECTS } from "@destack/desktop/server";
import { Installation, installation } from "@destack/installation/object";
import { call, revision } from "@destack/object";
import { Table } from "@destack/db";

/** Read the rows a list prints as JSON, through their table. */
function rows<Definition extends Table>(table: Definition, printed: unknown) {
    return schema
        .array(schema.jsonObject())
        .parse(printed)
        .map((row) => Table.parse(table, row));
}

/** Read what a command printed, without the conditions it waited on. */
function linesOf(output: string): string[] {
    return output.split("\n").filter((line) => !line.startsWith("Waiting"));
}

/** Write the options that set an installation's source and wait on it. */
function sourceOptions(value: JsonObject): string[] {
    return ["--input", JSON.stringify({ source: value }), "--wait"];
}

/** Write a batch as NDJSON. */
function jsonLinesOf(batch: readonly JsonObject[]): string {
    return batch.map((item) => JSON.stringify(item)).join("\n");
}

/** Read each installation's name, whether it is served and why it waits. */
function progress(found: unknown) {
    return rows(installation.table, found).map((row) => [
        row.name,
        row.current !== null,
        installation.cause(row)?.condition?.reason,
    ]);
}

/** Install three apps in a batch and wait, the second at a release nobody published. */
async function installBatch(write: (batch: readonly JsonObject[]) => string, json: boolean) {
    // publish three apps
    const world = await TestWorld.open(notebooksHome, { localObjects: DESKTOP_OBJECTS });
    const computer = await world.computer(HOME);
    const terminal = await TestCli.open(computer, world.owner, { NO_COLOR: "1" });
    await terminal.publish("notes");
    await terminal.publish("viewer");
    const run = (words: readonly string[]) => terminal.run(["--space", "home", ...words]);
    const identify = async (name: string) => {
        const { output } = await run(["packages", `@example/${name}`, "--json"]);

        return schema.looseObject({ id: schema.string() }).parse(JSON.parse(output)).id;
    };

    // install them at once, the second at a release nobody published
    const missing = { kind: "release", version: "2020.1.0" };
    const input = write([
        { packageId: await identify("notebooks"), name: "notebooks" },
        { packageId: await identify("notes"), name: "notes", source: missing },
        { packageId: await identify("viewer"), name: "viewer" },
    ]);
    const options = ["--input", input, "--wait", ...(json ? ["--json"] : [])];
    const { code, output, error } = await run(["installations", "new", ...options]);

    // read the identifiers the installations have
    const listed = await run(["installations", "--json"]);
    const installed = rows(installation.table, JSON.parse(listed.output));
    const ids = new Map(installed.map(({ name, id }) => [name, id]));

    return { code, output, error, ids };
}

test("install, update and place an app", async () => {
    // open the owner's home, the notebooks published by their example organization
    const world = await TestWorld.open(notebooksHome, { localObjects: DESKTOP_OBJECTS });
    const terminal = await TestCli.open(await world.computer(HOME), world.owner, { NO_COLOR: "1" });
    const run = (words: readonly string[]) => terminal.run(["--space", "home", ...words]);
    const install = ["installations", "new", "--package-id", "@example/notebooks"];

    // install the latest release below home, which returns once the home serves it
    const installing = await run([...install, "--name", "notebooks", "--parent", "home", "--wait"]);
    const installed = rows(
        installation.table,
        JSON.parse((await run(["installations", "--json"])).output),
    ).find(({ name }) => name === "notebooks");
    const { id } = present(installed, "the notebooks installation");
    const served = await terminal.installation(id, () => true);

    // watch the notebooks while creating one, then stop the watch
    const watching = terminal.start(["--space", "home", "notebooks", "--watch", "--json"]);
    await watching.waitLines(1);
    const created = await run(["notebook", "create", "--title", "Plans", "--json"]);
    await watching.waitLines(2);
    watching.interrupt();
    const watched = await watching.result;
    const calls = schema
        .array(call.schema.read)
        .parse(JSON.parse((await run(["calls", "--json"])).output));

    // refuse to watch the calls in the log
    const callWatch = await run(["calls", "--watch", "--json"]);
    const history = await run(["object:revisions", "--json"]);
    const revisions = rows(revision.table, JSON.parse(history.output));
    const notebook = schema.looseObject({ id: schema.string() }).parse(JSON.parse(created.output));

    // install it again, then under another name
    const again = await run([...install, "--name", "notebooks"]);
    const renamed = await run([...install, "--name", "journal"]);

    // pin a release, then follow the latest channel again
    const release = { kind: "release", version: FIXTURE_RELEASE };
    const pinned = await run(["installation", "notebooks", "update", ...sourceOptions(release)]);
    const latest = { kind: "channel", channel: "latest" };
    const followed = await run(["installation", "notebooks", "update", ...sourceOptions(latest)]);
    const servedAgain = await terminal.installation(id, () => true);

    // place the installation each way, refusing a missing parent
    const placement = async () => {
        const printed = (await run(["installations", "--json"])).output;
        const installations = rows(installation.table, JSON.parse(printed));
        const notebooks = installations.find(({ name }) => name === "notebooks");
        const parent = installations.find((each) => each.id === notebooks?.parent?.id);

        return parent?.name ?? null;
    };
    const kept = await placement();
    await run(["installation", "notebooks", "update", "--parent", "null"]);
    const top = await placement();
    await run(["installation", "notebooks", "update", "--parent", "home"]);
    const below = await placement();
    const missing = await run(["installation", "notebooks", "update", "--parent", "journal"]);

    // install once the home serves the revision, show no notebooks then the created one, and log its call and its history
    expect({
        installing: [installing.code, linesOf(installing.output), installing.error],
        again: [again.code, again.error],
        renamed: [renamed.code, renamed.error],
        pinned: [pinned.code, pinned.output, pinned.error],
        followed: [followed.code, linesOf(followed.output), followed.error],
        placements: { kept, top, below },
        missing: [missing.code, missing.error],
        source: installed?.source,
        served: served.current?.id,
        servedAgain: [servedAgain.generation, Installation.isServed(servedAgain)],
        watched: [watched.code, jsonLines(watched.output), watched.error],
        callWatch: [callWatch.code, callWatch.error],
        calls: calls
            .map((each) => schema.string().parse(each["method"]))
            .filter((method) => method.split(".")[0] === "notebook"),
        revisions: revisions.map(({ parent, kind, fields, changes }) => ({
            parent: { type: parent.type, id: parent.id },
            kind,
            fields: Object.keys(fields),
            changes,
        })),
    }).toEqual({
        // install it and wait until the home serves it
        installing: [0, [`Created  installation 'notebooks' ${id}`, ""], ""],
        // refuse a second installation of the package, by any name
        again: [
            1,
            "error  'installation' with the same 'scope and packageId' already exists\nreason  @destack/object OBJECT_EXISTS\n",
        ],
        renamed: [
            1,
            "error  'installation' with the same 'scope and packageId' already exists\nreason  @destack/object OBJECT_EXISTS\n",
        ],
        // pin the release, then follow the latest channel again
        pinned: [0, `Updated  installation 'notebooks' ${id}\n`, ""],
        followed: [0, [`Updated  installation 'notebooks' ${id}`, ""], ""],
        // place it below home as asked, then at the top, then below home again
        placements: { kept: "home", top: null, below: "home" },
        missing: [
            1,
            "error  installation 'journal' not found\nreason  @destack/object OBJECT_NOT_FOUND\n",
        ],
        // follow the latest channel by default
        source: { kind: "channel", channel: "latest" },
        served: served.desired?.id,
        servedAgain: [3, true],
        watched: [130, [[], [JSON.parse(created.output)]], ""],
        callWatch: [
            2,
            `${JSON.stringify({
                error: {
                    code: "BAD_REQUEST",
                    message:
                        "option '--watch' is invalid: 'calls' live only in the log, so list them without it",
                    causes: [],
                },
            })}\n`,
        ],
        calls: ["notebook.create"],
        // record the creation as one revision on the notebook, with the fields it wrote
        revisions: [
            {
                parent: { type: "notebook", id: notebook.id },
                kind: "create",
                fields: ["owner", "title"],
                changes: 1,
            },
        ],
    });
});

test("delete an installation and purge its data", async () => {
    // install the example notebooks in the owner's home
    const world = await TestWorld.open(notebooksHome, { localObjects: DESKTOP_OBJECTS });
    const terminal = await TestCli.open(await world.computer(HOME), world.owner, { NO_COLOR: "1" });
    const run = (words: readonly string[]) => terminal.run(["--space", "home", ...words]);
    const listed = async () =>
        rows(installation.table, JSON.parse((await run(["installations", "--json"])).output));
    const names = async () => (await listed()).map(({ name }) => name);
    const install = ["installations", "new", "--package-id", "@example/notebooks"];
    await run([...install, "--name", "notebooks", "--wait"]);
    const before = await names();
    const notebooks = (await listed()).find(({ name }) => name === "notebooks");

    // refuse its delete unconfirmed, delete it once confirmed, then again
    const deleting = await run(["installation", "notebooks", "delete"]);
    const uninstalling = await run(["installation", "notebooks", "delete", "--yes", "--wait"]);
    const after = await names();
    const again = await run(["installation", "notebooks", "delete", "--yes"]);

    // refuse a purge of its data unconfirmed, purge once the person takes the step-up it asks
    const purge = ["database", "main", "purge", "--package-id", "@example/notebooks", "--json"];
    const unconfirmed = await run(purge);
    const purging = terminal.start(["--space", "home", ...purge, "--yes"]);
    await world.simulation.until(() => terminal.links().length > 0, 60_000);
    const [page] = terminal.links();
    const back = await world.universe.approve(page ?? "", world.owner);
    // return the browser to the device's redirect, whose answer the simulated network may drop as it closes
    await terminal.computer.browse(new Request(back)).then(
        (answered) => answered.body?.cancel(),
        () => undefined,
    );
    const purged = await purging.result;
    expect({
        deleting: [deleting.code, deleting.error],
        uninstalling: [uninstalling.code, uninstalling.output, uninstalling.error],
        removed: before.filter((name) => !after.includes(name)),
        again: [again.code, again.error],
        unconfirmed: unconfirmed.code,
        purged: [
            purged.code,
            schema.looseObject({ name: schema.string() }).parse(JSON.parse(purged.output)).name,
            purged.error,
        ],
    }).toEqual({
        deleting: [1, "error  cannot run 'delete' on 'notebooks': confirm it with --yes\n"],
        uninstalling: [0, `Deleted  installation 'notebooks' ${notebooks?.id}\n`, ""],
        removed: ["notebooks"],
        again: [
            1,
            "error  installation 'notebooks' not found\nreason  @destack/object OBJECT_NOT_FOUND\n",
        ],
        unconfirmed: 1,
        purged: [0, "main", `Waiting  for you to confirm it is you\nOpening  ${page ?? ""}\n`],
    });
});

test("print an installation as JSON once its wait ends", async () => {
    // install the example notebooks and wait
    const world = await TestWorld.open(notebooksHome, { localObjects: DESKTOP_OBJECTS });
    const terminal = await TestCli.open(await world.computer(HOME), world.owner, { NO_COLOR: "1" });
    const run = (words: readonly string[]) => terminal.run(["--space", "home", ...words]);
    const listed = async () => {
        const { output } = await run(["installations", "--json"]);
        const installations = schema.array(schema.jsonObject()).parse(JSON.parse(output));

        return installations.find(({ name }) => name === "notebooks");
    };
    const waiting = ["--wait", "--json"];
    const install = ["installations", "new", "--package-id", "@example/notebooks"];
    const installing = await run([...install, "--name", "notebooks", ...waiting]);
    const installed = await listed();

    // wait for a release that nobody published
    const source = JSON.stringify({ source: { kind: "release", version: "2020.1.0" } });
    const update = ["installation", "notebooks", "update", "--input", source];
    const failing = await run([...update, ...waiting]);
    const failed = await listed();
    const error = {
        code: "PRECONDITION_FAILED",
        message:
            "cannot wait on installation 'notebooks': waiting for release '2020.1.0' to be published",
        causes: [],
    };
    expect({
        installing: [installing.code, jsonLines(installing.output), installing.error],
        failing: [failing.code, jsonLines(failing.output), failing.error],
    }).toEqual({
        installing: [0, [installed], ""],
        failing: [1, [failed], `${JSON.stringify({ error })}\n`],
    });
});

test("print every installation of a batch whose wait fails", async () => {
    // install three apps in a batch, the second at a release nobody published
    const array = await installBatch(JSON.stringify, true);
    const stream = await installBatch(jsonLinesOf, true);
    const person = await installBatch(jsonLinesOf, false);

    // show a program the first served, the second waiting and the third as created
    const message =
        "cannot wait on installation 'notes': waiting for release '2020.1.0' to be published";
    const failure = { error: { code: "PRECONDITION_FAILED", message, causes: [] } };
    const installed = [
        ["notebooks", true, undefined],
        ["notes", false, "WaitingForRelease"],
        ["viewer", false, undefined],
    ];
    const created = ["notebooks", "notes", "viewer"].map(
        (name) => `Created  installation '${name}' ${person.ids.get(name)}`,
    );
    expect({
        array: [array.code, progress(JSON.parse(array.output)), jsonLines(array.error)],
        stream: [stream.code, progress(jsonLines(stream.output)), jsonLines(stream.error)],
        person: [person.code, linesOf(person.output), person.error],
    }).toEqual({
        array: [1, installed, [failure]],
        stream: [1, installed, [failure]],
        person: [1, [...created, ""], `error  ${message}\n`],
    });
});

test("read a package by its name", async () => {
    // open the owner's home
    const world = await TestWorld.open(notebooksHome, { localObjects: DESKTOP_OBJECTS });
    const terminal = await TestCli.open(await world.computer(HOME), world.owner, { NO_COLOR: "1" });
    const run = (words: readonly string[]) => terminal.run(["--space", "home", ...words]);

    // read a known name and an unknown name
    const read = await run(["packages", "@example/notebooks", "--json"]);
    const unknown = await run(["packages", "@example/nothing"]);

    // expect the package and a refusal
    expect({
        read: [
            read.code,
            read.error,
            schema
                .looseObject({ name: schema.string() })
                .safeParse(JSON.parse(read.output || "null")).data?.name,
        ],
        unknown: [unknown.code, unknown.error],
    }).toEqual({
        read: [0, "", "notebooks"],
        unknown: [
            1,
            "error  'package' with key '@example/nothing' not found\nreason  @destack/object REFERENCE_NOT_FOUND\n",
        ],
    });
});
