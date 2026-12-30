import { TEST_START, testSimulation } from "@destack/test/world";
import { expect, test } from "@destack/test";
import { Uuid } from "./uuid.ts";

/** Make randomness of all-ones bytes, which version and variant bits must overwrite. */
function ones() {
    return {
        bytes: (length: number) => new Uint8Array(length).fill(0xff),
        sequence: Uuid.sequence(),
    };
}

/** Make randomness of all-zero bytes. */
function zeros() {
    return {
        bytes: (length: number) => new Uint8Array(length),
        sequence: Uuid.sequence(),
    };
}

/** Create a UUIDv7 at a time from all-zero randomness. */
function createAt(now: number) {
    return Uuid.v7({ clock: { now: () => now }, random: zeros() });
}

test("lay out UUIDv7 bits", () => {
    expect([
        Uuid.v7({ clock: { now: () => TEST_START }, random: ones() }),
        Uuid.v7({ clock: { now: () => TEST_START + 1 }, random: zeros() }),
        Uuid.v7({ clock: { now: () => 2 ** 48 - 1 }, random: zeros() }),
    ]).toEqual([
        "01a0f4c2-c400-77ff-bfff-ffffffffffff",
        "01a0f4c2-c401-7000-8000-000000000000",
        "ffffffff-ffff-7000-8000-000000000000",
    ]);
});

test("roundtrip UUIDv7 timestamps", () => {
    const times = [TEST_START, TEST_START + 1, 2 ** 48 - 1];
    const read = times.map((now) =>
        Uuid.time(Uuid.v7({ clock: { now: () => now }, random: zeros() })),
    );

    expect(read).toEqual(times);
});

test("order UUIDv7s monotonically", () => {
    // draw twice in a millisecond, once after the clock moved back, then at a later one
    const random = ones();
    let now = TEST_START;
    const environment = { clock: { now: () => now }, random };
    const counted = [Uuid.v7(environment), Uuid.v7(environment)];
    now = TEST_START - 5;
    counted.push(Uuid.v7(environment));
    now = TEST_START + 1;
    counted.push(Uuid.v7(environment));

    // draw past the last counter, moving on to the next millisecond
    random.sequence.counter = 0xfff;
    counted.push(Uuid.v7(environment));

    expect(counted).toEqual([
        "01a0f4c2-c400-77ff-bfff-ffffffffffff",
        "01a0f4c2-c400-7800-bfff-ffffffffffff",
        "01a0f4c2-c400-7801-bfff-ffffffffffff",
        "01a0f4c2-c401-77ff-bfff-ffffffffffff",
        "01a0f4c2-c402-77ff-bfff-ffffffffffff",
    ]);
});

test("lay out UUIDv4 bits", () => {
    const drawn = new Uint8Array(16).fill(0xff);

    expect([
        Uuid.v4({ bytes: () => drawn, sequence: Uuid.sequence() }),
        Uuid.v4(zeros()),
        drawn,
    ]).toEqual([
        "ffffffff-ffff-4fff-bfff-ffffffffffff",
        "00000000-0000-4000-8000-000000000000",
        new Uint8Array(16).fill(0xff),
    ]);
});

test("refuse invalid times and draws", () => {
    // create at a time, or from a short draw, reading the range error
    const short = {
        bytes: (length: number) => new Uint8Array(length - 1),
        sequence: Uuid.sequence(),
    };
    const refused = [
        () => createAt(-1),
        () => createAt(2 ** 48),
        () => createAt(TEST_START + 0.5),
        () => Uuid.v4(short),
    ].map((create) => {
        try {
            return create();
        } catch (error) {
            return error instanceof RangeError ? error.message : "other";
        }
    });

    expect(refused).toEqual([
        "uuid time '-1' is outside 0 to 2^48 milliseconds",
        "uuid time '281474976710656' is outside 0 to 2^48 milliseconds",
        `uuid time '${TEST_START + 0.5}' is outside 0 to 2^48 milliseconds`,
        "random bytes are 15, not 16",
    ]);
});

test("hash the RFC 9562 example", async () => {
    // hash the namespace's bytes and the name with SHA-256 (RFC 9562 B.2)
    await using simulation = testSimulation();
    const { crypto } = simulation.environment("schema");
    const dns = "6ba7b810-9dad-11d1-80b4-00c04fd430c8";

    expect([
        await Uuid.v8(dns, "www.example.com", crypto),
        await Uuid.v8(dns, "www.example.org", crypto),
    ]).toEqual(["5c146b14-3c52-8afd-938a-375d0df1fbf6", "d44a3010-8e6d-8bfb-ae29-59e0267f6516"]);
});

test("refuse invalid namespaces", async () => {
    await using simulation = testSimulation();
    const { crypto } = simulation.environment("schema");

    await expect(Uuid.v8("6BA7B810-9DAD-11D1-80B4-00C04FD430C8", "x", crypto)).rejects.toThrow(
        new RangeError(
            "uuid namespace '6BA7B810-9DAD-11D1-80B4-00C04FD430C8' is no lowercase hyphenated uuid",
        ),
    );
});

test("shift UUIDs apart", () => {
    // draw some in a millisecond, and shift them by offsets below and above the range
    const environment = { clock: { now: () => TEST_START }, random: ones() };
    const drawn = [Uuid.v7(environment), Uuid.v7(environment), Uuid.v7(environment)];
    const shifted = drawn.map((uuid) => Uuid.shift(uuid, 2n));

    // expect their order, their time and their version to stay
    expect(shifted).toEqual([
        "01a0f4c2-c400-77ff-8000-000000000001",
        "01a0f4c2-c400-7800-8000-000000000001",
        "01a0f4c2-c400-7801-8000-000000000001",
    ]);
    expect(shifted.map((uuid) => Uuid.shift(uuid, 2n ** 62n - 2n))).toEqual(drawn);
});
