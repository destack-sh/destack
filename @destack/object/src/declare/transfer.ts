import { present, schema } from "@destack/schema";
import { ObjectReference } from "@destack/sync";
import { piecesOf } from "../html/piece.ts";
import { attributesOf, escapedHtml, unescaped } from "../markdown/html.ts";

/** The type an action accepts objects by, beside the media types of content. */
const OBJECT_TYPE = "object";

/** The type of formatted text on a clipboard. */
const HTML_TYPE = "text/html";

/** The type of plain text on a clipboard. */
const TEXT_TYPE = "text/plain";

/** The type of pictures between apps, the one every clipboard takes. */
const PICTURE_TYPE = "image/png";

/** The line breaks between copied addresses. */
const LINES = /\r?\n/u;

/** Objects and content on their way between apps, as JSON. */
const transferSchema = schema.object({
    /** The objects with their titles, in the order the person selected them. */
    objects: schema.array(schema.object({ object: ObjectReference, title: schema.string() })),
    /** The content by media type, the richest first: text as written, other bytes in base64. */
    content: schema.record(schema.string().min(1), schema.string()),
});
/** Objects and content on their way between apps, such as by copy and paste. */
export type Transfer = schema.Infer<typeof transferSchema>;

/** Objects and content on their way between apps, such as by copy and paste. */
export const Transfer = Object.assign(transferSchema, {
    /** List what a transfer has: `object` for objects, then the media types of the content. */
    types({ objects, content }: Transfer): readonly string[] {
        return [...(objects.length > 0 ? [OBJECT_TYPE] : []), ...Object.keys(content)];
    },

    /** Read a file as content, a picture as PNG. */
    async ofFile(file: File): Promise<Transfer> {
        // read text
        if (file.type.startsWith("text/")) {
            return { objects: [], content: { [file.type]: await file.text() } };
        }

        // read bytes
        const isPicture = file.type.startsWith("image/") && file.type !== PICTURE_TYPE;
        const read = isPicture ? await pictureOf(file) : file;
        const bytes = new Uint8Array(await read.arrayBuffer());

        return { objects: [], content: { [read.type]: bytes.toBase64() } };
    },

    /** Create a file of the content with a media type. */
    file({ content }: Transfer, type: string, name: string): File {
        const text = present(content[type], `the content of type '${type}'`);
        const bytes = type.startsWith("text/") ? text : Uint8Array.fromBase64(text);

        return new File([bytes], name, { type });
    },

    /** Read the objects whose links are all a clipboard or a drag has, none for other content. */
    read(
        from: Pick<DataTransfer, "getData">,
        objectOf: (address: string) => ObjectReference | undefined,
    ): Transfer {
        // read the links formatted text has alone, else plain addresses, one on each line
        const html = from.getData(HTML_TYPE);
        const lines = from.getData(TEXT_TYPE).trim().split(LINES);
        const found =
            html === "" ? lines.map((line) => ({ address: line, title: line })) : linksOf(html);

        // take the objects where every link shows one
        const objects = found.flatMap(({ address, title }) => {
            const object = objectOf(address);

            return object === undefined ? [] : [{ object, title }];
        });

        return { objects: objects.length === found.length ? objects : [], content: {} };
    },

    /** Write the objects as links: formatted with their titles, and as plain addresses. */
    write(
        { objects }: Transfer,
        to: Pick<DataTransfer, "setData">,
        addressOf: (object: ObjectReference) => string,
    ): void {
        // link each object by its title
        const addresses = objects.map(({ object }) => addressOf(object));
        const links = objects.map(
            ({ title }, index) => `<a href="${addresses[index] ?? ""}">${escapedHtml(title)}</a>`,
        );

        // write both formats, several links as a list
        const items = links.map((link) => `<li>${link}</li>`);
        to.setData(HTML_TYPE, links.length === 1 ? links.join("") : `<ul>${items.join("")}</ul>`);
        to.setData(TEXT_TYPE, addresses.join("\n"));
    },
});

/** An input that takes a transfer from another app. */
export class TransferInput {
    /** The types the action accepts: `object` or media types, such as `image/png`. */
    readonly types: readonly string[];

    /** Create the input. */
    constructor(types: readonly string[]) {
        this.types = types;
    }
}

/** Accept what a person sends from another app: objects as `object`, content by its media type. */
export function accept(...types: readonly [string, ...string[]]): TransferInput {
    return new TransferInput(types);
}

/** Read the links of formatted text, none where it has other text too. */
function linksOf(html: string): { readonly address: string; readonly title: string }[] {
    // gather the text of each link, and the text around them
    const links: { address: string; title: string }[] = [];
    let link: { address: string; title: string } | undefined;
    let around = "";
    for (const piece of piecesOf(html)) {
        // start and end a link
        if (piece.kind === "tag") {
            if (piece.name === "a") {
                const attributes = new Map(attributesOf(piece.source));
                link = piece.isEnd
                    ? undefined
                    : { address: attributes.get("href") ?? "", title: "" };
                links.push(...(link === undefined ? [] : [link]));
            }
        }
        // add the text to the open link, else to the text around
        else if (link === undefined) {
            around += unescaped(piece.source);
        } else {
            link.title += unescaped(piece.source);
        }
    }

    return around.trim() === ""
        ? links.map(({ address, title }) => ({ address, title: title.trim() }))
        : [];
}

/** Draw a picture as PNG, the same file where the browser cannot read the picture. */
async function pictureOf(file: File): Promise<Blob> {
    // read the picture upright
    const picture = await createImageBitmap(file).catch(() => undefined);
    if (picture === undefined) {
        return file;
    }

    // draw the picture
    const canvas = new OffscreenCanvas(picture.width, picture.height);
    canvas.getContext("2d")?.drawImage(picture, 0, 0);
    picture.close();

    return await canvas.convertToBlob({ type: PICTURE_TYPE });
}
