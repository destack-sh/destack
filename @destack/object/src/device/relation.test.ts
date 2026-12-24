import { type Policy, principal, relation } from "@destack/access";
import { TestAccess } from "@destack/access/test";
import { argument, plural, t } from "@destack/locale";
import { Scope } from "@destack/sync";
import { expect, test } from "@destack/test";
import { defineObject, definePackage, field, type ObjectType } from "../index.ts";
import { users } from "../../tests/fixture/user.ts";
import { testIdentity, TestObjectStore } from "../test/index.ts";

/** The space. */
const SPACE = principal.space.reference(
    Scope.universe.id,
    "space-01996ab0-0000-7000-8000-000000000612",
);

/** Declare teams with one kind of member, and the plans that a team's members read. */
function declareTeams<const Name extends string>(name: Name, member: Policy) {
    const team = defineObject(
        {
            name: `${name}-team`,
            plural: `${name}-teams`,
            title: t`${plural(argument("count"), { one: "team", other: "teams" })}`,
            scope: [principal.space],
            fields: { owner: field.reference(principal.user).caller().hidden() },
            access: {
                relations: { member: { subjects: [member] } },
                permissions: { write: relation("owner"), read: relation("owner") },
            },
        },
        (method) => ({ create: method.create({ permission: "write" }) }),
    );
    const plan = defineObject(
        {
            name: `${name}-plan`,
            plural: `${name}-plans`,
            title: t`${plural(argument("count"), { one: "plan", other: "plans" })}`,
            scope: [principal.space],
            fields: { owner: field.reference(principal.user).caller().hidden() },
            access: {
                relations: { team: { subjects: [team.members("member")] } },
                permissions: { write: relation("owner"), read: relation("team") },
            },
        },
        (method) => ({ create: method.create({ permission: "write" }) }),
    );

    return { team, plan };
}

/** Teams of people. */
const people = declareTeams("people", principal.user);

/** Teams that named people once, and name machines alone now. */
const machines = declareTeams("machine", principal.machine);

test("count a stored relationship on a device while its relation names its subject's kind", async () => {
    // make a team of each kind and its plan as alice, with bob stored as a member of both
    const teams = definePackage({
        ...testIdentity,
        objects: [people.team, people.plan, machines.team, machines.plan],
    });
    await using objects = await TestObjectStore.open({ packages: [teams], scope: SPACE });
    const { scope } = objects;
    const alice = objects.as(users.alice).client(teams);
    const access = new TestAccess(objects.database, objects.environment);
    const bob = principal.user.reference(Scope.universe.id, users.bob);
    const store = async (
        served: { readonly team: ObjectType; readonly plan: ObjectType },
        ids: { team: string; plan: string },
    ) => {
        const team = served.team.reference(scope, ids.team);
        await access.replicateRelationship(team, "member", bob);
        await access.replicateRelationship(served.plan.reference(scope, ids.plan), "team", {
            ...team,
            relation: "member",
        });
    };
    const [team, plan] = [
        await alice.peopleTeam.create({ scope }),
        await alice.peoplePlan.create({ scope }),
    ];
    const [other, hidden] = [
        await alice.machineTeam.create({ scope }),
        await alice.machinePlan.create({ scope }),
    ];
    await store(people, { team: team.id, plan: plan.id });
    await store(machines, { team: other.id, plan: hidden.id });

    // follow both plans on bob's device
    const device = await objects.replicate(
        { peoplePlan: people.plan, machinePlan: machines.plan },
        { scope, caller: bob },
    );
    device.peoplePlan.findMany({}).subscribe();
    device.machinePlan.findMany({}).subscribe();
    await device.$ready;
    await objects.simulation.idle();

    // list and read the plan of the team that names people alone
    expect({
        listed: [
            (await device.peoplePlan.findMany({})).map(({ id }) => id),
            (await device.machinePlan.findMany({})).map(({ id }) => id),
        ],
        checked: [
            await device.$check(people.plan, plan.id, "read").read(),
            await device.$check(machines.plan, hidden.id, "read").read(),
        ],
    }).toEqual({ listed: [[plan.id], []], checked: [true, false] });
});
