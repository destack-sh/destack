import { templatesHome } from "../test/home.ts";
import { join } from "node:path";
import { present, schema } from "@destack/schema";
import { expect, test } from "@destack/test";
import { TestCli } from "../test/cli.ts";
import { open } from "../test/catalog.ts";
import { HOME, TestWorld } from "@destack/machine/test";
import { currentLogin } from "@destack/account/native";
import { Account, organization, space } from "@destack/account/object";
import { Role } from "@destack/access";
import accountPackage from "@destack/account/package";
import objectPackage from "@destack/object/package";
import { Scope } from "@destack/sync";
import { DESKTOP_OBJECTS } from "@destack/desktop/server";

/** A printed build's state. */
const Progress = schema.looseObject({ state: schema.string() });

/** A printed build's summary. */
const Summary = schema.looseObject({
    space: schema.string(),
    package: schema.looseObject({ name: schema.string() }),
});

/** A printed publish: its releases, or its refusal. */
const Answer = schema.looseObject({
    releases: schema
        .array(schema.looseObject({ package: schema.looseObject({ name: schema.string() }) }))
        .exactOptional(),
    error: schema.looseObject({ message: schema.string() }).exactOptional(),
});

/** The email of the organization's admin. */
const ADMIN_EMAIL = "admin@example.test";

test("build an organization's package", async () => {
    // make the organization's widget, whose repository the organization's home keeps
    const terminal = await open(templatesHome);
    const directory = join(terminal.device.home, "widget");
    const template = ["--template", "@example/starter"];
    const made = await terminal.run(["new", "@example/widget", directory, ...template]);
    expect([made.code, made.error]).toEqual([0, ""]);

    // build it in the owner's home, which leases the repository at the organization's home
    const built = await terminal.run(["--space", "home", "build", directory, "--json"]);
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

test("publish an organization's package", async () => {
    // found an organization, and invite an admin
    const world = await TestWorld.open(templatesHome, { localObjects: DESKTOP_OBJECTS });
    const computer = await world.computer(HOME);
    const { owner, universe } = world;
    const founded = await owner
        .client(accountPackage)
        .organization.create({ name: "Acme", handle: "acme", regionId: "eu" });
    const login = await computer.signIn(ADMIN_EMAIL);
    const admin = await universe.signIn(ADMIN_EMAIL);
    const invitation = await owner.client(objectPackage).invitation.create({
        object: organization.reference(Scope.universe.id, founded.id),
        relation: "admin",
        subject: admin.subject,
    });
    await admin
        .client(objectPackage)
        .invitation.accept({ scope: Scope.universe.id, id: invitation.id });
    await universe.simulation.idle();

    // make its widget as the admin
    const terminal = await TestCli.open(computer, admin, { NO_COLOR: "1" });
    await terminal.device.set(currentLogin, login.id);
    const directory = join(terminal.device.home, "widget");
    const template = ["--template", "@example/starter"];
    const made = await terminal.run(["new", "@acme/widget", directory, ...template]);
    const publish = async (address: string) => {
        const published = await terminal.run([
            "--space",
            address,
            "publish",
            directory,
            "--yes",
            "--json",
        ]);
        const last = Answer.parse(JSON.parse(lastLine(published.output || published.error)));

        return last.error?.message ?? last.releases?.map((each) => each.package.name);
    };

    // publish it from the organization's home before and after they own the space
    const refused = await publish("@acme");
    await owner.client(objectPackage).relationship.create({
        object: space.reference(founded.payer, Account.home(founded.payer)),
        role: Role.OWNER,
        subject: admin.subject,
    });
    await universe.simulation.idle();
    const shared = await publish("@acme");

    expect({ made: [made.code, made.error], refused, shared }).toEqual({
        made: [0, ""],
        refused: `permission 'build.create' is forbidden: user 'universe/${admin.id}' cannot create a new build in '${Account.home(founded.payer)}'`,
        shared: ["@acme/widget"],
    });
});

/** Read the last line a command printed. */
function lastLine(printed: string): string {
    return present(printed.trim().split("\n").at(-1), "the printed line");
}
