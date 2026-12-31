import {
    AccessContext,
    Grant,
    type GrantPermission,
    InstallationId,
    principal,
    Role,
} from "@destack/access";
import { TestAccess } from "@destack/access/test";
import { HOME_INSTALLATION, Space, space } from "@destack/account/object";
import { eq } from "@destack/db";
import { installation } from "@destack/installation/object";
import type { TestSpace } from "@destack/machine/test";
import { CallSite, comment, relationship } from "@destack/object";
import objectPackage from "@destack/object/package";
import { present } from "@destack/schema";
import { RequestId, Subject } from "@destack/sync";
import { expect, refusal, test } from "@destack/test";
import { notice } from "../object/index.ts";
import { article, TestActivity } from "../test/index.ts";
import { document, NOTES } from "../test/notes.ts";
import { TestNotification } from "../test/notification.ts";

/** Act for a person in a space through its installations. */
async function openInstallations(fixture: TestSpace, person: Subject) {
    // find Home, and grant an installation some permissions of the person in the space
    const { database, environment, simulation } = fixture;
    const homeId = await InstallationId.of(fixture, HOME_INSTALLATION, environment.crypto);
    const home = principal.installation.reference(fixture.id, homeId);
    const access = new TestAccess(database, environment);
    const grant = async (delegate: Subject, permissions: readonly GrantPermission[]) => {
        const scoped = permissions.map((entry) => ({ ...entry, scope: fixture.id }));
        await access.approve(delegate, scoped);
        await access.replicateGrant(person, delegate, scoped);
    };

    // answer the person's notice in a request of an installation
    const answer = async (delegate: Subject, name: string, action: string, text?: string) => {
        const snapshot = database.snapshot();
        const recipient = Subject.object(person);
        const found = await snapshot.read(notice.table).findFirst({ where: { name, recipient } });
        const now = simulation.clock.now();
        const caller = await Grant.act(snapshot, { delegator: person, delegate }, now);
        const credential = {
            kind: "installation",
            id: "session",
            audience: objectPackage.id,
            scope: fixture.id,
            verifiedAt: now,
            expiresAt: now + 60_000,
        };
        const call = notice.call("act", {
            spaceId: fixture.id,
            id: present(found, `the notice '${name}'`).id,
            action,
            ...(text === undefined ? {} : { text }),
        });
        const store = await fixture.store();
        await store.mutate(
            AccessContext.of(caller, now, { credential }),
            { id: RequestId.create(environment), calls: [call] },
            { site: CallSite.client },
        );
    };

    return { home, grant, answer };
}

/** Ask bob for his approval of alice's document. */
async function openReview() {
    // share a document of alice with bob, and ask him for his approval
    const fixture = await TestNotification.open();
    const { scope } = fixture;
    const { id } = await fixture.call(
        "alice",
        document.call("create", { ...scope, title: "Plan", body: [] }),
    );
    const object = document.reference(scope.spaceId, id);
    const bob = fixture.subject("bob");
    await fixture.call(
        "alice",
        relationship.call("create", { object, role: Role.EDITOR, subject: bob }),
    );
    await fixture.call("alice", document.call("update", { ...scope, id, reviewer: bob }));
    await fixture.simulation.idle();

    // find the documents' installation, and read who approved the document
    const where = { packageId: NOTES.id };
    const installed = await fixture.space.database
        .snapshot()
        .read(installation.table)
        .findFirst({ where });
    const notes = principal.installation.reference(
        fixture.space.id,
        present(installed, "the documents' installation").id,
    );
    const approver = async () =>
        (await fixture.call("bob", document.call("get", { ...scope, id }))).approvedBy;

    return { fixture, bob, notes, approver, ...(await openInstallations(fixture.space, bob)) };
}

test("answer in Home as the app does", async () => {
    // let Home read notices alone
    const { fixture, bob, notes, home, grant, answer, approver } = await openReview();
    await using _ = fixture;
    await grant(home, [{ permission: notice.permission("read") }]);
    const approve = () => answer(home, "review", "document.approve");

    // answer without a grant to the app, with one that reads, and with one that writes on approval
    const missing = await refusal(approve());
    await grant(notes, [{ permission: document.permission("read") }]);
    const reading = await refusal(approve());
    await grant(notes, [
        { permission: document.permission("read") },
        { permission: document.permission("write"), mode: "approval" },
    ]);
    const waiting = await refusal(approve());
    expect([missing[1], reading[1], waiting[1], await approver()]).toEqual([
        "GRANT_DENIED",
        "GRANT_DENIED",
        "APPROVAL_DENIED",
        null,
    ]);

    // answer once the app may write
    await grant(notes, [{ permission: document.permission("write") }]);
    await approve();
    expect(await approver()).toEqual(bob);
});

test("refuse an answer of another installation", async () => {
    // let the app and Home read notices and write documents
    const { fixture, notes, home, grant, answer, approver } = await openReview();
    await using _ = fixture;
    for (const installed of [notes, home]) {
        await grant(installed, [
            { permission: notice.permission("read") },
            { permission: document.permission("write") },
        ]);
    }

    // answer as the app, then as Home once the space states another package as its Home
    const app = await refusal(answer(notes, "review", "document.approve"));
    const { database, id } = fixture.space;
    const { installations } = await Space.read(database.snapshot(), id);
    const replaced = installations.map((entry) =>
        entry.name === HOME_INSTALLATION ? { ...entry, packageId: NOTES.id } : entry,
    );
    await database.transaction(
        async (transaction) =>
            await transaction
                .update(space.table)
                .set({ installations: replaced })
                .where(eq(space.table.id, id)),
    );
    const other = await refusal(answer(home, "review", "document.approve"));
    const denied = [
        "FORBIDDEN",
        "ACTOR_DENIED",
        "action 'document.approve' is forbidden: a notice is answered by its person or in Home",
    ];
    expect([app, other, await approver()]).toEqual([denied, denied, null]);
});

test("reply in Home", async () => {
    // share an article of alice with bob, who comments on it
    await using fixture = await TestActivity.open();
    const { scope, actors } = fixture;
    const { id } = await fixture.call(
        "alice",
        article.call("create", { ...scope, title: "Launch plan" }),
    );
    const object = article.reference(scope.spaceId, id);
    await fixture.call(
        "alice",
        relationship.call("create", { object, role: Role.COMMENTER, subject: actors.bob }),
    );
    const first = await fixture.call(
        "bob",
        comment.call("create", {
            scope: scope.spaceId,
            ...TestActivity.host(article, id),
            body: [{ text: "Looks good" }],
        }),
    );
    await fixture.call(
        "alice",
        comment.call("reply", { scope: scope.spaceId, id: first.id, body: [{ text: "Thanks" }] }),
    );
    await fixture.simulation.idle();

    // reply with Home reading notices alone
    const { home, grant, answer } = await openInstallations(fixture.space, actors.bob);
    await grant(home, [{ permission: notice.permission("read") }]);
    await answer(home, "reply", "comment.reply", "Shipping");
    const comments = await fixture.list("bob", comment);
    expect(comments.map((row) => [row.author, row.thread?.id ?? null])).toEqual([
        [actors.bob, null],
        [actors.alice, first.id],
        [actors.bob, first.id],
    ]);
});
