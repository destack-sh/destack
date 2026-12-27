import accountPackage from "@destack/account/package";
import { currentLogin, currentSpace } from "@destack/account/native";
import { Account } from "@destack/account/object";
import { OWNER_EMAIL } from "@destack/machine/computer/test";
import { schema } from "@destack/schema";
import { setImmediate } from "node:timers/promises";
import { expect, test } from "@destack/test";
import { TestCli } from "../test/cli.ts";
import { HOME, TestWorld } from "@destack/machine/test";
import { DESKTOP_OBJECTS } from "@destack/desktop/server";
import * as scenarios from "@destack/machine/scenario";

/** The email of a second person signed in on the computer. */
const OTHER_EMAIL = "bea@example.test";

/** A printed login's name, status and space. */
const Person = schema.looseObject({
    name: schema.string(),
    status: schema.string(),
    space: schema.string().nullable(),
});

/** A printed list of spaces, by name. */
const Listed = schema.array(schema.looseObject({ name: schema.string() }));

/** Type a mailed code as it was mailed. */
function typed(code: string): string {
    return code;
}

test("sign in by mailed code", async () => {
    // sign the owner in again, then a minute later once more after they switched to a space
    const world = await TestWorld.open(scenarios.home, { localObjects: DESKTOP_OBJECTS });
    const terminal = await TestCli.open(await world.computer(HOME), world.owner);
    const { device } = terminal;
    const first = await terminal.signIn(["login", "--email", OWNER_EMAIL], OWNER_EMAIL, [], typed);
    await device.set(currentSpace, terminal.computer.world.owner.home);
    await world.simulation.jump(world.simulation.clock.now() + 60_000);
    const second = await terminal.signIn(
        ["login", "--email", OWNER_EMAIL, "--json"],
        OWNER_EMAIL,
        [],
        typed,
    );
    const stored = await (await device.local()).login.findMany();

    // switch to the home once, keeping one login for the person
    expect({ first, second, stored: stored.map((row) => [row.id, row.subject.id]) }).toEqual({
        first: {
            code: 0,
            output: `Waiting  space '${terminal.computer.world.owner.handle}': its machine starts it\nSigned in  as '${terminal.login.name}'\nSwitched  to space '${terminal.address("home")}'\n`,
            error: `Sent  a code to '${OWNER_EMAIL}'\n`,
        },
        second: {
            code: 0,
            output: `${JSON.stringify({ login: stored[0], space: null })}\n`,
            error: `Sent  a code to '${OWNER_EMAIL}'\n`,
        },
        stored: [[terminal.login.id, terminal.login.subject.id]],
    });
});

test("act after signing in again", async () => {
    // act as the owner in the machine and in a command, as open windows and terminals do
    const world = await TestWorld.open(scenarios.home, { localObjects: DESKTOP_OBJECTS });
    const terminal = await TestCli.open(await world.computer(HOME), world.owner);
    const { device } = terminal.computer;
    const running = await device.signedIn(terminal.login.id);
    const act = async () => ({
        command: (await terminal.run(["spaces", "--json"])).code,
        machine: (await running.session.personal(running.user.userId)).id,
    });
    const before = await act();

    // sign the owner in again twice while windows read their token, acting after each
    const again = [];
    while (again.length < 2) {
        const signing = { isDone: false };
        const reading = (async () => {
            while (!signing.isDone) {
                await (await device.signedIn(terminal.login.id)).user.accountToken();
                await setImmediate();
            }
        })();
        await terminal
            .signIn(["login", "--email", OWNER_EMAIL], OWNER_EMAIL, [], typed)
            .finally(() => {
                signing.isDone = true;
            });
        await reading;
        again.push(await act());
    }

    const acting = { command: 0, machine: world.owner.account };
    expect([before, ...again]).toEqual([acting, acting, acting]);
});

test("sign out of an earlier sign-in", async () => {
    // read the login as a sign-out does, and sign the owner in again before it arrives
    const world = await TestWorld.open(scenarios.home, { localObjects: DESKTOP_OBJECTS });
    const terminal = await TestCli.open(await world.computer(HOME), world.owner);
    const { device, login } = terminal;
    await device.set(currentLogin, login.id);
    await terminal.signIn(["login", "--email", OWNER_EMAIL], OWNER_EMAIL, [], typed);
    await device.credential.forget(login);
    await device.forget(login);

    // expect the later sign-in and its setting to stay
    const spaces = await terminal.run(["spaces", "--json"]);
    expect([spaces.code, await device.setting(currentLogin)]).toEqual([0, login.id]);
});

test("report a refused sign-in", async () => {
    // sign in typing a code nobody mailed
    const world = await TestWorld.open(scenarios.home, { localObjects: DESKTOP_OBJECTS });
    const terminal = await TestCli.open(await world.computer(HOME), world.owner);
    const refused = await terminal.signIn(
        ["login", "--email", OWNER_EMAIL],
        OWNER_EMAIL,
        [],
        () => "000000",
    );
    expect(refused).toEqual({
        code: 1,
        output: "",
        error: [
            `Sent  a code to '${OWNER_EMAIL}'`,
            "error  the token endpoint refused the request: invalid_grant: code is invalid: wrong or spent",
            "reason  @destack/machine SIGN_IN_DENIED",
            "",
        ].join("\n"),
    });
});

