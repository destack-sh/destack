import accountPackage from "@destack/account/package";
import { APPROVAL_REQUEST_PATH, type ApprovalRequestReview } from "@destack/account/authentication";
import installationPackage from "@destack/installation/package";
import { type Message, SOURCE_LOCALIZATION } from "@destack/locale";
import { approval } from "@destack/object";
import { ObjectCollection } from "@destack/object/client";
import { BuildManifest } from "@destack/package/manifest";
import { type Identifier, present } from "@destack/schema";
import { expect, refusal, test } from "@destack/test";
import {
    FIXTURE_RELEASE,
    NEXT_RELEASE,
    OWNER_EMAIL,
    TestComputer,
    TestDistribution,
} from "@destack/machine/computer/test";
import * as scenarios from "../scenario/home.ts";
import { HOME, TestWorld } from "../test/world.ts";

/** Install apps on a laptop behind the relay, with a plan waiting for its owner in a browser. */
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

    // let every plan of the space wait for the owner
    const session = await computer.device.session(login.id);
    await session
        .client(accountPackage)
        .space.update({ accountId: world.owner.account, id: space, approval: "safe" });

    // install apps
    const stacks = ObjectCollection.http(
        installationPackage,
        session.endpoint(installationPackage.id, await computer.device.host({ space })),
        computer.environment,
    );
    const build = await TestDistribution.fixture(NEXT_RELEASE.fixture);
    await home.publish(TestDistribution.imageOf(NEXT_RELEASE.fixture));
    const { id } = await stacks.installation.create({
        scope: space,
        packageId: BuildManifest.package(build.manifest).id,
        name: "apps",
        source: { kind: "channel", channel: "latest" },
        trust: "untrusted",
    });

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

    // sign the owner in on the universe's own pages
    const browser = universe.browser();
    await browser.signIn(OWNER_EMAIL, () => universe.code());

    return { world, home, computer, space, id, stacks, read, wait, browser };
}

/** Write a page's text in the source language. */
function write(text: Message | string): string {
    return typeof text === "string" ? text : SOURCE_LOCALIZATION.render(text);
}

/** Write what a page shows of an approval as text. */
function shown(asked: ApprovalRequestReview) {
    const { review, requests, deletions, steps, location, version, current } = asked;

    return {
        state: review.state,
        isDecider: review.isDecider,
        isAct: review.isAct,
        title: write(review.title),
        object: review.object.title,
        requester: review.requester.title,
        permissions: review.permissions.map(({ description }) => write(description)),
        requests: requests.map(write),
        deletions: deletions.map(write),
        steps: steps.length,
        location,
        versions: [current, version],
    };
}

test("approve a computer's plan on the universe's page", async () => {
    // read the approval as the page does, coming from the space's Home
    const { world, computer, space, id, stacks, read, wait, browser } = await openWaiting();
    const home = `https://laptop--${world.owner.handle}.destack.space/notifications`;
    const asked = { space, id: await wait(), return: home };
    const page = browser.issuer.approval(asked);
    const review = await page.review();
    const planned = present(await stacks.installation.plan({ scope: space, id }), "the plan");
    expect({
        machine: computer.machine.origin,
        steps: review.steps,
        icon: review.review.object.icon,
        shown: shown(review),
    }).toEqual({
        machine: `https://${computer.machine.id}.destack.computer`,
        steps: planned.plan.steps
            .filter(({ risk }) => risk !== "privileged" && risk !== "destructive")
            .map((step) => `${step.target}: ${step.detail}`),
        icon: { icon: "layout-grid" },
        shown: {
            state: "requested",
            isDecider: true,
            isAct: true,
            title: `Update \u2068Apps\u2069 to \u2068${FIXTURE_RELEASE}\u2069`,
            object: "Apps",
            requester: "Apps",
            permissions: [],
            requests: [],
            deletions: [],
            steps: planned.plan.steps.length,
            versions: [undefined, FIXTURE_RELEASE],
            location: home,
        },
    });

    // approve it, going back to that Home
    const outcome = await page.decide("approve");
    expect([outcome, (await read()).map((row) => row.state)]).toEqual([
        { location: home },
        ["approved"],
    ]);
});

