import { notebooksHome } from "../test/home.ts";
import { FIXTURE_RELEASE } from "@destack/machine/computer/test";
import { schema } from "@destack/schema";
import { expect, test } from "@destack/test";
import { jsonLines, TestCli } from "../test/cli.ts";
import { HOME, TestWorld } from "@destack/machine/test";
import { DESKTOP_OBJECTS } from "@destack/desktop/object";

/** A printed installation. */
const Installed = schema.object({
    id: schema.identifier("installation"),
    name: schema.string(),
    package: schema.string(),
    version: schema.string(),
    follows: schema.string().nullable(),
});

/** The printed statuses of an installation, as far as the scenario reads them. */
const Statuses = schema.array(
    schema.looseObject({
        version: schema.string(),
        installation: schema.looseObject({
            current: schema.looseObject({ id: schema.string() }).nullable(),
        }),
    }),
);

/** The printed activities of the space's history, as far as the scenario reads them. */
const Activities = schema.array(
    schema.looseObject({
        parent: schema.looseObject({ type: schema.string(), id: schema.string() }),
        fields: schema.array(schema.string()),
        changes: schema.number(),
    }),
);

/** The printed calls of the space's call log, by method. */
const Calls = schema.array(
    schema.looseObject({ data: schema.looseObject({ method: schema.string() }) }),
);

/** Read the identifier and name of the last installation a command printed. */
function identify(printed: { readonly output: string }) {
    const { id, name } = Installed.parse(jsonLines(printed.output).at(-1));

    return [id, name];
}

test("install, reinstall, place and trust an app", async () => {
    // open the owner's home, the notebooks published by their example organization
    const world = await TestWorld.open(notebooksHome, { localObjects: DESKTOP_OBJECTS });
    const terminal = await TestCli.open(await world.computer(HOME), world.owner, { NO_COLOR: "1" });
    const run = (words: readonly string[]) => terminal.printed(["--space", "home", ...words]);

    // install the latest release in the owner's home, which returns once the home serves it
    const installing = await run(["install", "@example/notebooks", "--json"]);
    const lines = jsonLines(installing.output);
    const installed = Installed.parse(lines.at(-1));
    const statuses = Statuses.parse(lines.slice(0, -1));
    const served = await terminal.installation(installed.id, () => true);

    // watch the notebooks while creating one, then stop the watch
    const watching = terminal.start(["--space", "home", "notebooks", "--watch", "--json"]);
    await watching.waitLines(1);
    const created = await run(["notebook", "create", "--title", "Plans", "--json"]);
    await watching.waitLines(2);
    watching.interrupt();
    const watched = await watching.printed;
    const calls = Calls.parse(JSON.parse((await run(["calls", "--json"])).output));
    const history = await run(["object:activities", "--json"]);
    const activities = Activities.parse(JSON.parse(history.output));
    const notebook = schema.looseObject({ id: schema.string() }).parse(JSON.parse(created.output));

    // install again under no name and under another
    const again = await run(["install", "@example/notebooks", "--json"]);
    const renamed = await run(["install", "@example/notebooks", "--name", "journal"]);

    // place and trust the installation each way, refusing a missing parent and both options at once
    const placement = async () => {
        const listed = schema
            .array(
                schema.looseObject({
                    id: schema.string(),
                    name: schema.string(),
                    kind: schema.string(),
                    parent: schema.looseObject({ id: schema.string() }).nullable(),
                    trust: schema.string(),
                }),
            )
            .parse(JSON.parse((await run(["installations", "--json"])).output));
        const notebooks = listed.find(({ name }) => name === "notebooks");
        const parent = listed.find(({ id }) => id === notebooks?.parent?.id);

        return [notebooks?.kind, parent?.name ?? null, notebooks?.trust];
    };
    const kept = await placement();
    await run(["install", "@example/notebooks", "--no-parent", "--json"]);
    const top = await placement();
    await run(["install", "@example/notebooks", "--parent", "home", "--json"]);
    const below = await placement();
    const missing = await run(["install", "@example/notebooks", "--parent", "journal"]);
    const both = await run(["install", "@example/notebooks", "--parent", "home", "--no-parent"]);

    // trust it, which imports its server into the space's process, then isolate it again
    const imports = () =>
        terminal
            .spans("destack.space.serve.import")
            .filter((span) => span.attributes["destack.id"] === installed.id).length;
    const before = imports();
    await run(["install", "@example/notebooks", "--trusted", "--json"]);
    const trusted = await placement();
    await expect.poll(imports).toBe(before + 1);
    const trustedCall = await run(["notebooks", "--json"]);
    await run(["install", "@example/notebooks", "--json"]);
    const still = await placement();
    await run(["install", "@example/notebooks", "--untrusted", "--json"]);
    const untrusted = await placement();
    const untrustedCall = await run(["notebooks", "--json"]);
    const trusts = await run(["install", "@example/notebooks", "--trusted", "--untrusted"]);

    // install once the home serves the revision, show no notebooks then the created one, and log its call and its history
    expect({
        installing: [installing.code, installing.error],
        again: [again.code, identify(again)],
        renamed: [renamed.code, renamed.error],
        placements: { kept, top, below, trusted, still, untrusted },
        missing: [missing.code, missing.error],
        both: [both.code, both.error],
        trusts: [trusts.code, trusts.error],
        imported: imports() - before,
        trustedCall: [trustedCall.code, trustedCall.error],
        untrustedCall: [untrustedCall.code, untrustedCall.error],
        followed: [
            installed.follows,
            statuses.at(-1)?.version,
            statuses.at(-1)?.installation.current?.id,
        ],
        served: served.current?.id,
        installed,
        version: installed.version,
        watched: [watched.code, jsonLines(watched.output), watched.error],
        calls: calls
            .map((call) => call.data.method)
            .filter((method) => method.split(".")[0] === "notebook"),
        activities: activities.map(({ parent, fields, changes }) => ({
            parent: { type: parent.type, id: parent.id },
            fields,
            changes,
        })),
    }).toEqual({
        installing: [0, ""],
        // answer a plain reinstall with the same installation, and refuse it under another name
        again: [0, identify(installing)],
        renamed: [
            1,
            "error  installation 'notebooks' already exists: it is the package's one installation in the space, so leave --name out\n",
        ],
        // place it below home and untrusted by default, keep both on a plain install, and change them as asked
        placements: {
            kept: ["manual", "home", "untrusted"],
            top: ["manual", null, "untrusted"],
            below: ["manual", "home", "untrusted"],
            trusted: ["manual", "home", "trusted"],
            still: ["manual", "home", "trusted"],
            untrusted: ["manual", "home", "untrusted"],
        },
        missing: [
            1,
            "error  installation 'journal' not found: place 'notebooks' below an installation of the space\n",
        ],
        both: [2, "error  option '--no-parent' is invalid: '--parent' gives the option a value\n"],
        trusts: [2, "error  options are invalid: use --trusted or --untrusted\n"],
        // import its server once while trusted, and answer calls in the process and isolated
        imported: 1,
        trustedCall: [0, ""],
        untrustedCall: [0, ""],
        // follow the latest release, showing the installation until the space serves its revision
        followed: ["latest", "latest · updates automatically", served.desired?.id],
        served: served.desired?.id,
        installed: {
            id: installed.id,
            follows: "latest",
            name: "notebooks",
            package: "@example/notebooks",
            version: installed.version,
        },
        // install the release the run built the fixture at
        version: FIXTURE_RELEASE,
        watched: [130, [[], [JSON.parse(created.output)]], ""],
        calls: ["notebook.create"],
        // record the creation as one activity on the notebook, with the fields it wrote
        activities: [
            {
                parent: { type: "notebook", id: notebook.id },
                fields: ["owner", "title"],
                changes: 1,
            },
        ],
    });
});

