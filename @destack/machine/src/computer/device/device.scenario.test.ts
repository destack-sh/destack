import { currentLogin, currentSpace } from "@destack/account/native";
import { PackageMount } from "@destack/object";
import { installation } from "@destack/stack/object";
import stackPackage from "@destack/stack/package";
import { setting } from "@destack/setting/object";
import { Identifier, present } from "@destack/schema";
import { Address } from "@destack/object";
import { expect, refusal, test } from "@destack/test";
import { focus } from "@destack/notification/setting";
import { OWNER_EMAIL, TestComputer } from "../test/index.ts";
import machinePackage from "../../package.ts";
import { signIn } from "./object/index.ts";
import { PEOPLE_PATH } from "./credential.ts";

/** How long a sign-in may take on the simulated clock: a minute. */
const SIGN_IN_MILLISECONDS = 60_000;

/** The email of a second person signed in on the computer. */
const OTHER_EMAIL = "grace@example.test";

test("store this computer's space and login settings as the native device's local values", async () => {
    // sign the owner in, then read the defaults and set the space twice and the login once
    const computer = await TestComputer.open();
    const { device } = computer;
    const signedIn = await computer.signIn(OWNER_EMAIL);
    const defaults = [await device.setting(currentSpace), await device.setting(currentLogin)];
    const work = Identifier.create("space", device.environment);
    const home = Identifier.create("space", device.environment);
    await device.set(currentSpace, work);
    await device.set(currentSpace, home);
    await device.set(currentLogin, signedIn.id);
    const rows = await device.local.query.deviceSetting.findMany();

    // expect one local value per setting
    expect({
        defaults,
        resolved: [await device.setting(currentSpace), await device.setting(currentLogin)],
        rows: rows.map((row) => [row.name, row.value, row.revision]),
    }).toEqual({
        defaults: [null, null],
        resolved: [home, signedIn.id],
        rows: [
            ["space", home, 2],
            ["login", signedIn.id, 1],
        ],
    });
});

test("act as the person of the login setting while several are signed in", async () => {
    // sign two people in on this computer
    const computer = await TestComputer.open();
    const { device } = computer;
    const owner = await computer.signIn(OWNER_EMAIL);
    const other = await computer.signIn(OTHER_EMAIL);

    // refuse to choose between them and act as the one the setting names
    const unchosen = await refusal(device.login());
    await device.set(currentLogin, other.id);
    expect({
        unchosen,
        chosen: (await device.login())?.id,
        signedIn: [owner.name, other.name],
    }).toEqual({
        unchosen: [
            "PRECONDITION_FAILED",
            "PERSON_BLOCKED",
            "cannot pick a person: several people are signed in, so choose one with the login setting",
        ],
        chosen: other.id,
        signedIn: [OWNER_EMAIL, OTHER_EMAIL],
    });
});

test("refuse to read the account of a machine nobody enrolled", async () => {
    const { device } = await TestComputer.open();

    // read the account before anyone enrolled the machine
    expect(await refusal(device.account())).toEqual([
        "PRECONDITION_FAILED",
        "ENROLLMENT_BLOCKED",
        "cannot use this machine: it is not enrolled as a self-hosted machine, so sign in to enroll it",
    ]);
});

test("describe the types a space's store serves over a connection to the stack package of the space", async () => {
    // connect to the stack package of the owner's home at its machine
    const { home, login } = await TestComputer.home();
    const { device, world } = home;
    const session = await device.session(login);
    const stack = session.connection(stackPackage, world.owner.home, async () =>
        device.place({ space: world.owner.home }),
    );

    // describe the installations
    const described = await stack.describe([installation.typeReference]);

    // expect the installation type first, then the types it refers to
    expect(described.map((type) => type.name)).toEqual([
        "installation",
        "installation-revision",
        "build",
        "space",
        "account",
        "region",
        "organization",
        "user",
    ]);
});

test("push a person's mutation through a scope the session opens, confirmed once the universe applies it", async () => {
    // sign the owner in and follow their settings
    const computer = await TestComputer.open();
    const { device } = computer;
    const signedIn = await computer.signIn(OWNER_EMAIL);
    const session = await device.session(signedIn.id);
    await using stack = new AsyncDisposableStack();
    const settings = await device.open(session, { scope: signedIn.subjectId }, { setting }, stack);

    // set the focus through that client
    const value = { schedules: [], allowed: [], isTimeSensitiveAllowed: false };
    await settings.mutate(setting).create({
        ...focus.reference,
        value,
        release: focus.package.version,
        edition: 1,
        mode: "set",
    }).confirmed;

    // expect the universe to resolve it
    expect(await device.setting(focus)).toEqual(value);
});

