import { Contact } from "@destack/access";
import { expect, test } from "@destack/test";
import { EmailRecord } from "./email.ts";

/** Ada, by the email address. */
const ADA = Contact.subject(Contact.email("ada@example.org"));

/** A received email without files. */
const EMAIL = {
    messageId: "",
    from: { subject: ADA, name: "" },
    to: [{ subject: ADA, name: "Ada" }],
    cc: [{ subject: ADA, name: "" }],
    bcc: [],
    subject: "",
    preview: "",
    state: "received" as const,
    at: 0,
    isRead: false,
};

test("name people by address", () => {
    const { values } = EmailRecord.record("a", EMAIL);

    expect(values).toEqual({
        ...EMAIL,
        from: { subject: ADA, name: "ada@example.org" },
        cc: [{ subject: ADA, name: "ada@example.org" }],
        hasFiles: false,
    });
});

test("remove fillers from a preview", () => {
    // keep the joiners of a family and of a Persian word
    const previews = [
        "Ropes\u00A0and\n knots \u034F \u200C\u00A0\u200B\u2007\u00AD \uFEFF\u200C\u200C ",
        "\u{1F469}\u200D\u{1F467} \u0645\u06CC\u200C\u062E\u0648\u0627\u0647\u0645",
        "\u200C \uFEFF",
    ];
    const read = previews.map(
        (preview) => EmailRecord.record("a", { ...EMAIL, preview }).values["preview"],
    );

    expect(read).toEqual(["Ropes and knots", previews[1], ""]);
});
