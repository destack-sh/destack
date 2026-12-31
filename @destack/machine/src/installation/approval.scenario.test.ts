import { AccessContext, Caller, InstallationId, principal } from "@destack/access";
import { Account, HOME_INSTALLATION } from "@destack/account/object";
import installationPackage from "@destack/installation/package";
import { SOURCE_LOCALIZATION, t } from "@destack/locale";
import { approval, ApprovalReview, definePackage } from "@destack/object";
import { ObjectCollection } from "@destack/object/client";
import objectPackage from "@destack/object/package";
import { testIdentity } from "@destack/object/test";
import type { PackageVersion } from "@destack/package";
import { type Identifier, present, Version } from "@destack/schema";
import { Scope } from "@destack/sync";
import { expect, refusal, test } from "@destack/test";
import { ViewAddress } from "@destack/view/declare";
import {
    FIXTURE_RELEASE,
    OWNER_EMAIL,
    TestComputer,
    TestDistribution,
} from "@destack/machine/computer/test";
import {
    connectPage,
    install,
    launch,
    openSecond,
    task,
    tasks,
    tasksBuild,
    TestHome,
} from "../gateway/test/origin.ts";
import * as scenarios from "../scenario/home.ts";
import { HOME, TestWorld } from "../test/world.ts";

/** The release of the apps that asks for the camera. */
const NEXT = Version.next(FIXTURE_RELEASE);
/** The release after it, which replaces a waiting update. */
const LATER = Version.next(NEXT);
/** The tasks package with every permission of its person in the space. */
const WHOLE = definePackage(
    {
        ...testIdentity,
        objects: [task],
        capabilities: [
            {
                name: "main",
                reason: t`Run the package`,
                on: "install",
                grants: { user: { space: "*" } },
            },
        ],
    },
    { package: tasks },
);

/** Update apps on a laptop behind the relay, with a plan waiting for its owner in Home. */
async function openWaiting() {
    // serve a space on the owner's laptop, which the universe reaches through the relay
    const world = await TestWorld.open(scenarios.home);
    const { universe } = world;
    const home = await world.computer(HOME);
    const relay = { kind: "url", url: home.relay().url } as const;
    const { computer, login, space } = await TestComputer.serve(
        world,
        world.owner.account,
        "laptop",
        { relay },
    );

    // install apps and publish an update that asks for the camera
    const session = await computer.device.session(login.id);
    const stacks = ObjectCollection.http(
        installationPackage,
        session.endpoint(installationPackage.id, await computer.device.host({ space })),
        computer.environment,
    );
    const build = await TestDistribution.fixture("apps");
    await home.publish(TestDistribution.imageOf("apps"));
    const { id } = await computer.install(login.id, space, build, "apps");
    await stacks.installation.update({
        scope: space,
        id,
        source: { kind: "channel", channel: "latest" },
    });
    await home.publish(await TestDistribution.asking("apps", NEXT));

    // read the approvals in the space's own database
    const { database } = await computer.machine.space(space);
    const read = async () =>
        await database
            .snapshot()
            .read(approval.table)
            .findMany({ where: { scope: space } });
    const wait = async (after?: Identifier<"approval">) => {
        const find = async () =>
            (await read()).find((row) => row.state === "requested" && row.id !== after);
        await computer.waitUntil(database, async () => (await find()) !== undefined);

        return present(await find(), "the waiting approval").id;
    };

    // open Home in the owner's browser
    const address = `@${world.owner.handle}/laptop`;
    const served = { computer, cloud: home, login: login.id, spaceId: space, address };
    const owner = await universe.signIn(OWNER_EMAIL);
    const shell = await TestHome.signIn(served, owner);
    const page = connectPage(
        served,
        { origin: shell.origin, fetch: (request) => shell.send(request) },
        space,
    );

    return { served, home, owner, space, read, wait, shell, page };
}