test("forward the owner's calls as a signed-in person to a space's package, refusing an unknown target", async () => {
    // reach the home's stack package through the machine as the owner's person
    const { home, login } = await TestComputer.home();
    const { device, world } = home;
    const people = `${PackageMount.path(machinePackage.id)}${PEOPLE_PATH}/${login}`;
    const stack = device.loopback.connection(
        `${people}/space/${world.owner.home}/${stackPackage.id}`,
        world.owner.home,
    );

    // describe the rollouts there, and through a target of no kind
    const described = await stack.describe([installation.typeReference]);
    const nowhere = device.loopback.connection(
        `${people}/elsewhere/${stackPackage.id}`,
        world.owner.home,
    );

    // expect the space's answer, as the session gives it directly, and the target refused
    expect({
        described: described.map((type) => type.name).slice(0, 2),
        nowhere: await refusal(nowhere.describe([installation.typeReference])),
    }).toEqual({
        described: ["installation", "installation-revision"],
        nowhere: [
            "BAD_REQUEST",
            "TARGET_INVALID",
            "target 'elsewhere' is invalid: use universe/<package>, space/<space>/<package> or installation/<space>/<installation>/<package>",
        ],
    });
});

test("resolve the owner's home by address, identifier and name, refusing an unknown name", async () => {
    // resolve the owner's home three ways, and a space they have none of
    const { home, login } = await TestComputer.home();
    const { device, world } = home;
    const session = await device.session(login);
    const address = await session.address(await device.locate(world.owner.home));

    // expect each name of the home to resolve to its space, and the other refused
    expect({
        resolved: [
            await device.find(session, address, {}),
            await device.find(session, world.owner.home, {}),
            await device.find(session, "home", {}),
        ],
        nowhere: await refusal(device.find(session, "nowhere", {})),
    }).toEqual({
        resolved: [world.owner.home, world.owner.home, world.owner.home],
        nowhere: ["NOT_FOUND", "SPACE_NOT_FOUND", "space 'nowhere' of yours not found"],
    });
});

test("resolve addresses to the account and an installation of its home, and write each back", async () => {
    // resolve the owner's account and the vault installed in their home
    const { home, login } = await TestComputer.home();
    const { device, world } = home;
    const lookup = device.lookup(await device.session(login));
    const { handle } = world.owner;
    const account = await lookup.resolve(Address.parse(`@${handle}`), undefined);
    const vault = await lookup.resolve(Address.parse(`@${handle}/home/vault`), undefined);

    // write them back, the vault also relative to the home, and refuse a segment naming nothing
    expect({
        types: [account.object.type, vault.object.type],
        account: account.object.id,
        written: [await lookup.address(account, undefined), await lookup.address(vault, undefined)],
        relative: await lookup.address(vault, world.owner.home),
        nowhere: await refusal(lookup.resolve(Address.parse(`@${handle}/nowhere`), undefined)),
    }).toEqual({
        types: ["account", "installation"],
        account: world.owner.account,
        written: [`@${handle}`, `@${handle}/home/vault`],
        relative: "vault",
        nowhere: [
            "NOT_FOUND",
            "ADDRESS_NOT_FOUND",
            `address '@${handle}/nowhere' not found: no space or package of that name`,
        ],
    });
});

test("sign a person up through a sign-in the machine carries out, answering the code mailed to them", async () => {
    // start signing up by mail through the machine, as a program of this computer
    const computer = await TestComputer.open();
    const { device, world } = computer;
    await using stack = new AsyncDisposableStack();
    const local = await device.objects({ signIn });
    stack.defer(() => local.close());
    const email = "lin@example.test";
    const signUp = { name: "Lin", handle: "lin", regionId: "eu", timeZone: "UTC", locale: "en" };
    const { id } = await local.mutate(signIn).start({ method: { kind: "signUp", email, signUp } })
        .predicted;
    const read = async () =>
        present(await local.query.signIn.findFirst({ where: { id } }), "the sign-in").state;

    // answer the mailed code once the sign-in waits for it, then wait for the login
    const deadline = () => world.simulation.clock.now() + SIGN_IN_MILLISECONDS;
    await world.simulation.waitUntil(async () => (await read()).kind !== "starting", deadline());
    const waiting = await read();
    const codes = await world.universe.mail.codes();
    const code = codes.findLast((mailed) => mailed.email === email);
    await local.mutate(signIn).answer({ id, code: present(code, "the mailed code").otp }).predicted;
    await world.simulation.waitUntil(async () => (await read()).kind !== "answered", deadline());
    const signedIn = await read();

    // expect the wait for the mailed code, then the login the machine signed in
    const logins = await device.local.query.login.findMany();
    expect({ waiting, signedIn, logins: logins.map((login) => login.id) }).toEqual({
        waiting: { kind: "waiting", email },
        signedIn: { kind: "signedIn", login: logins[0]?.id },
        logins: [expect.any(String)],
    });
});
