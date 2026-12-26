import { expect, test } from "@destack/test";
import { Version } from "./version.ts";

test("order releases", () => {
    const versions = ["2026.10.0", "2026.9.1-dev", "2026.9.1", "2027.1.0", "2026.9.0"];

    expect(versions.toSorted((left, right) => Version.compare(left, right))).toEqual([
        "2026.9.0",
        "2026.9.1-dev",
        "2026.9.1",
        "2026.10.0",
        "2027.1.0",
    ]);
});

test("accept calendar releases", () => {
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

test("read the target release", () => {
    expect([Version.release("2026.9.1"), Version.release("2026.9.2-dev")]).toEqual([
        "2026.9.1",
        "2026.9.2",
    ]);
});

test("narrow a range to a release or later", () => {
    const specs = [
        ">=2026.9.0",
        "*",
        "latest",
        "~2026.12.0",
        "<2027.1.0",
        "2026.11.x || 2026.12.x",
    ];

    expect(specs.map((spec) => Version.narrow(spec, "2026.12.3-dev"))).toEqual([
        ">=2026.12.3",
        ">=2026.12.3",
        ">=2026.12.3",
        ">=2026.12.0 <2026.13.0-0 >=2026.12.3",
        "<2027.1.0 >=2026.12.3",
        ">=2026.11.0 <2026.12.0-0 >=2026.12.3 || >=2026.12.0 <2026.13.0-0 >=2026.12.3",
    ]);
});

test("write a month's release by its number", () => {
    expect(Version.at(Date.UTC(2026, 11, 31, 23, 59), 185)).toBe("2026.12.185");
});

test("write a month's first release", () => {
    expect([
        Version.first(Date.UTC(2026, 10, 17, 3)),
        Version.first(Date.UTC(2026, 11, 31, 23, 59)),
        Version.first(Date.UTC(2027, 0, 1)),
    ]).toEqual(["2026.11.0", "2026.12.0", "2027.1.0"]);
});

test("name the next release", () => {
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

test("read the release after the newest", () => {
    const november = Date.UTC(2026, 10, 20);
    const december = Date.UTC(2026, 11, 9);
    expect([
        Version.after(undefined, december),
        Version.after("2026.11.16", november),
        Version.after("2026.11.16", december),
        Version.after("2026.12.0", december),
    ]).toEqual(["2026.12.0", "2026.11.17", "2026.12.0", "2026.12.1"]);
});

test("write source's version", () => {
    const december = Date.UTC(2026, 11, 9);
    expect([Version.source("2026.11.16", december), Version.source("2026.12.0", december)]).toEqual(
        ["2026.12.0-dev", "2026.12.1-dev"],
    );
});

test("meet a range", () => {
    const cases = [
        ["2026.11.0", ">=2026.11.0"],
        ["2026.12.3", ">=2026.11.0"],
        ["2026.10.0", ">=2026.11.0"],
        ["2026.11.0", "2026.11.0"],
        ["2026.11.1", "2026.11.0"],
        ["2026.11.17-dev", ">=2026.11.0"],
        ["2026.10.1-dev", ">=2026.11.0"],
        ["2026.12.0-dev", ">=2026.12.0"],
        ["1.7.25", "^1.7.0"],
        ["2026.11.0", "*"],
        ["2026.11.17-dev", "*"],
        ["2026.11.17-dev", "latest"],
        ["2026.11.0", "next"],
        ["2026.12.0-dev", "2026.12.0-dev"],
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
        true,
        true,
        true,
    ]);
});
