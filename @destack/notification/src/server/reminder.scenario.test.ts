import type { ObjectReference } from "@destack/sync";
import { expect, test } from "@destack/test";
import { NotificationContent } from "../notification/content.ts";
import { reminder } from "../object/index.ts";
import { agenda, meeting, NOTES, talk } from "../test/notes.ts";
import { TestNotification } from "../test/notification.ts";

/** The milliseconds of a minute. */
const MINUTE = 60_000;

/** The minutes of a day. */
const DAY = 1440;

test("remind before each start of a meeting that moves, and not before a cancelled one", async () => {
    // plan a daily standup in an hour and a review in two, reminding alice ten minutes before
    await using fixture = await TestNotification.open();
    const { scope } = fixture;
    const now = fixture.clock.now();
    const at = (minutes: number) => ({
        kind: "timed" as const,
        startsAt: now + minutes * MINUTE,
        endsAt: now + (minutes + 30) * MINUTE,
        zone: "Europe/Zurich",
    });
    const plan = async (title: string, minutes: number, isDaily: boolean) => {
        const rules = [{ frequency: "daily" as const }];
        const repeat = isDaily ? { rules, firstDay: 1 as const, added: [], skipped: [] } : null;
        const { id } = await fixture.call(
            "alice",
            meeting.call("create", { ...scope, title, when: at(minutes), repeat }),
        );
        await fixture.call(
            "alice",
            reminder.call("create", {
                ...scope,
                parent: meeting.reference(scope.spaceId, id),
                before: 10 * MINUTE,
            }),
        );

        return id;
    };
    const standup = await plan("Standup", 60, true);
    const review = await plan("Review", 120, false);
    await fixture.simulation.idle();

    // move the standup half an hour later, and cancel the review
    await fixture.call("alice", meeting.call("update", { ...scope, id: standup, when: at(90) }));
    await fixture.call("alice", meeting.call("cancel", { ...scope, id: review }));
    await fixture.simulation.idle();

    // count the reminders sent before and after each start comes due
    const counts: number[] = [];
    for (const minutes of [79, 81, 119, DAY + 79, DAY + 81]) {
        await fixture.reach(now + minutes * MINUTE);
        await fixture.simulation.idle();
        counts.push((await fixture.notices()).length);
    }
    const sent = (await fixture.notices()).map((each) => ({
        title: NotificationContent.of(each).line(),
        body: each.body,
        recipient: each.recipient.id,
        reason: each.reason,
        host: each.host.packageId,
        interruption: each.interruption,
    }));

    // remind of the standup on both days, as the app of the meetings
    const reminded = {
        title: "Standup: Reminder",
        recipient: fixture.subject("alice").id,
        reason: "reminder",
        host: NOTES.id,
        interruption: "timeSensitive",
    };
    expect({ counts, sent }).toEqual({
        counts: [0, 1, 1, 1, 2],
        sent: [
            { ...reminded, body: "Mon, Sep 28, 11:30 AM – 12:00 PM" },
            { ...reminded, body: "Tue, Sep 29, 11:30 AM – 12:00 PM" },
        ],
    });
});

test("remind again of a meeting moved later on the same day", async () => {
    // plan a meeting in an hour, reminding alice ten minutes before
    await using fixture = await TestNotification.open();
    const { scope } = fixture;
    const now = fixture.clock.now();
    const at = (minutes: number) => ({
        kind: "timed" as const,
        startsAt: now + minutes * MINUTE,
        endsAt: now + (minutes + 30) * MINUTE,
        zone: "Europe/Zurich",
    });
    const { id } = await fixture.call(
        "alice",
        meeting.call("create", { ...scope, title: "Review", when: at(60), repeat: null }),
    );
    const parent = meeting.reference(scope.spaceId, id);
    await fixture.call("alice", reminder.call("create", { ...scope, parent, before: 10 * MINUTE }));
    await fixture.simulation.idle();

    // move it two hours later once it reminded, then reach the new time
    await fixture.reach(now + 51 * MINUTE);
    await fixture.simulation.idle();
    await fixture.call("alice", meeting.call("update", { ...scope, id, when: at(180) }));
    await fixture.simulation.idle();
    await fixture.reach(now + 171 * MINUTE);
    await fixture.simulation.idle();

    // remind of both times
    const bodies = (await fixture.notices()).map((each) => each.body);
    expect(bodies).toEqual(["Mon, Sep 28, 1:00 – 1:30 PM", "Mon, Sep 28, 1:00 – 1:30 PM"]);
});

test("remind before each talk on an agenda, unless a talk has its own reminder", async () => {
    // plan a talk, remind alice ten minutes before every talk, then plan two more
    await using fixture = await TestNotification.open();
    const { scope } = fixture;
    const now = fixture.clock.now();
    const open = async (title: string) => {
        const { id } = await fixture.call("alice", agenda.call("create", { ...scope, title }));

        return agenda.reference(scope.spaceId, id);
    };
    const [day, other] = [await open("Day one"), await open("Day two")];
    const plan = async (title: string, minutes: number) => {
        const startsAt = now + minutes * MINUTE;
        const { id } = await fixture.call(
            "alice",
            talk.call("create", { ...scope, parent: day, title, startsAt }),
        );

        return id;
    };
    const remind = async (parent: ObjectReference, minutes: number) =>
        fixture.call(
            "alice",
            reminder.call("create", { ...scope, parent, before: minutes * MINUTE }),
        );
    await plan("Opening", 60);
    const { id: whole } = await remind(day, 10);
    await fixture.simulation.idle();
    const panel = await plan("Panel", 120);
    const moved = await plan("Moved", 150);
    await plan("Closing", 240);
    await fixture.simulation.idle();

    // remind of the panel half an hour before instead, and move one talk to another agenda
    await remind(talk.reference(scope.spaceId, panel), 30);
    await fixture.call("alice", talk.call("move", { ...scope, id: moved, parent: other }));
    await fixture.simulation.idle();

    // count the reminders before and after each comes due
    const counts: number[] = [];
    const reach = async (minutes: number) => {
        await fixture.reach(now + minutes * MINUTE);
        await fixture.simulation.idle();
        counts.push((await fixture.notices()).length);
    };
    for (const minutes of [49, 51, 89, 91, 111, 141]) {
        await reach(minutes);
    }

    // remind twenty minutes before from now on
    const target = { ...scope, id: whole };
    await fixture.call("alice", reminder.call("update", { ...target, before: 20 * MINUTE }));
    await fixture.simulation.idle();
    await reach(221);
    const titles = (await fixture.notices()).map((each) => each.change.title);

    // stop, which takes the notices of the agenda's reminder along
    await fixture.call("alice", reminder.call("delete", target));
    await plan("Dinner", 300);
    await fixture.simulation.idle();
    await reach(295);

    // remind of the opening, the panel by its own reminder, and the closing
    expect({ counts, titles }).toEqual({
        counts: [0, 1, 1, 2, 2, 2, 3, 1],
        titles: ["Opening", "Panel", "Closing"],
    });
});
