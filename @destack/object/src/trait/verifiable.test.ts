import { principal, relation, through } from "@destack/access";
import { type JsonObject, present, schema } from "@destack/schema";
import { type ObjectReference, Scope } from "@destack/sync";
import { expect, refusal, test } from "@destack/test";
import { defineObject, definePackage, field, verifiable, Verifiable } from "../index.ts";
import { TestObjectStore, testIdentity } from "../test/index.ts";
import { space } from "../test/space.ts";
import { users } from "../../tests/fixture/user.ts";
import { argument, plural, t } from "@destack/locale";

/** A guide its owner writes and vouches for, which any reader flags as outdated. */
const guide = defineObject(
    {
        name: "guide",
        plural: "guides",
        title: t`${plural(argument("count"), { one: "guide", other: "guides" })}`,
        scope: space,
        fields: {
            title: field.string(schema.string().min(1)),
            owner: field.reference(principal.user).caller().relate("owner"),
        },
        access: {
            permissions: {
                read: through("scope", "read"),
                write: relation("owner"),
                verify: relation("owner"),
            },
            reserved: ["verify"],
        },
        traits: [verifiable({ by: "verify", flag: "read" })],
    },
    (method) => ({ create: method.create() }),
);

/** Read a guide's verification and flag. */
function verificationOf(
    row: {
        readonly verifiedBy?: ObjectReference | null;
        readonly verifiedUntil?: number | null;
        readonly flaggedBy?: ObjectReference | null;
    },
    now: number,
) {
    const verification = {
        verifiedBy: row.verifiedBy ?? null,
        verifiedUntil: row.verifiedUntil ?? null,
        flaggedBy: row.flaggedBy ?? null,
    };

    return { ...verification, state: Verifiable.state(verification, now) };
}

/** Guides. */
const guidesPackage = definePackage({ ...testIdentity, objects: [guide] });

test("verify, flag and unverify a guide by its owner's permission", async () => {
    // serve a guide alice owns in a space bob reads
    await using objects = await TestObjectStore.open({
        packages: [guidesPackage],
        scope: space.reference(Scope.universe.id, "space-01996ab0-0000-7000-8000-000000000320"),
        owners: [principal.user.reference(Scope.universe.id, users.alice)],
    });
    const alice = objects.as(users.alice).client(guidesPackage);
    const bob = objects.as(users.bob).client(guidesPackage);
    const request = () => ({ spaceId: objects.scope });
    const owner = principal.user.reference(Scope.universe.id, users.alice);
    const reader = `${Scope.universe.id}/${users.bob}`;
    const { id } = await alice.guide.create({ ...request(), title: "Onboarding" });
    const now = objects.environment.clock.now();

    // verify it for a month as its owner, and refuse bob and a past time
    const month = now + 30 * 24 * 60 * 60 * 1000;
    const verified = verificationOf(
        await alice.guide.verify({ ...request(), id, until: month }),
        now,
    );
    const refused = [
        await refusal(bob.guide.verify({ ...request(), id, until: month })),
        await refusal(alice.guide.verify({ ...request(), id, until: now - 1 })),
    ];

    // flag it as bob, then verify it for good, then unverify it
    const flagged = verificationOf(await bob.guide.flag({ ...request(), id }), now);
    const verifiedRow = await alice.guide.verify({ ...request(), id });
    const forever = verificationOf(verifiedRow, now);
    const unverifiedRow = await alice.guide.unverify({ ...request(), id });
    const unverified = verificationOf(unverifiedRow, now);

    // offer unverify only on a verified guide, and refuse it on an unverified one
    const context = {
        subject: owner,
        scope: objects.scope,
        installation: undefined,
        moment: { now, timeZone: "UTC" },
    };
    const offeredOn = (row: JsonObject) =>
        guide
            .actions([row], [], context)
            .map(({ name }) => name)
            .filter((name) => name.includes("verify"));
    const offered = { verified: offeredOn(verifiedRow), unverified: offeredOn(unverifiedRow) };
    const again = await refusal(alice.guide.unverify({ ...request(), id }));

    // read the month's verification as expired once the month passed, and running at an unknown time
    const monthly = { verifiedBy: owner, verifiedUntil: month, flaggedBy: null };
    const expired = Verifiable.state(monthly, month);
    const unknown = Verifiable.state(monthly, undefined);

    // verifying needs the owner, which the access model reads from the guide's relation
    expect({
        verified,
        refused,
        flagged,
        forever,
        unverified,
        offered,
        again,
        expired,
        unknown,
    }).toEqual({
        verified: { verifiedBy: owner, verifiedUntil: month, flaggedBy: null, state: "verified" },
        refused: [
            [
                "FORBIDDEN",
                "PERMISSION_DENIED",
                `permission 'guide.verify' is forbidden: user '${reader}' cannot verify guide '${objects.scope}/${id}'`,
            ],
            [
                "BAD_REQUEST",
                "VERIFICATION_INVALID",
                `verification time '${String(now - 1)}' is invalid: it must be in the future`,
            ],
        ],
        flagged: {
            verifiedBy: null,
            verifiedUntil: null,
            flaggedBy: principal.user.reference(Scope.universe.id, users.bob),
            state: "flagged",
        },
        forever: { verifiedBy: owner, verifiedUntil: null, flaggedBy: null, state: "verified" },
        unverified: { verifiedBy: null, verifiedUntil: null, flaggedBy: null, state: "unverified" },
        offered: { verified: ["guide.verify", "guide.unverify"], unverified: ["guide.verify"] },
        again: [
            "PRECONDITION_FAILED",
            "OBJECT_BLOCKED",
            "cannot change guide: does not meet the condition of the method",
        ],
        expired: "expired",
        unknown: "verified",
    });
});

test("verify a guide for good from its action, given null for its time", async () => {
    // offer verify on a guide alice owns
    await using objects = await TestObjectStore.open({
        packages: [guidesPackage],
        scope: space.reference(Scope.universe.id, "space-01996ab0-0000-7000-8000-000000000321"),
        owners: [principal.user.reference(Scope.universe.id, users.alice)],
    });
    const alice = objects.as(users.alice).client(guidesPackage);
    const row = await alice.guide.create({ spaceId: objects.scope, title: "Onboarding" });
    const context = {
        subject: principal.user.reference(Scope.universe.id, users.alice),
        scope: objects.scope,
        installation: undefined,
        moment: { now: objects.environment.clock.now(), timeZone: "UTC" },
    };
    const verify = present(
        guide.actions([row], [], context).find(({ name }) => name === "guide.verify"),
        "the verify action",
    );
    const call = present(verify.call, "the verify call");
    const target = present(call.target, "the verify target");

    // resolve it on the guide without a time, then with none given, as a menu's "for good" gives
    const targets = { [target]: [guide.reference(objects.scope, row.id)] };
    const open = call.resolve([], targets);
    const answered = call.resolve([], { ...targets, until: null });
    const runner = { context, typeOf: () => guide, read: async () => [row] };
    const called = await call.calls(answered, runner);
    const verified = await alice.guide.verify({ spaceId: objects.scope, id: row.id, until: null });

    // offer the time while open, ask nothing once answered, and verify for good with none
    expect({
        open: open.asked.map((input) => [input.name, input.presence, input.isNullable]),
        answered: answered.asked.map((input) => input.name),
        until: called.map(({ input }) => input["until"]),
        verified: verified.verifiedUntil ?? null,
    }).toEqual({
        open: [["until", "optional", true]],
        answered: [],
        until: [null],
        verified: null,
    });
});