test("approve an update in Home", async () => {
    // read the approval as Home does
    const { space, read, wait, page } = await openWaiting();
    const asked = { scope: space, id: await wait() };
    const review = ApprovalReview.parse(await page.run(approval, "review", asked));
    const { state, isDecider, isAct, title } = review;
    expect({ state, isDecider, isAct, title: write(title) }).toEqual({
        state: "requested",
        isDecider: true,
        isAct: true,
        title: `Update \u2068Apps\u2069 to \u2068${NEXT}\u2069`,
    });

    // approve it
    await page.run(approval, "approve", asked);
    expect((await read()).map((row) => row.state)).toEqual(["approved"]);
});

test("refuse an app and a replaced update", async () => {
    // open tasks, which acts for its person in the whole space
    const { served, home, space, read, wait, shell, page } = await openWaiting();
    const { device, environment } = served.computer;
    const app = await install(served, await tasksBuild(environment.crypto, WHOLE), "tasks");
    const session = await device.session(served.login);
    await launch(
        device,
        session,
        ViewAddress.of({ space: served.address, installation: "tasks", path: "/board" }),
    );

    // approve as the mounted tasks, which leaves the approval as it is
    const asked = { scope: space, id: await wait() };
    const before = await read();
    const mounted = await refusal(shell.callAs(page, app.id).run(approval, "approve", asked));
    expect(await read()).toEqual(before);

    // approve the update a newer one replaced
    await home.publish(await TestDistribution.asking("apps", LATER));
    await wait(asked.id);
    const late = await refusal(page.run(approval, "approve", asked));

    // compare the refusals: the newer update still waits
    expect({
        mounted,
        late,
        states: (await read()).map((row) => row.state),
    }).toEqual({
        mounted: [
            "FORBIDDEN",
            "DECIDER_DENIED",
            "approval decision is forbidden: an approval is decided by its approver, acting directly",
        ],
        late: [
            "PRECONDITION_FAILED",
            "TRANSITION_BLOCKED",
            "cannot 'approve' approval: 'state' is 'withdrawn'",
        ],
        states: ["withdrawn", "requested"],
    });
});

test("approve through a published Home", async () => {
    // read the Home of the space, of the person's own space and of a third one
    const { served, home, owner, space } = await openWaiting();
    const { spaceId: third } = await openSecond(served);
    const { machine, environment } = served.computer;
    const { id: person } = owner;
    const own = Account.home(Account.personal(person));
    const homeOf = async (id: Identifier<"space">) =>
        principal.installation.reference(
            id,
            await InstallationId.of({ id }, HOME_INSTALLATION, environment.crypto),
        );

    // open the person's own Home, and exchange its token for the space
    const subject = principal.user.reference(Scope.universe.id, person);
    const serving = await home.machine.space(own);
    await TestHome.signIn(
        { ...served, computer: home, spaceId: own, address: `@${owner.handle}` },
        owner,
    );
    const token = await serving
        .identityOf(await homeOf(own))
        .exchange(objectPackage.id, { subject, partition: space });
    const verified = await machine.verifier.verify(token, {
        audience: objectPackage.id,
        partition: space,
        now: environment.clock.now(),
    });
    const release = present(verified.credential.release, "the release the token states");
    const other = { ...release, id: tasks.id };

    // decide as each Home, with the release its space states
    const serves = await machine.space(space);
    const store = await serves.store();
    const decide = async (id: Identifier<"space">, stated?: PackageVersion) => {
        const now = environment.clock.now();
        const credential = {
            kind: "installation",
            id: "session",
            audience: objectPackage.id,
            scope: space,
            verifiedAt: now,
            expiresAt: now + 60_000,
            ...(stated === undefined ? {} : { release: stated }),
        };
        const caller = { ...Caller.of(subject), actors: [await homeOf(id)] };

        return await serves.canApprove(AccessContext.of(caller, now, { credential }));
    };
    expect({
        token: await store.canApprove(
            AccessContext.of(verified.caller, environment.clock.now(), verified),
        ),
        space: await decide(space),
        own: await decide(own, release),
        ownBuild: await decide(own),
        ownOther: await decide(own, other),
        third: await decide(third, release),
    }).toEqual({
        token: true,
        space: true,
        own: true,
        ownBuild: false,
        ownOther: false,
        third: false,
    });
});

/** Write a title in the source language. */
function write(title: ApprovalReview["title"]): string {
    return typeof title === "string" ? title : SOURCE_LOCALIZATION.render(title);
}
