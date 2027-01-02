import { t } from "@destack/locale";
import { ObjectReference } from "@destack/sync";
import { expect, test } from "@destack/test";
import { describeAccept } from "../inspect/index.ts";
import { defineAction } from "./action.ts";
import { ActionInput } from "./input.ts";
import { ObjectPermalink } from "../address/address.ts";
import { accept, Transfer } from "./transfer.ts";

/** The origin the links open at. */
const ORIGIN = "https://ada.space.test";

/** A task with a title that HTML escapes. */
const VENUE = { object: task("task-1"), title: "Book <the> venue & hall" };

/** Another task. */
const POSTERS = { object: task("task-2"), title: "Print posters" };

/** Refer to a task. */
function task(id: string): ObjectReference {
    return ObjectReference.parse({
        packageId: "package-01996ab0-0000-7000-8000-000000000009",
        type: "task",
        scope: "space-01996ab0-0000-7000-8000-000000000001",
        id,
    });
}

/** Write the address of a task. */
function addressOf({ id }: ObjectReference): string {
    return `${ORIGIN}/${id}`;
}

/** Read a clipboard with some formats. */
function read(formats: Readonly<Record<string, string>>) {
    return Transfer.read({ getData: (type) => formats[type] ?? "" }, (address) =>
        [VENUE, POSTERS].map(({ object }) => object).find((each) => addressOf(each) === address),
    ).objects;
}

/** Write objects to a clipboard. */
function write(...objects: readonly { object: ObjectReference; title: string }[]) {
    const formats: Record<string, string> = {};
    const to = { setData: (type: string, text: string) => void (formats[type] = text) };
    Transfer.write({ objects: [...objects], content: {}, name: null }, to, addressOf);

    return formats;
}

test("write objects as titled links", () => {
    // link one object alone, and several in a list
    const venue = addressOf(VENUE.object);
    const posters = addressOf(POSTERS.object);
    const link = `<a href="${venue}" data-object="${ObjectPermalink.of(VENUE.object)}">Book &lt;the&gt; venue &amp; hall</a>`;
    const other = `<a href="${posters}" data-object="${ObjectPermalink.of(POSTERS.object)}">Print posters</a>`;

    expect([write(VENUE), write(VENUE, POSTERS)]).toEqual([
        { "text/html": link, "text/plain": venue },
        {
            "text/html": `<ul><li>${link}</li><li>${other}</li></ul>`,
            "text/plain": `${venue}\n${posters}`,
        },
    ]);
});

test("read copied objects", () => {
    // read formatted links, then plain addresses by themselves
    const formats = write(VENUE, POSTERS);
    const addresses = formats["text/plain"] ?? "";

    expect([read(formats), read({ "text/plain": addresses })]).toEqual([
        [VENUE, POSTERS],
        [VENUE, POSTERS].map(({ object }) => ({
            object,
            title: addressOf(object),
        })),
    ]);
});

test("read no objects in other content", () => {
    // read a sentence with a link, a link elsewhere, text and an empty clipboard
    const { "text/html": html = "", "text/plain": text = "" } = write(VENUE);

    expect([
        read({ "text/html": `<p>See ${html}</p>` }),
        read({ "text/html": `<a href="https://destack.sh">Destack</a>` }),
        read({ "text/plain": `See ${text}` }),
        read({}),
    ]).toEqual([[], [], [], []]);
});

test("read a file by its media type", async () => {
    // read text as written, and a picture in base64
    const files = [
        new File(["BEGIN:VCALENDAR"], "launch.ics", { type: "text/calendar" }),
        new File([Uint8Array.of(1, 2, 3)], "screen.png", { type: "image/png" }),
    ];
    const transfers = await Promise.all(files.map(async (file) => await Transfer.ofFile(file)));

    expect(transfers.map(({ content }) => content)).toEqual([
        { "text/calendar": "BEGIN:VCALENDAR" },
        { "image/png": "AQID" },
    ]);

    // write the picture back as the same file
    const written = Transfer.file(
        { objects: [], content: { "image/png": "AQID" }, name: null },
        "image/png",
        "screen.png",
    );
    expect([written.name, written.type, [...new Uint8Array(await written.arrayBuffer())]]).toEqual([
        "screen.png",
        "image/png",
        [1, 2, 3],
    ]);
});

test("list the types of a transfer", () => {
    const content = { "image/png": "AQID" };

    expect([
        Transfer.types({ objects: [VENUE], content, name: null }),
        Transfer.types({ objects: [], content, name: null }),
        Transfer.types({ objects: [VENUE], content: {}, name: null }),
    ]).toEqual([["object", "image/png"], ["image/png"], ["object"]]);
});

test("accept a transfer", () => {
    // declare an action that takes objects and pictures
    const create = defineAction({
        name: "task.createFrom",
        title: t`New task`,
        icon: "square-check",
        input: { transfer: accept("object", "image/png") },
    });
    const [input] = create.inputs.map((each) => ActionInput.from(each.describe()));
    const transfer = { objects: [VENUE], content: {}, name: null };

    // publish what it accepts, and offer it only with a transfer
    expect({
        provides: describeAccept(create),
        accept: input?.accept,
        target: create.target?.name,
        isStandalone: create.isStandalone(),
        accepts: [transfer, { objects: "all" }].map((each) => input?.accepts(each)),
    }).toEqual({
        provides: [{ ...create.reference, accept: ["object", "image/png"] }],
        accept: ["object", "image/png"],
        target: "transfer",
        isStandalone: false,
        accepts: [true, false],
    });
});