test("sign in beside another person", async () => {
    // leave a second person signed in, acting in their home
    const world = await TestWorld.open(scenarios.home, { localObjects: DESKTOP_OBJECTS });
    const terminal = await TestCli.open(await world.computer(HOME), world.owner);
    const { device } = terminal;
    const other = await terminal.computer.signIn(OTHER_EMAIL);
    await device.set(currentLogin, other.id);
    await device.set(currentSpace, Account.home(Account.personal(other.subject.id)));

    // sign the owner in, and act as them in their home
    const signedIn = await terminal.signIn(
        ["login", "--email", OWNER_EMAIL],
        OWNER_EMAIL,
        [],
        (code) => code,
    );
    expect({
        output: signedIn.output,
        login: await device.setting(currentLogin),
        space: await device.setting(currentSpace),
    }).toEqual({
        output: `Waiting  space '${terminal.computer.world.owner.handle}': its machine starts it\nSigned in  as '${terminal.login.name}'\nSwitched  to space '${terminal.address("home")}'\n`,
        login: terminal.login.id,
        space: terminal.computer.world.owner.home,
    });
});

test("sign in again after sign-out", async () => {
    // pick the owner as the person the terminal acts as, then sign them out, reporting the login
    const world = await TestWorld.open(scenarios.home, { localObjects: DESKTOP_OBJECTS });
    const terminal = await TestCli.open(await world.computer(HOME), world.owner);
    const { device } = terminal;
    await device.set(currentLogin, terminal.login.id);
    const signedOut = await terminal.run(["logout", "--json"]);
    const remaining = await (await device.local()).login.findMany();

    // sign the owner in again
    const signedIn = await terminal.signIn(
        ["login", "--email", OWNER_EMAIL, "--json"],
        OWNER_EMAIL,
        [],
        (code) => code,
    );
    const [again] = await (await device.local()).login.findMany();

    // act as nobody once signed out, then as the owner's new login
    expect({
        signedOut,
        remaining,
        signedIn: [signedIn.code, signedIn.error],
        login: await device.setting(currentLogin),
        isNewLogin: again !== undefined && again.id !== terminal.login.id,
    }).toEqual({
        signedOut: { code: 0, output: `${JSON.stringify({ id: terminal.login.id })}\n`, error: "" },
        remaining: [],
        signedIn: [0, `Sent  a code to '${OWNER_EMAIL}'\n`],
        login: again?.id,
        isNewLogin: true,
    });
});

test("sign out after the login ended elsewhere", async () => {
    // revoke the owner's client in the account, and wait for the end to arrive
    const world = await TestWorld.open(scenarios.home, { localObjects: DESKTOP_OBJECTS });
    const terminal = await TestCli.open(await world.computer(HOME), world.owner);
    const { device, login } = terminal;
    await device.set(currentLogin, login.id);
    await world.owner.client(accountPackage).client.revoke({
        scope: world.owner.id,
        id: schema.identifier("client").parse(login.client.id),
    });
    await world.simulation.until(async () => (await device.login()) === undefined);

    // sign out twice
    const signedOut = await terminal.run(["logout", "--json"]);
    const remaining = await (await device.local()).login.findMany();
    const again = await terminal.run(["logout"]);

    // expect the login and its setting to go, and nobody left to sign out
    expect({ signedOut, remaining, setting: await device.setting(currentLogin), again }).toEqual({
        signedOut: { code: 0, output: `${JSON.stringify({ id: login.id })}\n`, error: "" },
        remaining: [],
        setting: null,
        again: {
            code: 4,
            output: "",
            error: "error  authentication required: sign in with destack login\n",
        },
    });
});

test("sign up", async () => {
    // sign Ada up with a mailed code, then show the login, list the spaces and save the list
    const world = await TestWorld.open(scenarios.home, { localObjects: DESKTOP_OBJECTS });
    const terminal = await TestCli.open(await world.computer(HOME), world.owner);
    const email = "ada@example.test";
    const words = ["login", "--email", email, "--handle", "ada", "--region", "eu", "--name", "Ada"];
    const signedUp = await terminal.signIn(words, email, [], typed);
    const whoami = await terminal.run(["whoami", "--json"]);
    const spaces = await terminal.run(["spaces", "--json"]);
    const refused = await terminal.run(["spaces", "--save", "Mine", "--json"]);
    const person = Person.parse(JSON.parse(whoami.output));
    const listed = Listed.parse(JSON.parse(spaces.output));

    // sign Ada up into a new home, signed in there, beside her spaces on this computer's machine
    expect({
        signedUp,
        whoami: [whoami.code, whoami.error, person.name, person.status, person.space],
        spaces: [spaces.code, spaces.error, listed.map((space) => space.name)],
        refused: refused.error,
    }).toEqual({
        signedUp: {
            code: 0,
            output: [
                "Waiting  space 'ada': not yet 'scheduled'",
                "Waiting  space 'ada': not yet 'ready'",
                "Signed in  as 'Ada'",
                "Switched  to space '@ada'",
                "",
            ].join("\n"),
            error: `Sent  a code to '${email}'\n`,
        },
        whoami: [0, "", "Ada", "authenticated", "@ada"],
        spaces: [0, "", ["home"]],
        refused: `${JSON.stringify({
            error: {
                code: "BAD_REQUEST",
                message:
                    "option '--save' is invalid: 'spaces' are in no space, which saves layouts",
                causes: [],
            },
        })}\n`,
    });
});
