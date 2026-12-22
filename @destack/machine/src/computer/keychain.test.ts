import { expect, test } from "@destack/test";
import { testSimulation } from "@destack/test/world";
import { Computer } from "./computer.ts";

test("store the keys of a universe on this computer in files", () => {
    // choose the store for a local universe, then for one online
    const { host, process } = testSimulation().environment("computer");
    const environment = { host: { ...host, os: "darwin" as const }, process };
    const store = (universe: string) => Computer.keychainStore("/home", universe, environment);
    const [local, online] = [store("http://destack.localhost:4100"), store("https://destack.app")];
    expect([local.kind, online.kind]).toEqual(["file", "system"]);
});