test("refuse another site, person and plan", async () => {
    // refuse a browser nobody signed in to
    const { world, home, computer, space, read, wait, browser } = await openWaiting();
    const { universe } = world;
    const asked = { space, id: await wait() };
    const signedOut = await refusal(universe.browser().issuer.approval(asked).review());
    await universe.signIn("stranger@example.test");
    const stranger = universe.browser();
    await stranger.signIn("stranger@example.test", () => universe.code());

    // refuse a decision another site posts with the owner's cookies
    const forged = await browser.send(
        new Request(`${browser.base}${APPROVAL_REQUEST_PATH}`, {
            method: "POST",
            headers: {
                origin: "https://attacker.test",
                "sec-fetch-site": "cross-site",
                "content-type": "application/json",
                cookie: [...browser.cookies].map(([name, value]) => `${name}=${value}`).join("; "),
            },
            body: JSON.stringify({ ...asked, decision: "approve" }),
        }),
    );

    // refuse a way back that is no address
    const invalid = await refusal(browser.issuer.approval({ ...asked, return: "home" }).review());

    // go back to the person's own Home instead of another site
    const elsewhere = { ...asked, return: "https://attacker.test/laptop" };
    const { location } = await browser.issuer.approval(elsewhere).review();

    // refuse the question of a version a newer one replaced
    await home.publish(TestDistribution.imageOf(NEXT_RELEASE.name));
    const next = { space, id: await wait(asked.id) };
    const replaced = browser.issuer.approval(asked);
    const old = shown(await replaced.review());
    const late = await refusal(replaced.decide("approve"));
    const current = shown(await browser.issuer.approval(next).review());
    const states = (await read()).map((row) => row.state);

    // fail while the computer is off
    await computer.close();
    const off = await refusal(world.simulation.wait(browser.issuer.approval(next).review()));

    // refuse a person outside the space without calling its computer
    const outside = [
        await refusal(stranger.issuer.approval(asked).review()),
        await refusal(stranger.issuer.approval(asked).decide("approve")),
    ];

    // compare every answer: the replaced version ran nothing, and the next one still waits
    const missing = ["NOT_FOUND", "APPROVAL_NOT_FOUND", "approval not found"];
    const own = "https://universe.test/start";
    const texts = {
        isDecider: true,
        isAct: true,
        object: "Apps",
        requester: "Apps",
        requests: [],
        deletions: [],
        location: own,
    };
    expect({ signedOut, outside, forged: await forged.json(), location, off, invalid }).toEqual({
        signedOut: [
            "UNAUTHORIZED",
            "SIGN_IN_UNAUTHENTICATED",
            "authentication required: the person is not signed in",
        ],
        outside: [missing, missing],
        forged: {
            defined: true,
            code: "FORBIDDEN",
            status: 403,
            message: "request is forbidden: came with origin 'https://attacker.test'",
            reason: "ORIGIN_DENIED",
            domain: "@destack/account",
        },
        location: own,
        off: [
            "SERVICE_UNAVAILABLE",
            "MACHINE_UNAVAILABLE",
            "machine of the space is unavailable: it does not answer",
        ],
        invalid: ["BAD_REQUEST", "INPUT_INVALID", "invalid input: return: invalid URL"],
    });
    expect({ old, late, current, states }).toEqual({
        old: {
            ...texts,
            state: "withdrawn",
            permissions: ["Update itself"],
            title: `Update \u2068Apps\u2069 to \u2068${FIXTURE_RELEASE}\u2069`,
            steps: 0,
            versions: [undefined, undefined],
        },
        late: [
            "PRECONDITION_FAILED",
            "TRANSITION_BLOCKED",
            "cannot 'approve' approval: 'state' is 'withdrawn'",
        ],
        current: {
            ...texts,
            state: "requested",
            permissions: [],
            title: `Update \u2068Apps\u2069 to \u2068${NEXT_RELEASE.version}\u2069`,
            steps: 20,
            versions: [undefined, NEXT_RELEASE.version],
        },
        states: ["withdrawn", "requested"],
    });
});
