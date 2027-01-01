import { expect, test } from "@destack/test";
import type { Upload, UploadReason, UploadStatus } from "@destack/object/client";
import { present } from "@destack/schema";
import { createSignal, flush, For } from "@destack/view";
import { render, stubPopovers } from "@destack/view/test";
import {
    FileItem,
    FileItemActions,
    FileItemContent,
    FileItemDescription,
    FileItemGroup,
    FileItemMedia,
    FileItemOpen,
    FileItemPicture,
    FileItemRemove,
    FileItemRetry,
    FileItemTitle,
    FileKind,
} from "./index.ts";

/** The marks a locale isolates a value's direction with. */
const ISOLATES = /[\u2066-\u2069]/gu;

/** A photo. */
const PHOTO = { name: "tram.jpg", size: 1_100_000, type: "image/jpeg" };

/** An upload a test moves on. */
function testUpload() {
    const listeners = new Set<() => void>();
    const upload: Upload & {
        status: UploadStatus;
        reason: UploadReason | undefined;
        loaded: number;
    } = {
        input: { name: "tram.jpg", type: "image/jpeg" },
        status: "sending",
        reason: undefined,
        error: undefined,
        loaded: 0,
        size: 200,
        parts: [],
        done: new Promise(() => {}),
        pause: () => undefined,
        resume: () => undefined,
        cancel: () => undefined,
        watch: (listener) => {
            listeners.add(listener);

            return () => void listeners.delete(listener);
        },
    };
    const move = (status: UploadStatus, loaded: number) => {
        Object.assign(upload, { status, loaded });
        for (const listener of listeners) {
            listener();
        }
        flush();
    };

    return { upload, move, listeners };
}

/** Read an element's label without its isolates. */
function labelOf(element: Element | null): string | undefined {
    return element?.getAttribute("aria-label")?.replace(ISOLATES, "");
}

/** Find the element of a label. */
function labelled(label: string): HTMLElement {
    const found = [...document.querySelectorAll<HTMLElement>("[aria-label]")].find(
        (each) => labelOf(each) === label,
    );

    return present(found, `the element '${label}'`);
}

/** Press a key on the focused file, and read the name of the file focused after. */
function pressFocused(key: string): string | undefined {
    const event = new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true });
    document.activeElement?.dispatchEvent(event);
    flush();

    return document.activeElement?.querySelector("[data-slot=file-item-title]")?.textContent;
}

/** Read a file's state, its description and how far it is sent. */
function shown() {
    const item = document.querySelector("[data-slot=file-item]");

    return [
        item?.getAttribute("data-state"),
        item?.querySelector("[data-slot=file-item-description]")?.textContent,
        item?.querySelector("[role=progressbar]")?.getAttribute("aria-valuenow"),
        item?.querySelector("[data-slot=file-item-open]")?.getAttribute("href"),
    ];
}

test("follow an upload", () => {
    const { upload, move, listeners } = testUpload();
    const rendered = render(() => <FileItem file={PHOTO} source="/tram.jpg" upload={upload} />);
    const before = shown();
    move("sending", 128);
    const sending = shown();
    move("paused", 128);
    const paused = shown();
    move("failed", 128);
    const failed = shown();
    upload.reason = "connection";
    move("failed", 128);
    const lost = shown();
    upload.reason = undefined;
    move("cancelled", 128);
    const cancelled = shown();
    move("done", 200);
    const done = shown();
    rendered.unmount();

    expect({
        before,
        sending,
        paused,
        failed,
        lost,
        cancelled,
        done,
        listeners: listeners.size,
    }).toEqual({
        before: ["sending", "Sending", null, undefined],
        sending: ["sending", "Sending · 64%", "64", undefined],
        paused: ["paused", "Paused · 64%", "64", undefined],
        failed: ["failed", "Not sent", undefined, "/tram.jpg"],
        lost: ["failed", "Connection lost", undefined, "/tram.jpg"],
        cancelled: ["cancelled", "Not sent", undefined, "/tram.jpg"],
        done: ["done", "JPG · 1.1 MB", undefined, "/tram.jpg"],
        listeners: 0,
    });
});

test("show a file being read", () => {
    const [isLoading, setLoading] = createSignal(true);
    render(() => <FileItem file={PHOTO} source="/tram.jpg" isLoading={isLoading()} />);
    flush();
    const loading = shown();
    const label = labelOf(document.querySelector("[data-slot=file-item-progress]"));
    setLoading(false);
    flush();

    expect({ loading, label, done: shown() }).toEqual({
        loading: ["loading", "Loading", null, undefined],
        label: "Loading tram.jpg",
        done: ["done", "JPG · 1.1 MB", undefined, "/tram.jpg"],
    });
});

test("open on a plain click", () => {
    let count = 0;
    render(() => <FileItem file={PHOTO} source="/tram.jpg" onOpen={() => void (count += 1)} />);
    flush();
    const link = labelled("Open tram.jpg");
    const isLeft = [{}, { metaKey: true }, { ctrlKey: true }].map((keys) =>
        link.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true, ...keys })),
    );

    expect({ count, isLeft }).toEqual({ count: 1, isLeft: [false, true, true] });
});

