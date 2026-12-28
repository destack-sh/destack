import { Role } from "@destack/access";
import { comment, reaction, relationship } from "@destack/object";
import { Mention } from "@destack/object/markdown";
import { expect, test } from "@destack/test";
import { notice } from "../object/index.ts";
import { type Actor, article, TestActivity } from "../test/index.ts";

test("tell a comment's author who reacts to it", async () => {
    await using fixture = await TestActivity.open();
    const { scope, actors } = fixture;

    // share an article with three commenters, one of whom comments
    const draft = await fixture.call(
        "alice",
        article.call("create", { ...scope, title: "Launch plan" }),
    );
    for (const actor of ["bob", "carol", "dave"] as const) {
        await fixture.call(
            "alice",
            relationship.call("create", {
                object: article.reference(scope.spaceId, draft.id),
                role: Role.COMMENTER,
                subject: actors[actor],
            }),
        );
    }
    const words = await fixture.call(
        "bob",
        comment.call("create", {
            scope: scope.spaceId,
            ...TestActivity.host(article, draft.id),
            body: [{ text: "Ship it?" }],
        }),
    );

    // read what each person hears of reactions
    const told = async () => {
        await fixture.simulation.idle();
        const people = ["alice", "bob", "carol", "dave"] as const;
        const heard = await Promise.all(
            people.map(async (actor) =>
                (await fixture.list(actor, notice))
                    .filter((row) => row.name === "reaction")
                    .map((row) => [
                        actor,
                        row.title,
                        row.body,
                        row.icon,
                        row.count,
                        row.occurredAt,
                    ]),
            ),
        );

        return heard.flat();
    };
    const react = (actor: Actor, emoji: string) =>
        fixture.call(
            actor,
            reaction.call("create", {
                scope: scope.spaceId,
                ...TestActivity.host(comment, words.id),
                emoji,
            }),
        );
    const undo = (actor: Actor, id: string) =>
        fixture.call(actor, reaction.call("delete", { scope: scope.spaceId, id }));

    // tell nobody of the author's own reaction
    await react("bob", "🎉");
    expect(await told()).toEqual([]);

    // tell the author alone, naming the last person and counting each once
    const party = await react("carol", "🎉");
    const first = await told();
    const heart = await react("carol", "❤️");
    const again = await told();
    const rocket = await react("dave", "🚀");
    const second = await told();
    const page = Mention.link(comment.reference(scope.spaceId, words.id), "Launch plan");
    const carol = Mention.link(actors.carol, "carol@example.test");
    const dave = Mention.link(actors.dave, "dave@example.test");
    expect([first, again, second]).toEqual([
        [
            [
                "bob",
                `${carol} reacted to you in ${page}`,
                "Ship it?",
                { emoji: "🎉" },
                1,
                party.createdAt,
            ],
        ],
        [
            [
                "bob",
                `${carol} reacted to you in ${page}`,
                "Ship it?",
                { emoji: "🎉" },
                1,
                party.createdAt,
            ],
        ],
        [
            [
                "bob",
                `${dave} and 1 other reacted to you in ${page}`,
                "Ship it?",
                { emoji: "🚀" },
                2,
                rocket.createdAt,
            ],
        ],
    ]);

    // keep the time as a person leaves, then withdraw it with the last one
    await undo("dave", rocket.id);
    const left = await told();
    await undo("carol", party.id);
    await undo("carol", heart.id);
    expect([left, await told()]).toEqual([
        [
            [
                "bob",
                `${carol} reacted to you in ${page}`,
                "Ship it?",
                { emoji: "🎉" },
                1,
                rocket.createdAt,
            ],
        ],
        [],
    ]);
});

test("tell nobody of reactions to what they cannot read", async () => {
    await using fixture = await TestActivity.open();
    const { scope, actors } = fixture;

    // let a commenter comment, then take the article from them
    const draft = await fixture.call(
        "alice",
        article.call("create", { ...scope, title: "Launch plan" }),
    );
    const share = () =>
        fixture.call(
            "alice",
            relationship.call("create", {
                object: article.reference(scope.spaceId, draft.id),
                role: Role.COMMENTER,
                subject: actors.bob,
            }),
        );
    const shared = await share();
    const words = await fixture.call(
        "bob",
        comment.call("create", {
            scope: scope.spaceId,
            ...TestActivity.host(article, draft.id),
            body: [{ text: "Ship it?" }],
        }),
    );
    await fixture.call(
        "alice",
        relationship.call("delete", { scope: scope.spaceId, id: shared.id }),
    );

    // react to the comment meanwhile, then share the article again
    await fixture.call(
        "alice",
        reaction.call("create", {
            scope: scope.spaceId,
            ...TestActivity.host(comment, words.id),
            emoji: "👍",
        }),
    );
    await fixture.simulation.idle();
    await share();
    await fixture.simulation.idle();

    // tell the author of the shares alone
    const told = await fixture.list("bob", notice);
    expect(told.map((row) => row.name)).toEqual(["share"]);
});
