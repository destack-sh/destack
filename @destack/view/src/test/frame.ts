import { principal } from "@destack/access";
import { Digest } from "@destack/schema";
import { Scope } from "@destack/sync";
import { ViewMount } from "../page/context.ts";

/** Refuse what the test mount does not reach. */
function unreached(): never {
    throw new TypeError("the test mount reaches nothing");
}

/** Take the mount of a page a shell at Home opens, on one of its panels or on its screens. */
export function framedMount(panel: string | null): ViewMount {
    return ViewMount.detached({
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
        clients: () => new Map(),
        signal: new AbortController().signal,
        open: unreached,
        host: { kind: "frame", origin: "https://home.example.test", category: "main", panel },
    });
}
