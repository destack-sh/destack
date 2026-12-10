import { principal } from "@destack/access";
import { Digest } from "@destack/schema";
import { Scope } from "@destack/sync";
import { ViewMount } from "../page/context.ts";
import { MountRoot } from "../page/mount.ts";
import { useHost } from "./shell.tsx";

/** Refuse what the fixture's mount does not reach. */
function unreached(): never {
    throw new TypeError("the fixture's mount reaches nothing");
}

/** Take the mount of a page a shell at Home opens in a category. */
export function framedMount(category: "navigation" | "main"): ViewMount {
    return {
        describe: ViewMount.refuse,
        lifts: ViewMount.unlifted,
        context: {
            installation: "installation-tasks",
            space: "space-personal",
            account: "account-example",
            address: "@example",
            view: "main",
            objects: {},
            build: Digest.parse("e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855"),
            base: "",
            universe: "https://destack.app",
            catalogs: [],
            user: principal.user.reference(
                Scope.universe.id,
                "user-01996ab0-0000-7000-8000-000000000001",
            ),
        },
        signal: new AbortController().signal,
        clients: () => new Map(),
        packages: new Map(),
        open: unreached,
        origin: unreached,
        connect: unreached,
        host: { kind: "frame", origin: "https://home.example.test", category },
        attach: null,
    };
}

/** Show the category a shell opens the page in, as a framed page's server and browser read it. */
export function Hosted() {
    return (
        <MountRoot mount={framedMount("navigation")}>
            <HostCategory />
        </MountRoot>
    );
}

/** Show the host's category. */
function HostCategory() {
    return <p>opened as {useHost()?.category ?? "whole"}</p>;
}
