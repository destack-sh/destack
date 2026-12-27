import { currentLogin, currentSpace } from "@destack/account/native";
import { Address, Location, PackageMount } from "@destack/object";
import { SpaceAddress } from "@destack/account/address";
import { PlacementEndpoint } from "@destack/account/object";
import { installation } from "@destack/installation/object";
import installationPackage from "@destack/installation/package";
import { setting } from "@destack/setting/object";
import { Identifier, present, schema } from "@destack/schema";
import { waitAborted } from "@destack/environment";
import { expect, refusal, test, vi } from "@destack/test";
import { timeSensitive } from "@destack/notification/setting";
import { OWNER_EMAIL, TestComputer } from "../test/index.ts";
import machinePackage from "../../package.ts";
import signInHandler from "./object/sign-in.handler.ts";
import { PEOPLE_PATH } from "./credential.ts";
import { SignInController } from "../server/sign-in.ts";
import { HOME, TestWorld } from "../../test/world.ts";
import * as scenarios from "../../scenario/home.ts";

/** A space no account holds. */
const NOWHERE_SPACE = schema
    .identifier("space")
    .parse("space-01996ab0-0000-7000-8000-0000000000e1");

/** How long a sign-in may take on the simulated clock: a minute. */
const SIGN_IN_MILLISECONDS = 60_000;

/** The email of a second person signed in on the computer. */
const OTHER_EMAIL = "grace@example.test";

test("store device settings", async () => {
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
    const rows = await (await device.local()).deviceSetting.findMany();

    // turn off time-sensitive alerts through the owner's settings client
    const session = await device.session(signedIn.id);
    await using stack = new AsyncDisposableStack();
    const settings = await device.open(session, { scope: signedIn.subject.id }, { setting }, stack);
    await settings.setting.create({
        ...timeSensitive.reference,
        value: false,
        edition: 1,
        mode: "set",
    });

    // expect one local value per setting, and the change at the universe
    expect({
        defaults,
        resolved: [await device.setting(currentSpace), await device.setting(currentLogin)],
        rows: rows.map((row) => [row.name, row.value, row.revision]),
        timeSensitive: await device.setting(timeSensitive),
    }).toEqual({
        defaults: [null, null],
        resolved: [home, signedIn.id],
        rows: [
            ["space", home, 2],
            ["login", signedIn.id, 1],
        ],
        timeSensitive: false,
    });
});

test("act as the chosen login", async () => {
    // refuse the account before anyone enrolled the machine
    const computer = await TestComputer.open();
    const { device } = computer;
    const unenrolled = await refusal(device.account());

    // sign two people in on this computer
    const owner = await computer.signIn(OWNER_EMAIL);
    const other = await computer.signIn(OTHER_EMAIL);

    // refuse to choose between them and act as the one the setting names
    const unchosen = await refusal(device.login());
    await device.set(currentLogin, other.id);
    expect({
        unenrolled,
        unchosen,
        chosen: (await device.login())?.id,
        signedIn: [owner.name, other.name],
    }).toEqual({
        unenrolled: [
            "PRECONDITION_FAILED",
            "ENROLLMENT_BLOCKED",
            "cannot use this machine: not enrolled as a self-hosted machine, so sign in to enroll it",
        ],
        unchosen: [
            "PRECONDITION_FAILED",
            "PERSON_BLOCKED",
            "cannot pick a person: several people are signed in, so choose one with the login setting",
        ],
        chosen: other.id,
        signedIn: [OWNER_EMAIL, OTHER_EMAIL],
    });
});

test("call the own machine without the universe", async () => {
    // address the home on the owner's computer, then cut the computer off
    const world = await TestWorld.open(scenarios.home);
    const home = await world.computer(HOME);
    const { device, node } = home;
    const session = await device.session(world.login);
    const place = await device.locate(world.owner.home);
    const stack = session.client(installationPackage, PlacementEndpoint.host(place));
    world.simulation.network.isolate(node);

    // read the home by the client's proof alone
    const installed = await stack.installation.findMany({ scope: world.owner.home });
    expect(installed.map(({ name }) => name).toSorted()).toEqual([
        "connection",
        "forge",
        "home",
        "message",
        "notification",
        "observability",
        "vault",
    ]);
});

