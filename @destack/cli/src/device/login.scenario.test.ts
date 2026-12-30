import accountPackage from "@destack/account/package";
import { currentLogin, currentSpace } from "@destack/account/native";
import { Account } from "@destack/account/object";
import { OWNER_EMAIL } from "@destack/machine/computer/test";
import { present, schema } from "@destack/schema";
import { setImmediate } from "node:timers/promises";
import { expect, test } from "@destack/test";
import { TestCli } from "../test/cli.ts";
import { HOME, TestWorld } from "@destack/machine/test";
import { DESKTOP_OBJECTS } from "@destack/desktop/server";
import * as scenarios from "@destack/machine/scenario";

/** The email of a second person signed in on the computer. */
const OTHER_EMAIL = "bea@example.test";

/** The email of a new person. */
const ADA_EMAIL = "ada@example.test";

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

/** Read the lines of text of a terminal's last drawing, without the planet above them. */
function screen(output: string): string[] {
    const drawing = Bun.stripANSI(output.split("\x1b[J").at(-1) ?? "");

    return drawing
        .split("\n")
        .map((line) => line.trim())
        .filter((line) => line !== "" && !/[▀▄█▌▐▖-▟]/u.test(line));
}

/** List the lines that welcome the owner. */
function welcome(terminal: TestCli): string[] {
    return [
        "✓  Signed in",
        "✓  This computer is connected",
        `✓  ${terminal.address("home")} is ready`,
        `Welcome, ${terminal.login.name}`,
        "→  destack open      Open your apps",
        "→  destack install   Add an app",
    ];
}

/** Start a sign-in on a terminal that takes one key at a time. */
async function start(terminal: TestCli, words: readonly string[]) {
    // read the keyboard once the command opens it
    const opened = Promise.withResolvers<ReadableStreamDefaultController<Uint8Array>>();
    const job = terminal.start(["login", ...words], {
        stdin: new ReadableStream<Uint8Array>({ start: opened.resolve }),
        terminal: { columns: 60, rows: 30 },
    });
    const keyboard = await opened.promise;

    return {
        job,
        shown: () => screen(job.output()),
        type: (keys: string) => keyboard.enqueue(new TextEncoder().encode(keys)),
        waitFor: (line: string) =>
            job.waitOutput((output) => screen(output).some((each) => each.endsWith(line))),
    };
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
            output: `“${terminal.computer.world.owner.handle}”: its machine starts it\nSigned in as “${terminal.login.name}” ${terminal.address("home")}\n`,
            error: `We sent a code to ${OWNER_EMAIL}\n`,
        },
        second: {
            code: 0,
            output: `${JSON.stringify({ login: stored[0], space: null })}\n`,
            error: `We sent a code to ${OWNER_EMAIL}\n`,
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
            `We sent a code to ${OWNER_EMAIL}`,
            `error  sign-in '${OWNER_EMAIL}' is forbidden: code is 'wrong'`,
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
        output: `“${terminal.computer.world.owner.handle}”: its machine starts it\nSigned in as “${terminal.login.name}” ${terminal.address("home")}\n`,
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
        signedIn: [0, `We sent a code to ${OWNER_EMAIL}\n`],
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
            error: "error  authentication required: sign in with destack login\nnext  destack login\n",
        },
    });
});

