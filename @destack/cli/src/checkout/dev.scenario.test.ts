import { templatesHome } from "../test/home.ts";
import { Installation, installation } from "@destack/installation/object";
import { checkout } from "@destack/machine/checkout";
import { approval } from "@destack/object";
import { join } from "node:path";
import { present, schema } from "@destack/schema";
import { expect, test } from "@destack/test";
import { jsonLines, TestCli } from "../test/cli.ts";
import { TestWorld } from "@destack/machine/test";
import { DESKTOP_OBJECTS } from "@destack/desktop/server";

/** What `dev --json` prints: the installation it develops, where it answers, and its checkout. */
const Development = schema.looseObject({
    id: schema.identifier("installation"),
    space: schema.identifier("space"),
    name: schema.string(),
    url: schema.string(),
    checkout: schema.identifier("checkout"),
    machine: schema.identifier("machine"),
});

test("develop a checkout", async () => {
    // develop the checkout from the home
    const world = await TestWorld.open(templatesHome, { localObjects: DESKTOP_OBJECTS });
    const terminal = await TestCli.open(await world.open("laptop"), world.owner, { NO_COLOR: "1" });
    const directory = join(terminal.device.home, "notes");
    const packageName = `@${terminal.computer.world.owner.handle}/notes`;
    const made = await terminal.run([
        "new",
        packageName,
        directory,
        "--template",
        "@example/starter",
    ]);
    expect([made.code, made.error]).toEqual([0, ""]);
    const developed = await terminal.run(["dev", directory, "--json"]);
    expect([developed.code, developed.error]).toEqual([0, ""]);
    const development = Development.parse(jsonLines(developed.output)[0]);
    const { id, space } = development;
    const first = await terminal.installation(id, (row) => row.version?.type === "build", space);

    // change the package's declaration and wait for the next build
    const { files } = terminal.computer.environment;
    const source = join(directory, "src/package.ts");
    const changed = (await files.readTextFile(source)).replace(
        'icon: "file-dashed"',
        'icon: "file"',
    );
    await files.writeTextFile(source, changed);
    await terminal.installation(
        id,
        (row) => row.version?.type === "build" && row.version.id !== first.version?.id,
        space,
    );

    // stop developing by uninstalling, then read the machine's sandbox and the home's installations of the package
    const { name } = Development.parse(jsonLines(developed.output)[0]);
    const deleting = ["--space", space, "installation", name, "delete", "--yes", "--wait"];
    const removed = await terminal.run(deleting);
    const { home } = terminal.computer.world.owner;
    const sandbox = await terminal.device.space(terminal.login.id, "sandbox");
    const homed = await (
        await terminal.computer.machine.space(home)
    ).database
        .snapshot()
        .read(installation.table)
        .findMany({ where: { packageId: first.packageId } });

    // wait until the machine's replica drops the installation, which ends its development
    const { database } = terminal.computer.machine;
    await terminal.computer.waitUntil(database, async () => {
        const replicated = await database
            .snapshot()
            .read(installation.table)
            .findFirst({ where: { id, deletedAt: { isNull: true } } });

        return replicated === undefined;
    });

    // develop in the machine's sandbox, leaving the home without the package
    expect({
        codes: [developed.code, developed.error, removed.code, removed.error],
        isSandbox: space === sandbox && space !== home,
        homed: homed.length,
        checkout: development.checkout,
    }).toEqual({
        codes: [0, "", 0, ""],
        isSandbox: true,
        homed: 0,
        checkout: first.source.kind === "checkout" ? first.source.checkout : undefined,
    });
});

/** A folder whose access rules lack the reservation a space asks for. */
const FOLDER = `import { principal, relation } from "@destack/access";
import { space } from "@destack/account/object";
import { argument, plural, t } from "@destack/locale";
import { defineObject, field } from "@destack/object";

/** A folder. */
export const folder = defineObject({
    name: "folder",
    plural: "folders",
    title: t\`\${plural(argument("count"), { one: "folder", other: "folders" })}\`,
    scope: space,
    fields: { owner: field.reference(principal.user).caller() },
    access: { permissions: { read: relation("owner") } },
});
`;

