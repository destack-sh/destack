import { expect, test } from "@destack/test";
import { backlogPackage, openBacklog, throughApp } from "../../tests/fixture/backlog.ts";
import { users } from "../../tests/fixture/user.ts";

test("count the tasks a person sees", async () => {
    // open 1,600 tasks, 40 in each project
    await using objects = await openBacklog(1600);
    const { scope } = objects;
    const people = {
        owner: objects.as(users.alice).client(backlogPackage),
        member: objects.as(users.carol).client(backlogPackage),
        app: throughApp(objects),
    };

    // count them by status as the owner, the member and the member's app
    const counted = Object.entries(people).map(async ([name, { task }]) => {
        const groups = await task.aggregate({
            scope,
            values: { count: { function: "count" } },
            groupBy: ["status"],
        });

        return [name, groups.map(({ group, values }) => [group.status, values.count])] as const;
    });

    // expect the member to miss the 9 private projects that do not list them
    const states = ["backlog", "done", "started", "todo"];
    const part = states.map((status) => [status, 310]);
    expect(Object.fromEntries(await Promise.all(counted))).toEqual({
        owner: states.map((status) => [status, 400]),
        member: part,
        app: part,
    });
});
