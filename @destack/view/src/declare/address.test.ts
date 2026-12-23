import { expect, test } from "@destack/test";
import { Address } from "@destack/object";
import { ObjectReference } from "@destack/sync";
import { ObjectPath, ViewAddress } from "./address.ts";

test("roundtrip a page", () => {
    const page = { space: "@ada/team", installation: "tasks", path: "/board/task/42?tab=comments" };
    const address = ViewAddress.of(page);

    expect({ address, page: ViewAddress.from(address) }).toEqual({
        address: "@ada/team/tasks/board/task/42?tab=comments",
        page,
    });
});

test("address the start of a home installation", () => {
    const address = ViewAddress.of({ space: "@ada", installation: "tasks", path: "/" });

    expect({ address, page: ViewAddress.from(address) }).toEqual({
        address: "@ada/home/tasks",
        page: { space: "@ada", installation: "tasks", path: "/" },
    });
});

test("address the start of an installation with a query", () => {
    const address = ViewAddress.of({ space: "@ada/team", installation: "tasks", path: "/?q=ship" });

    expect({ address, page: ViewAddress.from(address) }).toEqual({
        address: "@ada/team/tasks?q=ship",
        page: { space: "@ada/team", installation: "tasks", path: "/?q=ship" },
    });
});

test("read no page from other addresses", () => {
    const addresses = ["@ada", "@ada/team", "TRK-214", "@ada/team/TRK-214"].map((each) =>
        ViewAddress.from(Address.parse(each)),
    );

    expect(addresses).toEqual([undefined, undefined, undefined, undefined]);
});

test("write a page at its space's origin", () => {
    expect([
        ViewAddress.path({ installation: "tasks", path: "/board/task/42" }),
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

test("read the object a path shows, and none from other paths", () => {
    const task = ObjectReference.parse({
        packageId: "package-01996ab0-0000-7000-8000-000000000009",
        type: "task",
        scope: "space-01996ab0-0000-7000-8000-000000000001",
        id: "task-01996ab0-0000-7000-8000-000000000002",
    });
    const path = ObjectPath.of(task);

    // read it back, with a query and from an address, and refuse any other path and text
    expect({
        path: ObjectPath.from(path),
        query: ObjectPath.from(`${path}?tab=activity`),
        longer: ObjectPath.from(`${path}/more`),
        address: ObjectPath.from(`https://ada.space.test${path}`),
        text: ObjectPath.from("http://["),
        shorter: ObjectPath.from(path.slice(0, path.lastIndexOf("/"))),
        app: ObjectPath.from(path.replace("/home/", "/tasks/")),
    }).toEqual({
        path: task,
        query: task,
        longer: undefined,
        address: task,
        text: undefined,
        shorter: undefined,
        app: undefined,
    });
});
