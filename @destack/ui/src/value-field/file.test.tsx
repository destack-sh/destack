import { ObjectFile } from "@destack/object";
import { testFileClient } from "@destack/object/test";
import { type JsonValue, present, schema } from "@destack/schema";
import { expect, test } from "@destack/test";
import { flush, FormDraft, useForm } from "@destack/view";
import { render, testBrowser, wait } from "@destack/view/test";
import { Form } from "../form/index.ts";
import { FileInput, FilesContext } from "./file.tsx";

/** The values of a form with one attachment, a cleared one undefined. */
type Attached = Record<string, JsonValue | undefined>;

/** Render a form with a file input, and read what it submits. */
function open() {
    // send to a store in memory, and keep what the form submits
    const { client, requests } = testFileClient(testBrowser());
    const submitted: Attached[] = [];
    let form: ReturnType<typeof useForm<Attached>> | undefined;
    const { container } = render(() => {
        form = useForm<Attached>({
            values: () => ({}),
            submit: (values) => {
                submitted.push(values);

                return undefined;
            },
            draft: FormDraft.memory(schema.record(schema.string(), schema.json())),
        });
        const shown = present(form, "the form");

        return (
            <Form form={shown}>
                <FilesContext value={{ collection: client, object: null }}>
                    <FileInput
                        mixed={false}
                        type={{ kind: "json", schema: {} }}
                        aria-label="Attachment"
                        required={false}
                        disabled={false}
                        value={shown.values()["attachment"]}
                        onValueChange={(value) => shown.field("attachment").set(value)}
                    />
                </FilesContext>
            </Form>
        );
    });

    // drop a file on the zone, as the browser does
    const drop = (file: File) => {
        const zone = present(container.querySelector("[data-slot=dropzone]"), "the zone");
        const event = new Event("drop", { bubbles: true, cancelable: true });
        Object.defineProperty(event, "dataTransfer", {
            value: { files: [file], types: ["Files"] },
        });
        zone.dispatchEvent(event);
        flush();
    };

    return { form: present(form, "the form"), submitted, requests, drop };
}

test("hold the form until a dropped file arrives", async () => {
    const { form, submitted, requests, drop } = open();
    drop(new File(["roadmap"], "roadmap.txt", { type: "text/plain" }));
    const held = [form.isWaiting(), form.submit(), submitted.length];

    // let the part and the file's completion arrive, then submit the stored file
    await wait(0);
    flush();
    const released = [form.isWaiting(), form.submit(), submitted.length];
    const sent = ObjectFile.parse(submitted[0]?.["attachment"]);

    expect([held, released, requests, [sent.name, sent.type, sent.size]]).toEqual([
        [true, false, 0],
        [false, true, 1],
        ["PUT 4", "POST 3"],
        ["roadmap.txt", "text/plain", 7],
    ]);
});
