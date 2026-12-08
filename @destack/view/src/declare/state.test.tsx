import { CALL_ERROR_STATUSES, type CallErrorCode } from "@destack/error";
import { expect, test } from "@destack/test";
import { ViewState } from "./state.ts";

/** Answer a refusal as the machine does: its failure as JSON, with its headers. */
function refused(code: CallErrorCode, reason: string, message: string, headers: HeadersInit = {}) {
    const status = CALL_ERROR_STATUSES[code];
    const failure = {
        defined: true,
        code,
        status,
        message,
        reason,
        domain: "@destack/installation",
    };

    return Response.json(failure, { status, headers });
}

/** Request a page as a browser marks it, by its fetch mode and destination. */
function requested(mode: string, destination: string): Request {
    return new Request("http://notes--home--ada.localhost/", {
        headers: { "sec-fetch-mode": mode, "sec-fetch-dest": destination },
    });
}

/** Read a page's status, the headers it keeps and its whole document. */
async function read(response: Response) {
    return {
        status: response.status,
        headers: Object.fromEntries(response.headers),
        body: await response.text(),
    };
}

test("answer refused loads with a page", async () => {
    // refuse a page load while the app starts, and for a missing view
    const starting = await ViewState.document(
        refused(
            "SERVICE_UNAVAILABLE",
            "INSTALLATION_UNAVAILABLE",
            "installation 'home' is unavailable: this space does not serve it yet",
            {
                "retry-after": "1",
            },
        ),
        requested("navigate", "document"),
    );
    const missing = await ViewState.document(
        refused("NOT_FOUND", "VIEW_NOT_FOUND", "home mounts no view x"),
        requested("navigate", "document"),
    );

    expect({
        starting: await read(starting),
        missing: await read(missing),
    }).toMatchInlineSnapshot(`
      {
        "missing": {
          "body": "<!doctype html>
      <html>
      <head>
      <meta charset="utf-8">
      <meta name="viewport" content="width=device-width, initial-scale=1">
      <meta name="color-scheme" content="light dark">
      <title>Nothing here</title>
      <style>
      body { margin: 0; min-height: 100vh; display: grid; place-items: center; font: 15px/1.5 system-ui, sans-serif; background: Canvas; color: CanvasText; }
      main { max-width: 32rem; padding: 2rem; text-align: center; }
      h1 { margin: 0 0 0.5rem; font-size: 1.25rem; font-weight: 600; }
      p { margin: 0; opacity: 0.7; }
      a { display: inline-block; margin-top: 1rem; color: inherit; }
      code { display: block; margin-top: 1rem; font-size: 0.75rem; opacity: 0.5; }
      </style>
      </head>
      <body>
      <main data-state="not-found">
      <h1>Nothing here</h1>
      <p>There is no page at this address, or it moved.</p>
      <code>VIEW_NOT_FOUND</code>
      </main>
      </body>
      </html>
      ",
          "headers": {
            "content-type": "text/html; charset=utf-8",
          },
          "status": 404,
        },
        "starting": {
          "body": "<!doctype html>
      <html>
      <head>
      <meta charset="utf-8">
      <meta name="viewport" content="width=device-width, initial-scale=1">
      <meta name="color-scheme" content="light dark">
      <meta http-equiv="refresh" content="1">
      <title>Not available right now</title>
      <style>
      body { margin: 0; min-height: 100vh; display: grid; place-items: center; font: 15px/1.5 system-ui, sans-serif; background: Canvas; color: CanvasText; }
      main { max-width: 32rem; padding: 2rem; text-align: center; }
      h1 { margin: 0 0 0.5rem; font-size: 1.25rem; font-weight: 600; }
      p { margin: 0; opacity: 0.7; }
      a { display: inline-block; margin-top: 1rem; color: inherit; }
      code { display: block; margin-top: 1rem; font-size: 0.75rem; opacity: 0.5; }
      </style>
      </head>
      <body>
      <main data-state="unavailable">
      <h1>Not available right now</h1>
      <p>It should be back in a moment.</p>
      <code>INSTALLATION_UNAVAILABLE</code>
      </main>
      </body>
      </html>
      ",
          "headers": {
            "content-type": "text/html; charset=utf-8",
            "retry-after": "1",
          },
          "status": 503,
        },
      }
    `);
});

test("offer a signed-out frame its sign-in in a window", async () => {
    // refuse a framed page load without a session
    const framed = await ViewState.document(
        refused("UNAUTHORIZED", "FRAME_UNAUTHENTICATED", "authentication required"),
        requested("navigate", "iframe"),
    );
    const [, main] = (await framed.text()).split(/<main[^>]*>\n|<\/main>/u);

    // link the page itself into the authorization window, and load it again on the answer
    expect(main).toBe(`<h1>Sign in to continue</h1>
<p>Your session ended, so sign in again.</p>
<a href="http://notes--home--ada.localhost/" target="destack-authorize">Continue</a>
<script>addEventListener("message", (event) => { if (event.data?.destack === "destack-authorize") { event.source.close(); location.reload(); } });</script>
<code>FRAME_UNAUTHENTICATED</code>
`);
});

test("read navigations in tabs and frames", () => {
    // load a page, fetch from one, and load a frame
    expect([
        ViewState.navigation(requested("navigate", "document")),
        ViewState.navigation(requested("cors", "empty")),
        ViewState.navigation(requested("navigate", "iframe")),
    ]).toEqual(["document", undefined, "frame"]);
});