test("report why the space refuses a build", async () => {
    // develop a package that declares nothing
    const world = await TestWorld.open(templatesHome, { localObjects: DESKTOP_OBJECTS });
    const terminal = await TestCli.open(await world.open("laptop"), world.owner, { NO_COLOR: "1" });
    const directory = join(terminal.device.home, "notes");
    const name = `@${terminal.computer.world.owner.handle}/notes`;
    const made = await terminal.run(["new", name, directory, "--template", "@example/starter"]);
    expect([made.code, made.error]).toEqual([0, ""]);

    // add a type the space refuses, and export it
    const { files } = terminal.computer.environment;
    await files.writeTextFile(join(directory, "src/object.ts"), FOLDER);
    const manifest = join(directory, "package.json");
    const exported = (await files.readTextFile(manifest)).replace(
        '"exports": {',
        '"exports": {\n        "./object": "./src/object.ts",',
    );
    await files.writeTextFile(manifest, exported);
    const source = join(directory, "src/package.ts");
    const listed = (await files.readTextFile(source))
        .replace("import { t }", 'import { folder } from "./object.ts";\nimport { t }')
        .replace('color: "gray",', 'color: "gray",\n    objects: [folder],');
    await files.writeTextFile(source, listed);

    // develop it, and expect the space's refusal
    const developed = await terminal.run(["dev", directory]);
    const refused = terminal.computer.takeRefusals().map(([code, reason]) => [code, reason]);
    const message =
        "cannot wait on installation 'notes': 'ready' failed: roles cannot grant permissions of one actor: reserve 'folder.read through owner', 'folder.list through owner'";
    expect({ code: developed.code, error: developed.error, refused }).toEqual({
        code: 1,
        error: `error  ${message}\n`,
        refused: [["PRECONDITION_FAILED", "SERVING_BLOCKED"]],
    });
});

test("wait for approval on access that a save adds", async () => {
    // develop a package that asks for nothing until it runs
    const world = await TestWorld.open(templatesHome, { localObjects: DESKTOP_OBJECTS });
    const terminal = await TestCli.open(await world.open("laptop"), world.owner, { NO_COLOR: "1" });
    const directory = join(terminal.device.home, "notes");
    const name = `@${terminal.computer.world.owner.handle}/notes`;
    const made = await terminal.run(["new", name, directory, "--template", "@example/starter"]);
    expect([made.code, made.error]).toEqual([0, ""]);
    const developed = await terminal.run(["dev", directory, "--json"]);
    expect([developed.code, developed.error]).toEqual([0, ""]);
    const { id, space } = Development.parse(jsonLines(developed.output)[0]);
    const first = await terminal.installation(id, (row) => Installation.isServed(row), space);

    // ask to read the space, then wait for the next build
    const { files } = terminal.computer.environment;
    const source = join(directory, "src/package.ts");
    const asking = (await files.readTextFile(source))
        .replace(
            'import { definePackage } from "@destack/object";',
            'import { space } from "@destack/account/object";\nimport { definePackage } from "@destack/object";',
        )
        .replace(
            'color: "gray",',
            'color: "gray",\n    capabilities: [{ name: "read", reason: t`Read the space.`, on: "install", grants: { space: { space: [space.permission("read")] } } }],',
        );
    await files.writeTextFile(source, asking);
    const held = await terminal.installation(
        id,
        (row) => row.desired?.id !== first.desired?.id && installation.progress(row) !== "waiting",
        space,
    );

    // read the approval it asks for
    const { database } = await terminal.computer.machine.space(space);
    const asked = await database
        .snapshot()
        .read(approval.table)
        .findFirst({ where: { state: "requested" } });

    // develop it again without an answer, then answer no, then yes
    const size = { columns: 100, rows: 40 };
    const unanswered = await terminal.run(["dev", directory, "--json"]);
    const refused = await terminal.run(["dev", directory], { stdin: "no\n", terminal: size });
    const approved = await terminal.run(["dev", directory], { stdin: "yes\n", terminal: size });
    const served = await terminal.installation(id, () => true, space);

    // ask for more, and reject that
    await files.writeTextFile(
        source,
        asking.replace(
            'space.permission("read")',
            'space.permission("read"), space.permission("manage")',
        ),
    );
    await terminal.installation(id, (row) => row.desired?.id !== served.desired?.id, space);
    await terminal.run(["dev", directory, "--json"]);
    const more = await database
        .snapshot()
        .read(approval.table)
        .findFirst({ where: { state: "requested" } });
    const decision = ["approval", present(more, "the second approval").id, "reject"];
    const rejecting = await terminal.run(["--space", space, ...decision]);
    const rejected = await terminal.run(["dev", directory]);
    const refusals = terminal.computer.takeRefusals().map(([, reason]) => reason);

    // expect it to wait while the first build runs and serves
    expect({
        cause: installation.cause(held)?.condition?.reason,
        steps: held.plan?.steps.map((step) => step.detail),
        deployed: held.deployed?.id,
        current: held.current?.id,
    }).toEqual({
        cause: "AwaitingApproval",
        steps: ["request read on space"],
        deployed: first.desired?.id,
        current: first.desired?.id,
    });

    // expect the question with its step, and the installation current once approved
    const blocked =
        "cannot wait on installation 'notes': waiting for approval of 1 step, so approve it with 'destack approvals'";
    const failure = {
        code: "PRECONDITION_FAILED",
        message: blocked,
        causes: [],
        data: { approval: asked?.id },
    };
    const question =
        "         ?  installation 'notes' waits for approval:\n  - request read on space\nApprove it? yes/no: ";
    expect({
        unanswered: [unanswered.code, unanswered.error],
        refused: [refused.code, refused.error],
        approved: [approved.code, approved.error, approved.output.split("\n").at(-2)],
        progress: installation.progress(served),
        rejecting: [rejecting.code, rejecting.error],
        rejected: [rejected.code, rejected.error.replace(/[0-9a-f]{64}/u, "<digest>")],
        refusals: [...new Set(refusals)],
    }).toEqual({
        unanswered: [1, `${JSON.stringify({ error: failure })}\n`],
        refused: [1, `${question}     error  ${blocked}\n`],
        approved: [0, question, "     Ready  installation 'notes'"],
        progress: "current",
        rejecting: [0, ""],
        rejected: [
            1,
            "error  cannot wait on installation 'notes': 'deployed' failed: @destack/installation PLAN_BLOCKED: cannot approve plan '<digest>': was rejected, so change the installation for another plan\n",
        ],
        refusals: ["PLAN_BLOCKED"],
    });
});

