import { expect, test } from "@destack/test";
import { FileComponent, FileText } from "./file.ts";

test("read a folded calendar file with quoted and escaped values", () => {
    // read an event as calendars write it
    const text = [
        "BEGIN:VCALENDAR",
        "VERSION:2.0",
        "BEGIN:VEVENT",
        'ATTENDEE;CN="Weber, Jonas";ROLE=REQ-PARTICIPANT:mailto:jonas@studio-nord.exam',
        " ple",
        String.raw`DESCRIPTION:Two takes\, then lunch\nBring: posters\; badges`,
        "END:VEVENT",
        "END:VCALENDAR",
        "",
    ].join("\r\n");
    const [calendar] = FileComponent.parse(text);

    expect(calendar).toEqual(
        new FileComponent(
            "VCALENDAR",
            [{ name: "VERSION", parameters: {}, value: "2.0" }],
            [
                new FileComponent("VEVENT", [
                    {
                        name: "ATTENDEE",
                        parameters: { CN: ["Weber, Jonas"], ROLE: ["REQ-PARTICIPANT"] },
                        value: "mailto:jonas@studio-nord.example",
                    },
                    {
                        name: "DESCRIPTION",
                        parameters: {},
                        value: String.raw`Two takes\, then lunch\nBring: posters\; badges`,
                    },
                ]),
            ],
        ),
    );
    expect(calendar?.components[0]?.text("DESCRIPTION")).toBe(
        "Two takes, then lunch\nBring: posters; badges",
    );
});

test("read the groups and bare types of a contact file", () => {
    const [contact] = FileComponent.parse(
        "BEGIN:VCARD\nitem1.EMAIL;type=INTERNET,pref:mira@example.com\nTEL;CELL:+41446681800\nN:Sander;Mira;;;\nEND:VCARD",
    );

    expect(contact?.lines).toEqual([
        {
            group: "item1",
            name: "EMAIL",
            parameters: { TYPE: ["INTERNET", "pref"] },
            value: "mira@example.com",
        },
        { name: "TEL", parameters: { TYPE: ["CELL"] }, value: "+41446681800" },
        { name: "N", parameters: {}, value: "Sander;Mira;;;" },
    ]);
});

test("write what it reads back, folded between characters", () => {
    // write long text of one, two and four bytes a character
    const written = new FileComponent("VEVENT", [
        { name: "SUMMARY", parameters: {}, value: FileText.escape("Grüezi 👋, ".repeat(20)) },
        {
            name: "ATTENDEE",
            parameters: { CN: ['Mira "M" ^ Sander: design'] },
            value: "mailto:m@e.ch",
        },
        { group: "item1", name: "X-NOTE", parameters: {}, value: FileText.escape("a\\b\nc;d") },
    ]);
    const text = String(written);
    const bytes = text.split("\r\n").map((row) => new TextEncoder().encode(row).length);

    expect(FileComponent.parse(text)).toEqual([written]);
    expect(Math.max(...bytes)).toBe(75);
});

test("split a value at its bare separators", () => {
    expect(FileText.split(String.raw`Studio Nord\; Zurich;Brand;a\,b`, ";")).toEqual([
        "Studio Nord; Zurich",
        "Brand",
        "a,b",
    ]);
});

test.for([
    ["hello", "line 'hello' is invalid: it has no name"],
    ["SUMMARY:Lunch", "line 'SUMMARY:Lunch' is invalid: outside a component"],
    ["BEGIN:VEVENT\nSUMMARY;X", "line 'SUMMARY;X' is invalid: it has no value"],
    ["BEGIN:VEVENT\nEND:VCARD", "line 'END:VCARD' is invalid: it ends 'VEVENT'"],
    ["BEGIN:VEVENT", "component 'VEVENT' is invalid: it has no end"],
] as const)("refuse %s", ([text, message]) => {
    expect(() => FileComponent.parse(text)).toThrow(new TypeError(message));
});

test("read a quoted-printable value over several lines", () => {
    const text = [
        "BEGIN:VCARD",
        "FN;CHARSET=UTF-8;ENCODING=QUOTED-PRINTABLE:J=C3=B6rg =",
        "M=C3=BCller",
        "NOTE;QUOTED-PRINTABLE:Call first=0D=0AThen write",
        "END:VCARD",
    ].join("\r\n");
    const [card] = FileComponent.parse(text);

    expect([card?.text("FN"), card?.text("NOTE")]).toEqual([
        "Jörg Müller",
        "Call first\nThen write",
    ]);
});

/** Read a name written in a character set. */
function nameIn(charset: string, value: string): string | undefined {
    const line = `FN;CHARSET=${charset};ENCODING=QUOTED-PRINTABLE:${value}`;

    return FileComponent.parse(`BEGIN:VCARD\r\n${line}\r\nEND:VCARD`)[0]?.text("FN");
}

test("read a value in its character set, and refuse an unknown one", () => {
    expect(nameIn("ISO-8859-1", "J=F6rg")).toBe("Jörg");
    expect(nameIn("Shift_JIS", "=93=8C=8B=9E")).toBe("東京");
    expect(() => nameIn("KLINGON", "J=F6rg")).toThrow(
        new TypeError("character set 'KLINGON' is unknown"),
    );
});
