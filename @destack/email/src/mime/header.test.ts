import { expect, test } from "@destack/test";
import { Header } from "./index.ts";

test("decode the words of a stranger's header", () => {
    // read words in two encodings, a broken word, a character cut in two, and the Q encoding
    const values = [
        "=?utf-8?Q?Caf=C3=A9?= =?utf-8?B?IPCfjbA=?= tomorrow",
        "=?utf-8?B?%%%?= stays",
        "=?iso-2022-jp?B?GyRCRnxLXBsoQg==?=",
        "=?utf-8?Q?Caf=C3?= =?utf-8?Q?=A9?=",
        "=?iso-8859-1?Q?J=FCrg_M=2E?=",
        Header.encodeWords("Grüezi mitenand, liebe Teilnehmerinnen und Teilnehmer 🍰").join(" "),
    ].map((value) => Header.decodeWords(value));

    expect(values).toEqual([
        "Café 🍰 tomorrow",
        "=?utf-8?B?%%%?= stays",
        "日本",
        "Café",
        "Jürg M.",
        "Grüezi mitenand, liebe Teilnehmerinnen und Teilnehmer 🍰",
    ]);
});
