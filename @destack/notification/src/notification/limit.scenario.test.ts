import { Role } from "@destack/access";
import * as account from "@destack/account/object";
import { comment, relationship } from "@destack/object";
import { expect, test } from "@destack/test";
import { notice } from "../object/index.ts";
import { type Actor, article, TestActivity } from "../test/index.ts";

/** Read each link of a text as its words. */
const words = (text: string | null) => text?.replaceAll(/\[([^\]]*)\]\([^)]*\)/gu, "$1");

test("tell a space's reader nothing from a limited article", async () => {
    // let dave read every article of the space by a role
    await using fixture = await TestActivity.open();
    const { scope, actors, space } = fixture;
    await space.role(
        "article-reader",
        [account.space.permission("read"), article.permission("read"), comment.permission("read")],
        [actors.dave],
    );

    // mention dave and bob on an open article and a limited one that bob is shared on
    for (const inheritance of ["inherit", "limit"] as const) {
        const { id } = await fixture.call(
            "alice",
            article.call("create", { ...scope, title: `${inheritance} plan`, inheritance }),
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
                    { text: `${inheritance} words ` },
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
            words(row.title),
            words(row.body),
        ]);

    expect({ bob: await told("bob"), dave: await told("dave") }).toEqual({
        bob: ["inherit", "limit"].flatMap((name) => [
            ["share", `alice@example.test shared ${name} plan with you`, "You can view"],
            [
                "mention",
                `alice@example.test mentioned you in ${name} plan`,
                `${name} words @bob@example.test@dave@example.test`,
            ],
        ]),
        dave: [
            [
                "mention",
                "alice@example.test mentioned you in inherit plan",
                "inherit words @bob@example.test@dave@example.test",
            ],
        ],
    });
});
