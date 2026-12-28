import { Localization } from "@destack/locale";
import { expect, test } from "@destack/test";
import { EXAMPLE_SENDER, Greeting } from "./email.example.tsx";
import { Email } from "./email.tsx";

/** What an email in a language is rendered for. */
function options(tag: "en" | "ar") {
    const localization = Localization.of(tag, [], { timeZone: "UTC", bidiIsolation: "none" });

    return { sender: EXAMPLE_SENDER, localization };
}

test("write the subject and the text of an email", () => {
    const { subject, text } = Email.render(() => <Greeting name="Ada & Bo" />, options("en"));

    expect({ subject, text }).toEqual({
        subject: "Hello Ada & Bo",
        text: `Example

Ada & Bo

Enter this code.

482915

Continue on this device (https://example.test/?a=1&b=2)

--
https://example.test/`,
    });
});

test("write the HTML of an email with every text escaped", () => {
    const { html } = Email.render(() => <Greeting name={'<img src="x">'} />, options("en"));

    expect(html).toBe(
        `<!doctype html><html lang="en" dir="ltr"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width"><meta name="color-scheme" content="light dark"><meta name="supported-color-schemes" content="light dark"><style>@media (max-width:480px){.frame{padding:20px 12px 36px!important}.row{padding-left:22px!important;padding-right:22px!important}.title{font-size:29px!important}.code{font-size:44px!important}}@media (prefers-color-scheme:dark){.ground{background-color:#22405c!important}.sky{background-color:#0d1f30!important;background-image:linear-gradient(180deg,#18172b 0%,#0d1f30 55%,#16304a 84%,#22405c 100%)!important}.card{background:#181716!important;border-color:#383734!important}.text{color:#f2ece1!important}.muted{color:#bfbbb6!important}.line{border-color:#383734!important}}</style></head><body class="ground" style="margin:0;padding:0;background-color:#f4e7c9"><div style="display:none;max-height:0;overflow:hidden">Your code is here.</div><table role="presentation" cellpadding="0" cellspacing="0" width="100%" class="sky" style="background-color:#8db7dd;background-image:linear-gradient(180deg,#5b8fc6 0%,#8db7dd 55%,#d3e3e8 84%,#f4e7c9 100%)"><tbody><tr><td align="center" class="frame" style="padding:48px 20px 72px"><table role="presentation" cellpadding="0" cellspacing="0" width="580" class="card" style="background-color:#fcfaf8;width:100%;max-width:580px;text-align:start;border:1px solid #e6e4e2;border-radius:10px;border-collapse:separate"><tbody><tr><td class="row" style="padding:36px 44px 0px"><table role="presentation" cellpadding="0" cellspacing="0" style=""><tbody><tr><td style="padding:0 10px 0 0"><img src="data:image/gif;base64,R0lGODlhAQABAIAAAMhlOwAAACwAAAAAAQABAAACAkQBADs=" width="28" height="28" alt style="display:block;border:0"></td><td class="text" style="margin:0;font:600 15px/20px 'IBM Plex Sans',-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,Helvetica,Arial,sans-serif;color:#262321">Example</td></tr></tbody></table></td></tr><tr><td class="row" style="padding:32px 44px 10px"><h1 class="text title" style="margin:0;font:500 34px/1.12 Fraunces,Georgia,'Times New Roman',serif;color:#262321">&lt;img src="x"></h1></td></tr><tr><td class="row" style="padding:0px 44px 12px"><p class="text" style="margin:0;font:400 16px/1.5 'IBM Plex Sans',-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,Helvetica,Arial,sans-serif;color:#262321">Enter this code.</p></td></tr><tr><td class="row" style="padding:18px 44px 22px"><p class="text code" style="margin:0;font:600 52px/1 'IBM Plex Mono',ui-monospace,Menlo,Consolas,monospace;color:#262321;letter-spacing:.06em">482915</p></td></tr><tr><td class="row" style="padding:0px 44px 12px"><p class="muted" style="margin:0;font:400 15px/1.5 'IBM Plex Sans',-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,Helvetica,Arial,sans-serif;color:#67635e"><a href="https://example.test/?a=1&amp;b=2" style="color:inherit;text-decoration:underline">Continue on this device</a></p></td></tr><tr><td class="row" style="padding:24px 44px 28px"><table role="presentation" cellpadding="0" cellspacing="0" width="100%" style=""><tbody><tr><td class="line muted" style="border-top:1px solid #e6e4e2;margin:0;font:400 13px/20px 'IBM Plex Sans',-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,Helvetica,Arial,sans-serif;color:#67635e;padding:18px 0 0"><a href="https://example.test/" style="color:inherit;text-decoration:underline">example.test</a></td></tr></tbody></table></td></tr></tbody></table></td></tr></tbody></table></body></html>`,
    );
});

test("write the language and the direction of the reader", () => {
    const { html } = Email.render(() => <Greeting name="Ada" />, options("ar"));

    expect(html.slice(0, 41)).toBe('<!doctype html><html lang="ar" dir="rtl">');
});

test("refuse a component with no email or two", () => {
    expect(() => Email.render(() => "Hello", options("en"))).toThrow(
        "the component renders no Email",
    );
    expect(() =>
        Email.render(
            () => (
                <>
                    <Greeting name="Ada" />
                    <Greeting name="Bo" />
                </>
            ),
            options("en"),
        ),
    ).toThrow("the component renders more than one Email");
});
