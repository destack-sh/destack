import { expect, test } from "@destack/test";
import { Address } from "@destack/object";
import { ObjectReference } from "@destack/sync";
import { ObjectPath, OpenPath, ViewAddress } from "./address.ts";

test("roundtrip a view location", () => {
    const parts = {
        space: "@ada/team",
        installation: "tasks",
        view: "board",
        path: "/task/42?tab=comments",
    };
    const address = ViewAddress.of(parts);
    const path = OpenPath.of(address);
    const read = OpenPath.read(new URL(path, "https://home.example"));

    expect({ address, path, read, parts: ViewAddress.parts(address) }).toEqual({
        address: "@ada/team/tasks/board/task/42?tab=comments",
        path: "/.destack/open?address=%40ada%2Fteam%2Ftasks%2Fboard%2Ftask%2F42%3Ftab%3Dcomments",
        read: address,
        parts,
    });
});

test("address the main view of a home installation", () => {
    const address = ViewAddress.of({ space: "@ada", installation: "tasks", path: "/" });

    expect({ address, parts: ViewAddress.parts(address) }).toEqual({
        address: "@ada/home/tasks",
        parts: { space: "@ada", installation: "tasks", path: "/" },
    });
});

test("address the main view of an installation with a query", () => {
    const address = ViewAddress.of({ space: "@ada/team", installation: "tasks", path: "/?q=ship" });

    expect({ address, parts: ViewAddress.parts(address) }).toEqual({
        address: "@ada/team/tasks?q=ship",
        parts: { space: "@ada/team", installation: "tasks", path: "/?q=ship" },
    });
});

test("read no view from other addresses", () => {
    const addresses = ["@ada", "@ada/team", "TRK-214", "@ada/team/TRK-214"].map((each) =>
        ViewAddress.parts(Address.parse(each)),
    );

    expect(addresses).toEqual([undefined, undefined, undefined, undefined]);
});

test("write a view's page at its origin", () => {
    const origin = "https://tasks--team--ada.example";

    expect([
        ViewAddress.url({ view: "board", path: "/task/42" }, origin),
        ViewAddress.url({ path: "/" }, origin),
    ]).toEqual([`${origin}/board/task/42`, `${origin}/`]);
});

test("write a view's page at its space's origin", () => {
    expect([
        ViewAddress.path({ installation: "tasks", view: "board", path: "/task/42" }),
        ViewAddress.path({ installation: "tasks", path: "/" }),
    ]).toEqual(["/tasks/board/task/42", "/tasks"]);
});

test("write the path showing an object at Home's origin", () => {
    const task = ObjectReference.parse({
        packageId: "package-01996ab0-0000-7000-8000-000000000009",
        type: "task",
        scope: "space-01996ab0-0000-7000-8000-000000000001",
        id: "task-01996ab0-0000-7000-8000-000000000002",
    });

    expect(ObjectPath.of(task)).toBe(
        `/home/object/${task.packageId}/task/${task.scope}/${task.id}`,
    );
});
