import { expect, test } from "@destack/test";
import { AccountHandle } from "./handle.ts";

test("derive a handle stem", () => {
    expect([
        AccountHandle.stem("Ada.Lovelace"),
        AccountHandle.stem("--ada--"),
        AccountHandle.stem("ünïcödé"),
        AccountHandle.stem("a-very-long-login-name-that-goes-on"),
    ]).toEqual(["ada-lovelace", "ada", "n-c-d", "a-very-long-login-name-t"]);
});

test("number handle candidates", () => {
    expect([
        AccountHandle.candidates("crowded", 1, 3),
        AccountHandle.candidates("crowded", 99, 3),
        AccountHandle.candidates("a-very-long-login-name-t", 100, 1),
    ]).toEqual([
        ["crowded", "crowded-2", "crowded-3"],
        ["crowded-99", "crowded-100", "crowded-101"],
        ["a-very-long-login-na-100"],
    ]);
});

test("refuse doubled hyphens", () => {
    const handles = ["xn--abc", "a--b", "a-b", "a"];
    expect(handles.map((handle) => AccountHandle.safeParse(handle).success)).toEqual([
        false,
        false,
        true,
        true,
    ]);
});