test("uninstall and purge", async () => {
    // install the example notebooks in the owner's home
    const world = await TestWorld.open(notebooksHome, { localObjects: DESKTOP_OBJECTS });
    const terminal = await TestCli.open(await world.computer(HOME), world.owner, { NO_COLOR: "1" });
    const run = (words: readonly string[]) => terminal.printed(["--space", "home", ...words]);
    const names = async () =>
        schema
            .array(schema.looseObject({ name: schema.string() }))
            .parse(JSON.parse((await run(["installations", "--json"])).output))
            .map(({ name }) => name);
    await run(["install", "@example/notebooks", "--json"]);
    const before = await names();

    // refuse its delete, its uninstall and its purge unconfirmed, uninstall it once confirmed, then by its name again
    const deleting = await run(["installation", "notebooks", "delete"]);
    const unconfirmed = await run(["uninstall", "@example/notebooks"]);
    const unpurged = await run(["uninstall", "@example/notebooks", "--purge"]);
    const uninstalling = await run(["uninstall", "@example/notebooks", "--yes"]);
    const after = await names();
    const again = await run(["uninstall", "notebooks", "--yes"]);

    // install it again, and uninstall it with its data once the person takes the step-up its purge asks
    await run(["install", "@example/notebooks", "--json"]);
    const purging = terminal.start([
        "--space",
        "home",
        "uninstall",
        "notebooks",
        "--purge",
        "--yes",
    ]);
    await world.simulation.waitUntil(
        () => terminal.opened().length > 0,
        world.simulation.clock.now() + 60_000,
    );
    const [page] = terminal.opened();
    const back = await world.universe.approve(page ?? "", world.owner);
    // return the browser to the device's redirect, whose answer the simulated network may drop as it closes
    await terminal.computer.browse(new Request(back)).then(
        (answered) => answered.body?.cancel(),
        () => undefined,
    );
    const purged = await purging.printed;

    // purge its data again, unconfirmed and confirmed, within the stepped-up sign-in
    const refused = await run(["purge", "@example/notebooks"]);
    const repurged = await run(["purge", "@example/notebooks", "--yes"]);
    const { home } = world.owner;
    expect({
        deleting: [deleting.code, deleting.error],
        unconfirmed: [unconfirmed.code, unconfirmed.error],
        unpurged: [unpurged.code, unpurged.error],
        uninstalling: [uninstalling.code, uninstalling.output, uninstalling.error],
        removed: before.filter((name) => !after.includes(name)),
        again: [again.code, again.error],
        purged: [purged.code, purged.output, purged.error],
        refused: [refused.code, refused.error],
        repurged: [repurged.code, repurged.output, repurged.error],
    }).toEqual({
        deleting: [
            1,
            "error  cannot run 'delete' on 'notebooks': cannot be undone, so confirm it with --yes\n",
        ],
        unconfirmed: [
            1,
            "error  cannot uninstall 'notebooks': deletes its resources, so confirm it with --yes\n",
        ],
        unpurged: [
            1,
            "error  cannot uninstall 'notebooks': deletes its resources and its data, so confirm it with --yes\n",
        ],
        uninstalling: [0, "Uninstalled  installation 'notebooks'\n", ""],
        removed: ["notebooks"],
        again: [1, `error  installation 'notebooks' of '${home}' not found\n`],
        purged: [
            0,
            "Uninstalled  installation 'notebooks' and its data\n",
            `Waiting  for you to confirm it is you\nOpening  ${page ?? ""}\n`,
        ],
        refused: [
            1,
            "error  cannot purge '@example/notebooks': cannot be undone, so confirm it with --yes\n",
        ],
        repurged: [0, "Purged  the data of '@example/notebooks'\n", ""],
    });
});
