import { ConnectionError } from "@destack/connection";
import { loan } from "@destack/connection/object";
import { InstallationError } from "@destack/installation/error";
import { expect, refusal, test } from "@destack/test";
import { SourceAccount } from "./account.ts";

/** The loan of an account. */
const LOAN = loan.reference(
    "space-01996ab0-0000-7000-8000-000000000440",
    "loan-01996ab0-0000-7000-8000-000000000441",
);

/** The address of a mail API. */
const MAIL = "https://mail.example.org/v1/me";

/** Open an account that is lent for one API. */
function open(resource: string): SourceAccount {
    return new SourceAccount("loan", {
        protocol: { kind: "key", header: "authorization" },
        credential: { material: { kind: "key", key: "key-of-ada" } },
        resource,
    });
}

/** Read the problem of a failed lease. */
async function lease(error: Error): Promise<string | undefined> {
    const [, , message] = await refusal(SourceAccount.lease(LOAN, () => Promise.reject(error)));

    return message;
}

test("allow changes at the paths of a collection only", () => {
    // change labels at a mail API, whose permission also covers sending
    const account = open(MAIL);
    const covers = (method: "GET" | "POST" | "DELETE", url: string, headers = {}) =>
        account.covers({ url, method, headers }, ["/threads/*/modify"]);

    expect({
        read: covers("GET", `${MAIL}/messages?maxResults=500`),
        modify: covers("POST", `${MAIL}/threads/a1/modify`),
        send: covers("POST", `${MAIL}/messages/send`),
        trash: covers("POST", `${MAIL}/threads/a1/trash`),
        delete: covers("DELETE", `${MAIL}/threads/a1`),
        above: covers("POST", `${MAIL}/threads/../messages/send`),
        dots: covers("POST", `${MAIL}/threads/%2e%2e/messages/send`),
        encoded: covers("POST", `${MAIL}/threads/..%2Fmessages%2Fsend/modify`),
        empty: covers("POST", `${MAIL}/threads//modify`),
        replaced: covers("GET", `${MAIL}/messages/send`, { "X-HTTP-Method-Override": "POST" }),
        elsewhere: covers("GET", "https://mail.example.com/v1/messages"),
    }).toEqual({
        read: true,
        modify: true,
        send: false,
        trash: false,
        delete: false,
        above: false,
        dots: false,
        encoded: false,
        empty: false,
        replaced: false,
        elsewhere: false,
    });
});

test("allow files at one path of the API", () => {
    // send files to the upload path of a mail API
    const account = open(MAIL);
    const path = "/upload/v1/drafts";
    const upload = `https://mail.example.org${path}`;
    const takes = (method: "PUT" | "POST", url: string, headers = {}) =>
        account.takes({ url, method, headers }, path);

    expect({
        upload: takes("POST", `${upload}?uploadType=multipart`),
        replace: takes("PUT", upload),
        below: takes("POST", `${upload}/d1`),
        above: takes("POST", `${upload}/../messages`),
        replaced: takes("POST", upload, { "X-HTTP-Method-Override": "DELETE" }),
        elsewhere: takes("POST", `https://mail.example.com${path}`),
    }).toEqual({
        upload: true,
        replace: false,
        below: false,
        above: false,
        replaced: false,
        elsewhere: false,
    });
});

test("refuse each API but the one of the loan", () => {
    // lend one account for its mail and for its calendars
    const calendar = "https://mail.example.org/calendar/v3";
    const reads = (resource: string) =>
        [`${MAIL}/messages`, `${calendar}/events`].map((url) => open(resource).covers({ url }, []));

    expect({ mail: reads(MAIL), calendar: reads(calendar) }).toEqual({
        mail: [true, false],
        calendar: [false, true],
    });
});

test("separate an ended account from a missing permission", async () => {
    const missing = InstallationError.of("INSTALLATION_NOT_FOUND", "installation not found");
    const blocked = ConnectionError.of(
        "CONNECTION_BLOCKED",
        "cannot use connection 'connection-1': disconnected",
    );
    const denied = ConnectionError.of(
        "LOAN_DENIED",
        "loan 'loan-1' is forbidden: its person cannot lend",
    );
    expect([await lease(missing), await lease(blocked), await lease(denied)]).toEqual([
        "source is unavailable: 'Unauthorized'",
        "source is unavailable: 'Unauthorized'",
        "source is unavailable: 'Forbidden'",
    ]);
});