test("read the owner's home through the device", async () => {
    // connect to the stack package of the owner's home at its machine
    const world = await TestWorld.open(scenarios.home);
    const home = await world.computer(HOME);
    const { login } = world;
    const { device } = home;
    const session = await device.session(login);
    const stack = session.connection(installationPackage, world.owner.home, async () =>
        device.host({ space: world.owner.home }),
    );
    const described = await stack.types(world.owner.home, {
        types: [installation.typeReference],
    });

    // reach the same package through the machine as the owner's person, and through a target of no kind
    const people = `${PackageMount.path(machinePackage.id)}${PEOPLE_PATH}/${login}`;
    const forwarded = device.loopback.connection(
        `${people}/space/${world.owner.home}/${installationPackage.id}`,
        world.owner.home,
    );
    const forwardedTypes = await forwarded.types(world.owner.home, {
        types: [installation.typeReference],
    });
    const nowhere = device.loopback.connection(
        `${people}/elsewhere/${installationPackage.id}`,
        world.owner.home,
    );

    // resolve the owner's home three ways, and a space they have none of
    const locate = (spaceId: Identifier<"space">) => device.locate(spaceId);
    const homeLocation = Location.of(PlacementEndpoint.space(await locate(world.owner.home)));
    const address = SpaceAddress.parse(await session.address(homeLocation, undefined, locate));
    const resolved = [
        await device.find(session, address, {}),
        await device.find(session, world.owner.home, {}),
        await device.find(session, "home", {}),
    ];

    // resolve the owner's account and the Home installed in their home, and write them back
    const { handle } = world.owner;
    const account = await session.resolve(Address.parse(`@${handle}`), undefined, locate);
    const installed = await session.resolve(
        Address.parse(`@${handle}/home/home`),
        undefined,
        locate,
    );

    expect({
        described: described.map((type) => type.name),
        forwarded: forwardedTypes.map((type) => type.name).slice(0, 2),
        nowhere: await refusal(
            nowhere.types(world.owner.home, {
                types: [installation.typeReference],
            }),
        ),
        resolved,
        noSpace: await refusal(device.find(session, "nowhere", {})),
        types: [account.object.type, installed.object.type],
        account: account.object.id,
        written: [
            await session.address(account, undefined, locate),
            await session.address(installed, undefined, locate),
        ],
        relative: await session.address(installed, world.owner.home, locate),
        noAddress: await refusal(
            session.resolve(Address.parse(`@${handle}/nowhere`), undefined, locate),
        ),
        addressed: (await locate(world.owner.home)).address,
        unplaced: await refusal(locate(NOWHERE_SPACE)),
    }).toEqual({
        // the installation type first, then its attachments, references and package siblings
        described: [
            "installation",
            "notice",
            "space",
            "account",
            "region",
            "organization",
            "user",
            "installation-revision",
            "build",
            "agent",
            "group",
            "machine",
            "key",
            "client",
        ],
        forwarded: ["installation", "notice"],
        nowhere: [
            "BAD_REQUEST",
            "TARGET_INVALID",
            "target 'elsewhere' is invalid: use universe/<package>, space/<space>/<package> or installation/<space>/<installation>/<package>",
        ],
        resolved: [world.owner.home, world.owner.home, world.owner.home],
        noSpace: ["NOT_FOUND", "SPACE_NOT_FOUND", "space 'nowhere' of yours not found"],
        types: ["account", "installation"],
        account: world.owner.account,
        written: [`@${handle}`, `@${handle}/home/home`],
        relative: "home",
        noAddress: [
            "NOT_FOUND",
            "ADDRESS_NOT_FOUND",
            `address '@${handle}/nowhere' not found: no space, installation or object of that name`,
        ],
        addressed: `@${handle}`,
        unplaced: [
            "SERVICE_UNAVAILABLE",
            "SPACE_UNAVAILABLE",
            "space is unavailable: no machine runs it yet",
        ],
    });
});

test("sign up through the machine", async () => {
    // start signing up by mail through the machine, as a program of this computer
    const computer = await TestComputer.open();
    const { device, world } = computer;
    await using stack = new AsyncDisposableStack();
    const local = await device.objects({ signIn: signInHandler.object });
    stack.defer(() => local.$close());
    const email = "lin@example.test";
    const signUp = { name: "Lin", handle: "lin", regionId: "eu", timeZone: "UTC", locale: "en" };
    const { id } = await local.signIn.start({ method: { kind: "signUp", email, signUp } })
        .predicted;
    const read = async () =>
        present(await local.signIn.findFirst({ where: { id } }), "the sign-in").state;

    // answer the mailed code once the sign-in waits for it, then wait for the login
    await world.simulation.until(
        async () => (await read()).kind !== "starting",
        SIGN_IN_MILLISECONDS,
    );
    const waiting = await read();
    const codes = await world.universe.mail.codes();
    const code = codes.findLast((mailed) => mailed.email === email);
    await local.signIn.answer({ id, code: present(code, "the mailed code").otp }).predicted;
    await world.simulation.until(
        async () => (await read()).kind === "signedIn",
        SIGN_IN_MILLISECONDS,
    );
    const signedIn = await read();

    // expect the wait for the mailed code, then the login the machine signed in, each step logged
    const logins = await (await device.local()).login.findMany();
    const logged = world.simulation.telemetry.logs
        .filter(({ attributes }) => attributes["destack.id"] === id)
        .map(({ eventName, attributes }) => [
            eventName,
            attributes["destack.sign_in.method"] ?? attributes["destack.sign_in.state"],
        ]);
    expect({ waiting, signedIn, logins: logins.map((login) => login.id), logged }).toEqual({
        waiting: { kind: "waiting", email },
        signedIn: { kind: "signedIn", login: logins[0]?.id },
        logins: [expect.any(String)],
        logged: [
            ["destack.sign_in.started", "signUp"],
            ["destack.sign_in.advanced", "waiting"],
            ["destack.sign_in.advanced", "enrolling"],
            ["destack.sign_in.advanced", "signedIn"],
        ],
    });
});

test("fail a sign-in the machine does not start", async () => {
    // leave every sign-in as its program started it
    const follow = vi
        .spyOn(SignInController.prototype, "follow")
        .mockImplementation(async (_rows, { signal, synced }) => {
            synced();
            await waitAborted(signal);
        });
    const { device, world } = await TestComputer.open();
    const refused = await world.simulation.wait(
        refusal(device.signIn({ kind: "email", email: OWNER_EMAIL }, async () => {})),
    );
    follow.mockRestore();

    // say what did not answer, and leave no sign-in behind
    const local = await device.objects({ signIn: signInHandler.object });
    const left = await local.signIn.findMany();
    await local.$close();
    expect({ refused, left }).toEqual({
        refused: [
            "BAD_GATEWAY",
            "SIGN_IN_UNREACHABLE",
            "could not sign in: this computer's machine did not answer within 60 seconds",
        ],
        left: [],
    });
});
