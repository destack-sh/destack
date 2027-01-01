import { accessRequest, relationship } from "@destack/object";
import { Role } from "@destack/access";
import objectPackage from "@destack/object/package";
import { present } from "@destack/schema";
import type { ObjectReference } from "@destack/sync";
import { expect, refusal, test } from "@destack/test";
import { NotificationContent } from "../notification/content.ts";
import { draft, folder, meeting, notesPackage } from "../test/notes.ts";
import { TestNotification } from "../test/notification.ts";
import { notice } from "./notice.ts";

/** Order told people by their identifier. */
function byRecipient([one = ""]: readonly string[], [other = ""]: readonly string[]): number {
    return one.localeCompare(other);
}

test("ask for an object one cannot see, and get it from the inbox", async () => {
    // open alice's draft as bob, who learns that it exists alone
    await using fixture = await TestNotification.open();
    const { scope } = fixture;
    const list = await fixture.call("alice", folder.call("create", { ...scope, title: "List" }));
    const parent = folder.reference(scope.spaceId, list.id);
    const plan = await fixture.call(
        "alice",
        draft.call("create", { ...scope, title: "Plan", parent }),
    );
    const reference = draft.reference(scope.spaceId, plan.id);
    const bob = fixture.space.person(fixture.people.bob);
    const read = () => bob.client(notesPackage).draft.get({ scope: scope.spaceId, id: plan.id });
    const denied = await refusal(Promise.resolve(read()));
    const absent = draft.identifier("draft-01996ab0-0000-7000-8000-00000000abcd");
    const missing = await refusal(
        Promise.resolve(bob.client(notesPackage).draft.get({ scope: scope.spaceId, id: absent })),
    );
    const listed = await bob.client(notesPackage).draft.findMany({ scope: scope.spaceId });
    expect([denied, missing.slice(0, 2), listed]).toEqual([
        [
            "FORBIDDEN",
            "PERMISSION_DENIED",
            `permission 'draft.read' is forbidden: user 'universe/${fixture.subject("bob").id}' cannot read draft '${scope.spaceId}/${plan.id}'`,
        ],
        ["NOT_FOUND", "OBJECT_NOT_FOUND"],
        [],
    ]);

    // ask twice, which tells alice and the owner of the space once
    const { accessRequest: requests } = bob.client(objectPackage);
    const { scope: _scope, ...object } = reference;
    const ask = () =>
        requests.create({ ...accessRequest.in(scope.spaceId), object, role: Role.VIEWER });
    const first = await ask();
    const second = await ask();
    await fixture.simulation.idle();
    const told = async () =>
        (await fixture.notices()).filter((row) => row.name === "accessRequest");
    const waiting = await told();
    expect([
        second.id === first.id,
        waiting
            .map((row) => [row.recipient.id, NotificationContent.of(row).line(), row.body])
            .toSorted(byRecipient),
        waiting.map((row) => row.host),
    ]).toEqual([
        true,
        [fixture.space.owner.id, fixture.subject("alice").id]
            .map((id) => [id, "Plan: bob wants access", "Can view"])
            .toSorted(byRecipient),
        [reference, reference],
    ]);

    const asked = waiting.find((row) => row.recipient.id === fixture.subject("alice").id);

    // refuse another role while it is open, and owning the object
    const { spaceId } = scope;
    const other = await refusal(
        Promise.resolve(
            requests.create({ ...accessRequest.in(spaceId), object, role: Role.EDITOR }),
        ),
    );
    const owning = await refusal(
        Promise.resolve(
            requests.create({ ...accessRequest.in(spaceId), object, role: Role.OWNER }),
        ),
    );
    expect([other.slice(1), owning.slice(1)]).toEqual([
        ["OBJECT_BLOCKED", `cannot change request '${first.id}': it is open`],
        [
            "INPUT_INVALID",
            `role '${Role.OWNER.id}' is invalid: must be viewer, commenter or editor`,
        ],
    ]);

    // refuse bob's own answer, then approve as alice
    const own = await refusal(
        Promise.resolve(requests.approve({ ...accessRequest.in(scope.spaceId), id: first.id })),
    );
    await fixture.call(
        "alice",
        notice.call("act", {
            ...scope,
            id: present(asked, "alice's notice").id,
            action: "accessRequest.approve",
        }),
    );
    await fixture.simulation.idle();
    expect([own[1], (await read()).title, await told()]).toEqual(["PERMISSION_DENIED", "Plan", []]);

    // record the share once in the draft's history
    const grants = await fixture.space
        .person(fixture.people.alice)
        .client(objectPackage)
        .revision.findMany({
            scope: spaceId,
            where: { parent: { id: plan.id }, kind: "grant" },
        });
    expect(grants.map((row) => row.share)).toEqual([
        {
            subject: fixture.subject("bob"),
            before: null,
            after: { id: Role.VIEWER.id, name: "Viewer" },
        },
    ]);

    // ask again once the share is gone
    const shares = await fixture.call(
        "alice",
        relationship.call("unshare", {
            object: reference,
            subject: fixture.subject("bob"),
        }),
    );
    const again = await ask();
    expect([shares.length, again.id === first.id, again.state]).toEqual([1, true, "open"]);
});

test("settle a request once its object is shared or deleted", async () => {
    // ask to edit alice's draft, and to view a meeting
    await using fixture = await TestNotification.open();
    const { scope } = fixture;
    const { spaceId } = scope;
    const { accessRequest: requests } = fixture.space
        .person(fixture.people.bob)
        .client(objectPackage);
    const ask = ({ scope: _scope, ...object }: ObjectReference, role: typeof Role.VIEWER) =>
        requests.create({ ...accessRequest.in(spaceId), object, role });
    const plan = await fixture.call("alice", draft.call("create", { ...scope, title: "Plan" }));
    const days = { startsOn: "2027-01-04", endsOn: "2027-01-05" };
    const retreat = await fixture.call(
        "alice",
        meeting.call("create", { ...scope, title: "Retreat", when: { kind: "days", ...days } }),
    );
    const shared = draft.reference(spaceId, plan.id);
    await ask(shared, Role.EDITOR);
    await ask(meeting.reference(spaceId, retreat.id), Role.VIEWER);
    const read = async () => {
        await fixture.simulation.idle();
        const rows = await requests.findMany({ scope: spaceId, orderBy: { createdAt: "asc" } });
        const notices = await fixture.notices();
        const told = notices.filter((row) => row.name === "accessRequest");

        return { states: rows.map((row) => row.state), told: told.length };
    };
    const asked = await read();

    // share the draft for less than asked, then for as much, and delete the meeting
    const subject = fixture.subject("bob");
    const share = (role: typeof Role.VIEWER) =>
        fixture.call("alice", relationship.call("create", { object: shared, role, subject }));
    await share(Role.VIEWER);
    const viewing = await read();
    await share(Role.EDITOR);
    const editing = await read();
    await fixture.call("alice", meeting.call("delete", { ...scope, id: retreat.id }));
    const deleted = await read();
    expect({ asked, viewing, editing, deleted }).toEqual({
        asked: { states: ["open", "open"], told: 4 },
        viewing: { states: ["open", "open"], told: 4 },
        editing: { states: ["approved", "open"], told: 2 },
        deleted: { states: ["approved"], told: 0 },
    });
});
