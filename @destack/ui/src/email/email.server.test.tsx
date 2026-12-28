import { Letterhead } from "@destack/email/letterhead";
import { Localization } from "@destack/locale";
import { expect, test } from "@destack/test";
import { EXAMPLE_SPACE, Greeting } from "./email.example.tsx";
import { Email, EmailTitle } from "./email.tsx";

/** The language of the person who reads the emails. */
const LOCALIZATION = Localization.of("en", [], { timeZone: "UTC", bidiIsolation: "none" });

test("write what an email says with every text escaped", () => {
    const written = Email.write(() => <Greeting name={'<img src="x"> & Bo'} />, LOCALIZATION);

    expect(written).toEqual({
        subject: 'Hello <img src="x"> & Bo',
        preview: "Your code is here.",
        html: `<tr><td class="row" style="padding:32px 44px 10px"><h1 class="text title" style="margin:0;font:500 34px/1.12 Fraunces,Georgia,'Times New Roman',serif;color:#262321">&lt;img src="x"> &amp; Bo</h1></td></tr><tr><td class="row" style="padding:0px 44px 12px"><p class="text" style="margin:0;font:400 16px/1.5 'IBM Plex Sans',-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,Helvetica,Arial,sans-serif;color:#262321">Enter this code.</p></td></tr><tr><td class="row" style="padding:18px 44px 22px"><p class="text code" style="margin:0;font:600 52px/1 'IBM Plex Mono',ui-monospace,Menlo,Consolas,monospace;color:#262321;letter-spacing:.06em">482915</p></td></tr><tr><td class="row" style="padding:0px 44px 12px"><p class="muted" style="margin:0;font:400 15px/1.5 'IBM Plex Sans',-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,Helvetica,Arial,sans-serif;color:#67635e"><a href="https://example.test/?a=1&amp;b=2" style="color:inherit;text-decoration:underline">Continue on this device</a></p></td></tr>`,
        text: `<img src="x"> & Bo

Enter this code.

482915

Continue on this device (https://example.test/?a=1&b=2)`,
        locale: "en",
    });
});

test("put the parts on the letterhead of their sender", () => {
    // take every row the parts write
    const written = Email.write(() => <Greeting name={'<b style="x">'} />, LOCALIZATION);

    expect(() => new Letterhead(EXAMPLE_SPACE).wrap(written)).not.toThrow();
});

test("leave out a part whose condition is not met", () => {
    // write a title above a part with nothing to show
    const written = Email.write(
        () => (
            <Email subject="Hello">
                <EmailTitle>Hello</EmailTitle>
                {undefined}
            </Email>
        ),
        LOCALIZATION,
    );

    expect(written.text).toBe("Hello");
});

test("refuse a component with no email or two", () => {
    expect(() => Email.write(() => "Hello", LOCALIZATION)).toThrow(
        "the component renders no Email",
    );
    expect(() =>
        Email.write(
            () => (
                <>
                    <Greeting name="Ada" />
                    <Greeting name="Bo" />
                </>
            ),
            LOCALIZATION,
        ),
    ).toThrow("the component renders more than one Email");
});
