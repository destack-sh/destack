import { TITLE_LINE } from "@destack/object";
import { expect, test } from "@destack/test";
import { reminder } from "../object/index.ts";
import { meeting, NOTES } from "../test/notes.ts";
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
        title: TITLE_LINE.plain(each.title),
        body: each.body,
        recipient: each.recipient.id,
        reason: each.reason,
        appId: each.appId,
        interruption: each.interruption,
    }));

    // remind of the standup on both days, as the app of the meetings
    const reminded = {
        title: "Standup",
        recipient: fixture.subject("alice").id,
        reason: "reminder",
        appId: NOTES.id,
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