test("sign up", async () => {
    // sign Ada up with a mailed code, then show the login, list the spaces and save the list
    const world = await TestWorld.open(scenarios.home, { localObjects: DESKTOP_OBJECTS });
    const terminal = await TestCli.open(await world.computer(HOME), world.owner);
    const words = [
        "login",
        "--email",
        ADA_EMAIL,
        "--handle",
        "ada",
        "--region",
        "eu",
        "--name",
        "Ada",
    ];
    const signedUp = await terminal.signIn(words, ADA_EMAIL, [], typed);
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
            output: "Signed in as “Ada” @ada\n",
            error: `We sent a code to ${ADA_EMAIL}\n`,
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

test("sign up on a terminal", async () => {
    // type a wrong code, then the one mailed again a second later
    const world = await TestWorld.open(scenarios.home, { localObjects: DESKTOP_OBJECTS });
    const terminal = await TestCli.open(await world.computer(HOME), world.owner);
    const { job, shown, type, waitFor } = await start(terminal, [
        "--email",
        ADA_EMAIL,
        "--handle",
        "ada",
        "--region",
        "eu",
        "--name",
        "Ada",
    ]);
    const mailed = async () =>
        (await world.universe.mail.codes()).filter(({ email }) => email === ADA_EMAIL);
    await waitFor("Check your email");
    const asking = shown();
    type("000000");
    await waitFor("This code is wrong. Type it again.");
    const refused = shown();
    await world.simulation.jump(world.simulation.clock.now() + 1_000);
    type("r");
    await job.waitOutput((text) => {
        const lines = screen(text);

        return lines.includes("?  Check your email") && lines.length === asking.length;
    });

    // type the last code
    const codes = await mailed();
    type(present(codes.at(-1), "a code").otp);
    const { code, output, error } = await job.result;

    expect({
        asking,
        refused,
        mailed: codes.length,
        code,
        error,
        last: screen(output),
    }).toEqual({
        asking: [
            "?  Check your email",
            "We sent a code to ada@example.test.",
            "╭───╮ ╭───╮ ╭───╮   ╭───╮ ╭───╮ ╭───╮",
            "│ ▏ │ │   │ │   │   │   │ │   │ │   │",
            "╰───╯ ╰───╯ ╰───╯   ╰───╯ ╰───╯ ╰───╯",
            "Send again       r",
            "Change address   e",
            "Cancel           esc",
        ],
        refused: [
            "?  Check your email",
            "We sent a code to ada@example.test.",
            "╭───╮ ╭───╮ ╭───╮   ╭───╮ ╭───╮ ╭───╮",
            "│ ▏ │ │   │ │   │   │   │ │   │ │   │",
            "╰───╯ ╰───╯ ╰───╯   ╰───╯ ╰───╯ ╰───╯",
            "✕  This code is wrong. Type it again.",
            "Send again       r",
            "Change address   e",
            "Cancel           esc",
        ],
        mailed: 2,
        code: 0,
        error: "",
        last: [
            "✓  Signed in",
            "✓  This computer is connected",
            "✓  @ada is ready",
            "Welcome, Ada",
            "→  destack open      Open your apps",
            "→  destack install   Add an app",
        ],
    });
});

test("refuse wrong codes on a terminal", async () => {
    // type wrong codes until the one mailed stops working
    const world = await TestWorld.open(scenarios.home, { localObjects: DESKTOP_OBJECTS });
    const terminal = await TestCli.open(await world.computer(HOME), world.owner);
    const { job, shown, type, waitFor } = await start(terminal, ["--email", OWNER_EMAIL]);
    const problems: (string | undefined)[] = [];
    await waitFor("Check your email");
    for (let index = 0; index < 4; index += 1) {
        const { length } = job.output();
        type("000000");
        await job.waitOutput(
            (output) =>
                output.slice(length).includes("Signing in") &&
                screen(output)[0] === "?  Check your email",
        );
        problems.push(shown().at(-4));
    }
    type("\x1b");
    const { code } = await job.result;

    expect({ problems, code }).toEqual({
        problems: [
            "✕  This code is wrong. Type it again.",
            "✕  This code is wrong. Type it again.",
            "✕  This code is wrong. Type it again.",
            "✕  This code no longer works. Press r for a new one.",
        ],
        code: 130,
    });
});

test("take another address on a terminal", async () => {
    // type no address first, then the owner's
    const world = await TestWorld.open(scenarios.home, { localObjects: DESKTOP_OBJECTS });
    const terminal = await TestCli.open(await world.computer(HOME), world.owner);
    const { job, shown, type, waitFor } = await start(terminal, ["--email", OTHER_EMAIL]);
    await waitFor("Check your email");
    type("e");
    await waitFor("?  Email address");
    type("owner\r");
    await waitFor("This is not an email address.");
    const refused = shown();
    type("@example.test\r");
    await waitFor(`We sent a code to ${OWNER_EMAIL}.`);

    // type the owner's code
    const codes = await world.universe.mail.codes();
    type(present(codes.at(-1), "a code").otp);
    const { code, output, error } = await job.result;

    expect({ refused, code, error, last: screen(output) }).toEqual({
        refused: [
            "?  Email address",
            "❯  owner▏",
            "✕  This is not an email address.",
            "Send a code   enter",
            "Cancel        esc",
        ],
        code: 0,
        error: "",
        last: welcome(terminal),
    });
});

test("keep the code where no other is sent", async () => {
    // ask for another code beyond the three a minute, then type the last one
    const world = await TestWorld.open(scenarios.home, { localObjects: DESKTOP_OBJECTS });
    const terminal = await TestCli.open(await world.computer(HOME), world.owner);
    const { job, shown, type, waitFor } = await start(terminal, ["--email", OWNER_EMAIL]);
    await waitFor("Check your email");
    type("r");
    await waitFor("No code was sent. Try again in a minute.");
    const unsent = shown();
    type(await world.universe.code());
    const { code, output, error } = await job.result;

    expect({ unsent: unsent.slice(-4), code, error, last: screen(output) }).toEqual({
        unsent: [
            "✕  No code was sent. Try again in a minute.",
            "Send again       r",
            "Change address   e",
            "Cancel           esc",
        ],
        code: 0,
        error: "",
        last: welcome(terminal),
    });
});

test("sign in in the browser on a terminal", async () => {
    // follow the page the command opens back to this computer
    const world = await TestWorld.open(scenarios.home, { localObjects: DESKTOP_OBJECTS });
    const terminal = await TestCli.open(await world.computer(HOME), world.owner);
    const { job, shown, waitFor } = await start(terminal, ["--browser"]);
    await waitFor("Continue in your browser");
    const url = present(terminal.links().at(-1), "the page");
    const page = shown().map((line) => line.replace(url, "URL"));
    const back = await world.universe.approve(url, world.owner);
    const [{ code, output, error }] = await Promise.all([
        job.result,
        // allow the simulated network to lose the answer of a stopped listener
        terminal.wait(Promise.allSettled([terminal.computer.browse(new Request(back))])),
    ]);

    expect({ page, code, error, last: screen(output) }).toEqual({
        page: ["◐  Continue in your browser", "URL", "Cancel   esc"],
        code: 0,
        error: "",
        last: welcome(terminal),
    });
});

test("sign in with a device code on a terminal", async () => {
    // enter the code at the page as the owner
    const world = await TestWorld.open(scenarios.home, { localObjects: DESKTOP_OBJECTS });
    const terminal = await TestCli.open(await world.computer(HOME), world.owner);
    const browser = world.universe.browser();
    await browser.signIn(OWNER_EMAIL, () => world.universe.code());
    const { job, shown, waitFor } = await start(terminal, []);
    await waitFor("Enter this code");
    const page = shown();
    const userCode = present(page[2], "the code");
    await browser.verify(userCode, "approve");
    const { code, output, error } = await job.result;

    expect({
        page: page.map((line) => line.replaceAll(userCode, "CODE")),
        code,
        error,
        last: screen(output),
    }).toEqual({
        page: [
            "◐  Enter this code",
            `${world.universe.universe.origin.pages}/verification?user_code=CODE`,
            "CODE",
            "Cancel   esc",
        ],
        code: 0,
        error: "",
        last: welcome(terminal),
    });
});

test("tell where a declined sign-in leaves a person", async () => {
    // show the device code, and decline it as the owner in a browser
    const world = await TestWorld.open(scenarios.home, { localObjects: DESKTOP_OBJECTS });
    const terminal = await TestCli.open(await world.computer(HOME), world.owner, { NO_COLOR: "1" });
    const { job, shown, waitFor } = await start(terminal, []);
    await waitFor("Enter this code");
    const userCode = present(shown()[2], "the code");
    const browser = world.universe.browser();
    await browser.signIn(OWNER_EMAIL, () => world.universe.code());
    await browser.verify(userCode, "deny");

    // say so, with the command that starts over
    const { code, error } = await job.result;
    expect({ code, error, shown: shown().at(-1) }).toEqual({
        code: 1,
        error: [
            "  ✕  Could not sign in",
            "     Authentication required: the sign-in did not complete",
            "  →  destack login",
            "",
        ].join("\n"),
        shown: "Cancel   esc",
    });
});

test("refuse a taken handle on a terminal", async () => {
    // sign a new person up with the owner's handle
    const world = await TestWorld.open(scenarios.home, { localObjects: DESKTOP_OBJECTS });
    const terminal = await TestCli.open(await world.computer(HOME), world.owner);
    const { handle } = world.owner;
    const words = ["--email", ADA_EMAIL, "--handle", handle, "--region", "eu", "--name", "Ada"];
    const { job, type, waitFor } = await start(terminal, words);
    await waitFor("Check your email");
    type(await world.universe.code());
    const { code, output, error } = await job.result;

    expect({ code, error: Bun.stripANSI(error), last: screen(output) }).toEqual({
        code: 1,
        error: `  ✕  Could not sign in\n     Handle ${handle} is invalid: taken, so choose another\n  →  destack login\n`,
        last: ["✕  Signing in", "○  Connecting this computer", "○  Opening your space"],
    });
});

test("cancel a sign-in on a terminal", async () => {
    // press escape while the terminal asks for the code
    const world = await TestWorld.open(scenarios.home, { localObjects: DESKTOP_OBJECTS });
    const terminal = await TestCli.open(await world.computer(HOME), world.owner);
    const { job, type, waitFor } = await start(terminal, ["--email", OWNER_EMAIL]);
    await waitFor("Check your email");
    type("\x1b");
    const { code, error } = await job.result;

    expect({ code, error }).toEqual({ code: 130, error: "" });
});
