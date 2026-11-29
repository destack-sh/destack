import { expect, test } from "@destack/test";
import { OpenRequest, ViewAddress } from "./address.ts";

test("write a location in an installation's view as an open path and read it back", () => {
    const address = ViewAddress.parse({
        space: "@ada/team",
        installation: "tasks",
        view: "board",
        path: "/task/42?tab=comments",
    });

    const path = OpenRequest.path({ kind: "view", address });
    const read = OpenRequest.read(new URL(path, "https://home.example"));

    expect({ path, read }).toEqual({
        path: "/.destack/open?space=%40ada%2Fteam&installation=tasks&view=board&path=%2Ftask%2F42%3Ftab%3Dcomments",
        read: { kind: "view", address },
    });
});

test("write a space's front as an open path naming the space alone, and read it back", () => {
    const path = OpenRequest.path({ kind: "space", space: "@ada/team" });
    const read = OpenRequest.read(new URL(path, "https://home.example"));

    expect({ path, read }).toEqual({
        path: "/.destack/open?space=%40ada%2Fteam",
        read: { kind: "space", space: "@ada/team" },
    });
});

test("read no request from an open path naming an installation without its view", () => {
    const url = new URL("https://home.example/.destack/open?space=%40ada&installation=tasks");

    expect(OpenRequest.read(url)).toBeUndefined();
});
