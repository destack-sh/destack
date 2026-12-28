import { APPROVAL_REQUEST_PATH, type ApprovalRequestReview } from "@destack/account/authentication";
import installationPackage from "@destack/installation/package";
import { type Message, SOURCE_LOCALIZATION } from "@destack/locale";
import { approval } from "@destack/object";
import { ObjectCollection } from "@destack/object/client";
import { type Identifier, present, Version } from "@destack/schema";
import { expect, refusal, test } from "@destack/test";
import {
    FIXTURE_RELEASE,
    OWNER_EMAIL,
    TestComputer,
    TestDistribution,
} from "@destack/machine/computer/test";
import * as scenarios from "../scenario/home.ts";
import { HOME, TestWorld } from "../test/world.ts";

/** The release of the apps that asks for the camera. */
const NEXT = Version.next(FIXTURE_RELEASE);
/** The release after it, which replaces a waiting update. */
const LATER = Version.next(NEXT);

/** Update apps on a laptop behind the relay, with a plan waiting for its owner in a browser. */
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

    // sign the owner in on the universe's own pages
    const browser = universe.browser();
    await browser.signIn(OWNER_EMAIL, () => universe.code());

    return { world, home, computer, space, read, wait, browser };
}

/** Write a page's text in the source language. */
function write(text: Message | string): string {
    return typeof text === "string" ? text : SOURCE_LOCALIZATION.render(text);
}

/** Write what a page shows of an approval as text. */
function shown(asked: ApprovalRequestReview) {
    const { review, deletions, location } = asked;

    return {
        state: review.state,
        isDecider: review.isDecider,
        isAct: review.isAct,
        title: write(review.title),
        object: review.object.title,
        requester: review.requester.title,
        access: review.access.map(({ title, actions }) => [write(title), ...actions]),
        deletions,
        location,
    };
}

test("approve a computer's plan on the universe's page", async () => {
    // read the approval as the page does, coming from the space's Home
    const { world, computer, space, read, wait, browser } = await openWaiting();
    const home = `https://laptop--${world.owner.handle}.destack.space/notifications`;
    const asked = { space, id: await wait(), return: home };
    const page = browser.issuer.approval(asked);
    const review = await page.review();
    expect({
        machine: computer.machine.origin,
        icon: review.review.object.icon,
        shown: shown(review),
    }).toEqual({
        machine: `https://${computer.machine.id}.destack.computer`,
        icon: { icon: "layout-grid" },
        shown: {
            state: "requested",
            isDecider: true,
            isAct: true,
            title: `Update \u2068Apps\u2069 to \u2068${NEXT}\u2069`,
            object: "Apps",
            requester: "Apps",
            access: [["Your camera", "use"]],
            deletions: [],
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
    await home.publish(await TestDistribution.asking("apps", LATER));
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
            access: [["installations", "apply"]],
            title: `Update \u2068Apps\u2069 to \u2068${NEXT}\u2069`,
        },
        late: [
            "PRECONDITION_FAILED",
            "TRANSITION_BLOCKED",
            "cannot 'approve' approval: 'state' is 'withdrawn'",
        ],
        current: {
            ...texts,
            state: "requested",
            access: [["Your camera", "use"]],
            title: `Update \u2068Apps\u2069 to \u2068${LATER}\u2069`,
        },
        states: ["withdrawn", "requested"],
    });
});
