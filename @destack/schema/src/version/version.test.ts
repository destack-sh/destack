import { expect, test } from "@destack/test";
import { Version } from "./version.ts";

test("order releases by year, month and release, source just before the release it becomes", () => {
    const versions = ["2026.10.0", "2026.9.1-dev", "2026.9.1", "2027.1.0", "2026.9.0"];

    expect(versions.toSorted((left, right) => Version.compare(left, right))).toEqual([
        "2026.9.0",
        "2026.9.1-dev",
        "2026.9.1",
        "2026.10.0",
        "2027.1.0",
    ]);
});

test("accept calendar releases and source on its way to one", () => {
    const candidates = [
        "2026.9.0",
        "2026.12.3-dev",
        "dev",
        "2026.12.3-dev.4",
        "1.2.3",
        "2026.13.0",
        "2026.09.0",
        "2026.9.0-beta.1",
        "2026.9",
    ];

    expect(
        candidates.map((candidate) => [candidate, Version.safeParse(candidate).success]),
    ).toEqual([
        ["2026.9.0", true],
        ["2026.12.3-dev", true],
        ["dev", false],
        ["2026.12.3-dev.4", false],
        ["1.2.3", false],
        ["2026.13.0", false],
        ["2026.09.0", false],
        ["2026.9.0-beta.1", false],
        ["2026.9", false],
    ]);
});

test("read the release a version is or is on its way to", () => {
    expect([Version.release("2026.9.1"), Version.release("2026.9.2-dev")]).toEqual([
        "2026.9.1",
        "2026.9.2",
    ]);
});

test("write the first release of a time's UTC month", () => {
    expect([
        Version.first(Date.UTC(2026, 10, 17, 3)),
        Version.first(Date.UTC(2026, 11, 31, 23, 59)),
        Version.first(Date.UTC(2027, 0, 1)),
    ]).toEqual(["2026.11.0", "2026.12.0", "2027.1.0"]);
});

test("name the next release after a release, and refuse source", () => {
    expect([
        ["2026.9.0", "2026.12.4"].map((version) => Version.next(version)),
        [Version.isRelease("2026.9.0"), Version.isRelease("2026.9.1-dev")],
    ]).toEqual([
        ["2026.9.1", "2026.12.5"],
        [true, false],
    ]);
    expect(() => Version.next("2026.9.1-dev")).toThrow(
        new TypeError("version '2026.9.1-dev' is not a release"),
    );
});

test("write source's version after its last release, else after none in the month", () => {
    const at = Date.UTC(2026, 10, 28);

    expect([Version.source("2026.11.16", at), Version.source(undefined, at)]).toEqual([
        "2026.11.17-dev",
        "2026.11.0-dev",
    ]);
});

test("meet a range from its minimum on, source by its release, and any tag", () => {
    const cases = [
        ["2026.11.0", ">=2026.11.0"],
        ["2026.12.3", ">=2026.11.0"],
        ["2026.10.0", ">=2026.11.0"],
        ["2026.11.0", "2026.11.0"],
        ["2026.11.1", "2026.11.0"],
        ["2026.11.17-dev", ">=2026.11.0"],
        ["2026.10.1-dev", ">=2026.11.0"],
        ["2026.11.0", "*"],
        ["2026.11.17-dev", "*"],
        ["2026.11.17-dev", "latest"],
        ["2026.11.0", "next"],
    ] as const;

    expect(cases.map(([version, range]) => Version.meets(version, range))).toEqual([
        true,
        true,
        false,
        true,
        false,
        true,
        false,
        true,
        true,
        true,
        true,
    ]);
});
