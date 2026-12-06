import { ANONYMOUS, principal } from "@destack/access";
import { Failure } from "@destack/error";
import { Digest } from "@destack/schema";
import { Scope } from "@destack/sync";
import { expect, test } from "@destack/test";
import { ViewError } from "../error/error.ts";
import { ViewContext } from "./context.ts";
import { ViewState } from "./state.ts";

/** What the host gives Ada's view of her space, which opens no home for it. */
const CONTEXT: ViewContext = {
    installation: "installation-01a0c80b-614e-739e-a21a-66fd749e17cc",
    space: "space-01a0c80b-614e-739e-a21a-66fd749e17cd",
    account: "account-ada",
    address: "@example",
    view: "tasks",
    objects: {},
    build: Digest.parse("a".repeat(64)),
    base: "",
    user: principal.user.reference(Scope.universe.id, "user-01a0c80b-614e-739e-a21a-66fd749e17cb"),
    universe: "https://destack.example",
    catalogs: [],
};

/** Read the reason and the page state of reading a scope, or the scope itself. */
function read(context: ViewContext, name: "space" | "home"): unknown {
    try {
        return ViewContext.scope(context, name);
    } catch (error) {
        return [ViewError.is(error) ? error.reason : error, ViewState.of(Failure.of(error))];
    }
}

test("ask a visitor to sign in for a person's scope", () => {
    // read the space and the home for Ada, then for an anonymous visitor
    const visitor = { ...CONTEXT, user: ANONYMOUS };

    expect([read(CONTEXT, "space"), read(CONTEXT, "home"), read(visitor, "home")]).toEqual([
        CONTEXT.space,
        ["SCOPE_BLOCKED", "failed"],
        ["SCOPE_UNAUTHENTICATED", "unauthorized"],
    ]);
});
