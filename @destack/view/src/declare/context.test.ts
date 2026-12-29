import { ANONYMOUS, principal } from "@destack/access";
import { Failure } from "@destack/error";
import { Digest } from "@destack/schema";
import { Scope } from "@destack/sync";
import { expect, test } from "@destack/test";
import { ViewError } from "../error/error.ts";
import { ViewContext } from "./context.ts";
import { ViewState } from "./state.ts";

/** What the host gives Ada's view of her space, without a home. */
const CONTEXT = ViewContext.parse({
    installation: { id: "installation-01a0c80b-614e-739e-a21a-66fd749e17cc", name: "home" },
    space: "space-01a0c80b-614e-739e-a21a-66fd749e17cd",
    account: "account-01996ab0-0000-7000-8000-00000000f006",
    address: "@example",
    view: "tasks",
    build: Digest.parse("a".repeat(64)),
    link: Digest.parse("a".repeat(64)),
    base: "",
    root: "/tasks",
    user: principal.user.reference(Scope.universe.id, "user-01a0c80b-614e-739e-a21a-66fd749e17cb"),
    universe: "https://universe.destack.example",
    pages: "https://destack.example",
    catalogs: [],
    locale: "en",
    timeZone: "UTC",
});

/** Read the reason and the page state of reading a scope, or what it reads. */
function read(context: ViewContext, name: "space" | "home" | "user"): unknown {
    try {
        return ViewContext.scope(context, name);
    } catch (error) {
        return [ViewError.is(error) ? error.reason : error, ViewState.of(Failure.of(error))];
    }
}

test("ask a visitor to sign in for a person's scope", () => {
    // read the space and the home for Ada, then for an anonymous visitor
    const visitor = { ...CONTEXT, user: ANONYMOUS };

    expect([
        read(CONTEXT, "space"),
        read(CONTEXT, "user"),
        read(CONTEXT, "home"),
        read(visitor, "home"),
        read(visitor, "user"),
    ]).toEqual([
        CONTEXT.space,
        CONTEXT.user.id,
        ["SCOPE_BLOCKED", "unavailable"],
        ["SCOPE_UNAUTHENTICATED", "unauthorized"],
        ["SCOPE_UNAUTHENTICATED", "unauthorized"],
    ]);
});