test("record failed syncs on the checkout and its installation", async () => {
    // make a package with a view from its template, without dependencies
    const world = await TestWorld.open(templatesHome, { localObjects: DESKTOP_OBJECTS });
    const terminal = await TestCli.open(await world.open("laptop"), world.owner, { NO_COLOR: "1" });
    const directory = join(terminal.device.home, "viewer");
    const name = `@${terminal.computer.world.owner.handle}/viewer`;
    const made = await terminal.run(["new", name, directory, "--template", "@example/viewer"]);
    expect([made.code, made.error]).toEqual([0, ""]);
    const { files } = terminal.computer.environment;
    await files.remove(join(directory, "node_modules"), { recursive: true });

    // develop it until it runs
    const developed = await terminal.run(["dev", directory, "--json"]);
    expect([developed.code, developed.error]).toEqual([0, ""]);
    const developing = Development.parse(jsonLines(developed.output)[0]);
    const { id, space, machine } = developing;
    await terminal.installation(id, (row) => installation.progress(row) === "current", space);
    const synced = async () => {
        const row = await terminal.device
            .machine()
            .checkout.get({ scope: machine, id: developing.checkout });
        const cause = checkout.cause(row)?.condition ?? null;

        return {
            isSynced: cause === null,
            reason: cause?.reason ?? null,
            message: cause?.message ?? "",
        };
    };

    // save a declaration that does not parse, then save it as it was, keeping each sync seen
    const view = join(directory, "src/view/view.ts");
    const source = await files.readTextFile(view);
    const { simulation } = terminal.computer.world;
    let seen = await synced();
    await files.writeTextFile(view, `${source}export const broken = ;\n`);
    await simulation.until(async () => (seen = await synced()).reason !== null);
    const failed = seen;
    const stopped = await terminal.installation(
        id,
        (row) => row.failure !== null && installation.progress(row) === "failed",
        space,
    );
    const broken = await terminal.run(["dev", directory, "--json"]);
    await files.writeTextFile(view, source);
    await simulation.until(async () => (seen = await synced()).isSynced);
    const recovered = seen;
    const resumed = await terminal.installation(
        id,
        (row) => row.failure === null && installation.progress(row) === "current",
        space,
    );

    // expect the failure naming the file and position, then the recovery
    const failure = `declaration evaluation of '${name}' is invalid: failed with 'src/view/view.ts:21:23: Unexpected token'`;
    expect([failed, recovered]).toEqual([
        {
            isSynced: false,
            reason: "INSPECTION_INVALID",
            message: `@destack/build INSPECTION_INVALID: ${failure}`,
        },
        { isSynced: true, reason: null, message: "" },
    ]);

    // expect developing it meanwhile to fail with the same
    const stopping = `cannot wait on installation 'viewer': 'deployed' failed: ${failure}`;
    const refusal = { code: "PRECONDITION_FAILED", message: stopping, causes: [] };
    expect([broken.code, broken.error]).toEqual([1, `${JSON.stringify({ error: refusal })}\n`]);

    // expect the installation to record the failure and show it as its cause, then serve again
    const causes = [stopped, resumed].map((row) => installation.cause(row)?.condition ?? null);
    expect([
        [stopped.failure, causes[0]?.reason ?? null, causes[0]?.message ?? ""],
        [resumed.failure, causes[1]?.reason ?? null, causes[1]?.message ?? ""],
    ]).toEqual([
        [
            {
                code: "BAD_REQUEST",
                domain: "@destack/build",
                reason: "INSPECTION_INVALID",
                message: failure,
            },
            "CheckoutFailed",
            failure,
        ],
        [null, null, ""],
    ]);
});
