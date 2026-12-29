import { Role } from "@destack/access";
import * as account from "@destack/account/object";
import { comment, relationship, role } from "@destack/object";
import objectPackage from "@destack/object/package";
import { present } from "@destack/schema";
import { expect, test } from "@destack/test";
import { notice } from "../object/index.ts";
import { NotificationContent } from "./content.ts";
import { type Actor, article, TestActivity } from "../test/index.ts";

/** Read each link of a text as its words. */
const words = (text: string | null) => text?.replaceAll(/\[([^\]]*)\]\([^)]*\)/gu, "$1");

test("tell a space's reader nothing from a private article", async () => {
    // let dave read every article of the space by a role
    await using fixture = await TestActivity.open();
    const { scope, actors, space } = fixture;
    await space.role(
        "article-reader",
        [account.space.permission("read"), article.permission("read"), comment.permission("read")],
        [actors.dave],
    );

    // mention dave and bob on an open article and a private one that bob is shared on
    for (const access of ["open", "private"] as const) {
        const { id } = await fixture.call(
            "alice",
            article.call("create", { ...scope, title: `${access} plan`, access }),
        );
        const object = article.reference(scope.spaceId, id);
        await fixture.call(
            "alice",
            relationship.call("create", { object, role: Role.VIEWER, subject: actors.bob }),
        );
        await fixture.call(
            "alice",
            comment.call("create", {
                scope: scope.spaceId,
                ...TestActivity.host(article, id),
                body: [
                    { text: `${access} words ` },
                    { node: { type: "mention", value: actors.bob } },
                    { node: { type: "mention", value: actors.dave } },
                ],
            }),
        );
    }
    await fixture.simulation.idle();

    // read what each person is told
    const told = async (actor: Actor) =>
        (await fixture.list(actor, notice)).map((row) => [
            row.name,
            NotificationContent.of(row).line(),
            words(row.body),
        ]);

    expect({ bob: await told("bob"), dave: await told("dave") }).toEqual({
        bob: ["open", "private"].flatMap((name) => [
            ["share", `${name} plan: alice@example.test shared this with you`, "You can view"],
            [
                "mention",
                `${name} plan: alice@example.test mentioned you`,
                `${name} words @bob@example.test@dave@example.test`,
            ],
        ]),
        dave: [
            [
                "mention",
                "open plan: alice@example.test mentioned you",
                "open words @bob@example.test@dave@example.test",
            ],
        ],
    });
});

test("take a member's notices of a shared article back as they leave the space", async () => {
    // share a private article with bob and carol, who read the space by a role
    await using fixture = await TestActivity.open();
    const { scope, actors, space, callers } = fixture;
    const { id } = await fixture.call(
        "alice",
        article.call("create", { ...scope, title: "Plan", access: "private" }),
    );
    const object = article.reference(scope.spaceId, id);
    for (const subject of [actors.bob, actors.carol]) {
        await fixture.call(
            "alice",
            relationship.call("create", { object, role: Role.VIEWER, subject }),
        );
    }
    await fixture.simulation.idle();
    const told = async () => ({
        bob: (await fixture.list("bob", notice)).map((row) => NotificationContent.of(row).line()),
        carol: (await fixture.list("carol", notice)).map((row) =>
            NotificationContent.of(row).line(),
        ),
    });
    const before = await told();

    // leave the space as bob, through each role he has there
    const place = account.space.reference(space.account, space.id);
    const { relationship: relationships } = space.person(space.owner).client(objectPackage);
    const bindings = await relationships.findMany({
        scope: space.id,
        where: { object: place, subject: actors.bob },
    });
    for (const { roleId } of bindings) {
        await callers.bob.client(objectPackage).relationship.leave({
            object: place,
            role: role.reference(space.id, present(roleId, "the role")),
        });
    }
    await fixture.simulation.idle();

    const shared = "Plan: alice@example.test shared this with you";
    expect({ left: bindings.length, before, after: await told() }).toEqual({
        left: 1,
        before: { bob: [shared], carol: [shared] },
        after: { bob: [], carol: [shared] },
    });
});
