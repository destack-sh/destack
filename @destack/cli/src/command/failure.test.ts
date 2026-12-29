import { DatabaseError } from "@destack/db/error";
import { AccountError } from "@destack/account/error";
import { t } from "@destack/locale";
import { ObjectError } from "@destack/object/error";
import { PackageName } from "@destack/package";
import { schema } from "@destack/schema";
import { SyncError } from "@destack/sync/error";
import { expect, test } from "@destack/test";
import { TerminalSize } from "@destack/environment";
import { TestCli } from "../test/cli.ts";
import { CommandFailure, SentenceError } from "./failure.ts";

/** Draw a failure for a person without colors. */
function drawn(error: unknown): string[] {
    return new CommandFailure(error).draw(TestCli.terminal(TerminalSize.VT100));
}

test("tell a person what stops a command", () => {
    // refuse a connection inside another failure, and pass a deadline
    const refused = Object.assign(new TypeError("nothing listens at 'universe.test:443'"), {
        code: "ConnectionRefused",
    });
    const wrapped = new Error("the store did not connect", { cause: refused });
    const late = new DOMException("The operation timed out.", "TimeoutError");

    const closed = SyncError.of(
        "CONNECTION_UNAVAILABLE",
        "connection is unavailable: closed as '1006'",
    );

    // tell each without the address that failed
    const offline = ["  ✕  Cannot reach Destack", "     Check your internet connection."];
    expect([wrapped, late, closed].map((error) => drawn(error))).toEqual([
        offline,
        offline,
        offline,
    ]);
    expect(drawn(new SentenceError(t`Could not sign in`, "destack login", refused))).toEqual([
        "  ✕  Could not sign in",
        "     Cannot reach Destack. Check your internet connection.",
    ]);

    // tell a person whose sign-in ended how to sign in again
    const ended = AccountError.of(
        "SESSION_UNAUTHENTICATED",
        "authentication required: the login ended",
        { cause: new Error("refresh token is invalid: was used before") },
    );
    expect(drawn(ended)).toEqual(["  ✕  You are signed out", "  →  destack login"]);

    // tell a person with an older Destack to update it
    const outdated = [
        ObjectError.of("STORE_FORMAT_UNSUPPORTED", "format 'store.26' is not supported"),
        DatabaseError.of("DATABASE_FORMAT_UNSUPPORTED", "database is not supported"),
    ];
    for (const error of outdated) {
        expect(drawn(error)).toEqual([
            "  ✕  This computer needs the latest version of Destack",
            "  →  destack self update",
        ]);
    }
});

test("write what a value breaks in words", () => {
    const parsed = schema.string().min(3, "must have three letters").safeParse("ab");
    expect(new CommandFailure(parsed.error).message).toBe("must have three letters");
    expect(PackageName.safeParse("My Notes").success).toBe(false);
});