test("move focus on removal", async () => {
    stubPopovers();
    const [names, setNames] = createSignal(["a.txt", "b.txt", "c.txt"]);
    let retried = "";
    render(() => (
        <FileItemGroup aria-label="Files">
            <For each={names()}>
                {(name) => (
                    <FileItem
                        file={{ name, size: 1, type: "text/plain" }}
                        error={name === "c.txt" ? "Too large" : undefined}
                        onRetry={() => void (retried = name)}
                        onRemove={() => setNames((left) => left.filter((each) => each !== name))}
                    />
                )}
            </For>
        </FileItemGroup>
    ));
    flush();
    const removing = labelled("Remove b.txt");
    removing.focus();
    removing.click();
    flush();
    await Promise.resolve();
    labelled("Send c.txt again").click();

    expect({
        listed: document.querySelectorAll("[role=listitem]").length,
        focused: labelOf(document.activeElement),
        alert: document.querySelector("[role=alert]")?.textContent,
        retried,
    }).toEqual({ listed: 2, focused: "Remove c.txt", alert: "Too large", retried: "c.txt" });
});

test("show the kind of unknown pictures", () => {
    render(() => <FileItem file={PHOTO} source="/broken.heic" />);
    const picture = document.querySelector("img");
    present(picture, "the picture").dispatchEvent(new Event("error"));
    flush();

    expect([
        document.querySelector("img"),
        document.querySelectorAll("[data-slot=file-item-media] svg").length,
    ]).toEqual([null, 1]);
});

test("read kinds by extension", () => {
    const kinds = [
        ["a.pdf", ""],
        ["a.xlsx", ""],
        ["a.ts", "video/mp2t"],
        ["a", "image/png"],
        ["a", "audio/mpeg"],
        ["a.mov", "video/quicktime"],
        ["a.zip", "application/zip"],
        ["a.docx", ""],
        ["a", ""],
    ].map(([name = "", type]) => FileKind.of(name, type));

    expect(kinds).toEqual([
        "pdf",
        "sheet",
        "code",
        "image",
        "audio",
        "video",
        "archive",
        "text",
        "other",
    ]);
});

test("take caller parts", () => {
    // build a file of its parts, as a list's cell
    const heard: string[] = [];
    const { container } = render(() => (
        <FileItem
            file={PHOTO}
            error="Too large"
            onOpen={() => {}}
            onRetry={() => heard.push("retry")}
            onRemove={() => heard.push("remove")}
            render={(attributes) => <li {...attributes} />}
        >
            <FileItemOpen aria-label="View it" />
            <FileItemMedia>
                <FileItemPicture>
                    <b>JPG</b>
                </FileItemPicture>
            </FileItemMedia>
            <FileItemContent>
                <FileItemTitle>Tram 28</FileItemTitle>
                <FileItemDescription>Ada, yesterday</FileItemDescription>
            </FileItemContent>
            <FileItemActions>
                <FileItemRetry aria-label="Try again" onClick={() => heard.push("clicked")}>
                    Again
                </FileItemRetry>
                <FileItemRemove aria-label="Drop it">Drop</FileItemRemove>
            </FileItemActions>
        </FileItem>
    ));
    flush();
    labelled("Try again").click();
    labelled("Drop it").click();

    expect({
        element: container.firstElementChild?.localName,
        text: container.textContent,
        labels: [...container.querySelectorAll("[aria-label]")].map((each) =>
            each.getAttribute("aria-label"),
        ),
        heard,
    }).toEqual({
        element: "li",
        text: "JPGTram 28Ada, yesterdayAgainDrop",
        labels: ["View it", "Try again", "Drop it"],
        heard: ["clicked", "retry", "remove"],
    });
});

test("show refusal reasons", () => {
    const limits = { accept: ["image/*"], size: 1_000_000 };
    const file = new File([], "tram.jpg");
    const told = (["type", "size", "count"] as const).map((reason) => {
        const { container } = render(() => (
            <FileItem file={PHOTO} error={{ file, reason, limits }} />
        ));
        flush();

        return container
            .querySelector("[data-slot=file-item-description]")
            ?.textContent.replace(ISOLATES, "");
    });

    expect(told).toEqual(["Wrong kind of file", "Larger than 1 MB", "Choose one file"]);
});

test("move through files by keys", () => {
    const [names, setNames] = createSignal(["a.txt", "b.txt", "c.txt"]);
    const opened: string[] = [];
    const { container } = render(() => (
        <FileItemGroup aria-label="Files">
            <For each={names()}>
                {(name) => (
                    <FileItem
                        file={{ name, size: 1, type: "text/plain" }}
                        onOpen={() => void opened.push(name)}
                        onRemove={() => setNames((left) => left.filter((each) => each !== name))}
                    />
                )}
            </For>
        </FileItemGroup>
    ));
    flush();
    const items = () => [...container.querySelectorAll<HTMLElement>("[role=listitem]")];
    const stops = () =>
        items().map((item) =>
            [item, ...item.querySelectorAll<HTMLElement>("button")].map(({ tabIndex }) => tabIndex),
        );
    const first = stops();
    items()[0]?.focus();
    flush();
    const steps = ["ArrowDown", "End", "Home", "c", "ArrowUp", "Enter", "Delete"].map(pressFocused);

    // one file and its buttons take the Tab key, and the file after a removed one the focus
    expect({ first, steps, opened, last: stops() }).toEqual({
        first: [
            [0, -1, 0],
            [-1, -1, -1],
            [-1, -1, -1],
        ],
        steps: ["b.txt", "c.txt", "a.txt", "c.txt", "b.txt", "b.txt", "c.txt"],
        opened: ["b.txt"],
        last: [
            [-1, -1, -1],
            [0, -1, 0],
        ],
    });
});
