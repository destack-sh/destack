import { expect, onTestFinished, test, vi } from "@destack/test";
import { SimulatedClock } from "@destack/environment/simulation";
import { FileDialog } from "./dialog.ts";

/** Answer each file input's click with files or a cancel. */
function stubPicker(files: readonly File[] | "cancel"): void {
    const click = vi.spyOn(HTMLInputElement.prototype, "click").mockImplementation(function choose(
        this: HTMLInputElement,
    ) {
        // cancel, else choose the files
        if (files === "cancel") {
            this.dispatchEvent(new Event("cancel"));
        } else {
            Object.defineProperty(this, "files", { configurable: true, value: files });
            this.dispatchEvent(new Event("change"));
        }
    });
    onTestFinished(() => click.mockRestore());
}

test("open files", async () => {
    // choose two files, then cancel
    stubPicker([new File(["{}"], "plan.json"), new File(["x"], "dusk.png")]);
    const dialog = new FileDialog(document, new SimulatedClock(0));
    const chosen = await dialog.open({ accept: ".json,image/*", isMultiple: true });
    stubPicker("cancel");
    const cancelled = await dialog.open({ accept: ".json", isMultiple: false });

    expect({ chosen: chosen.map((file) => file.name), cancelled }).toEqual({
        chosen: ["plan.json", "dusk.png"],
        cancelled: [],
    });
});

test("download a file, and refuse a failed one", async () => {
    // answer one address, and record what is saved
    const network = {
        fetch: (request: Request) =>
            Promise.resolve(
                new Response("pixels", { status: request.url.endsWith("/a") ? 200 : 404 }),
            ),
    };
    const saved: string[] = [];
    const click = vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(function follow(
        this: HTMLAnchorElement,
    ) {
        saved.push(this.download);
    });
    onTestFinished(() => click.mockRestore());
    const dialog = new FileDialog(document, new SimulatedClock(0));

    // download both
    await dialog.download("https://example.com/a", "a.png", network);
    await expect(dialog.download("https://example.com/b", "b.png", network)).rejects.toThrow(
        new TypeError("file 'https://example.com/b' is invalid: it answers '404'"),
    );

    expect(saved).toEqual(["a.png"]);
});

test("show a file in a new tab", () => {
    // record the followed link
    const followed: string[][] = [];
    const click = vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(function follow(
        this: HTMLAnchorElement,
    ) {
        followed.push([this.href, this.target, this.rel]);
    });
    onTestFinished(() => click.mockRestore());
    new FileDialog(document, new SimulatedClock(0)).show("https://example.com/a");

    expect(followed).toEqual([["https://example.com/a", "_blank", "noreferrer"]]);
});

test("save a file", async () => {
    // record the followed link
    const followed: { name: string; isLive: boolean }[] = [];
    const revoke = vi.spyOn(URL, "revokeObjectURL");
    const click = vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(function follow(
        this: HTMLAnchorElement,
    ) {
        followed.push({ name: this.download, isLive: revoke.mock.calls.length === 0 });
    });
    onTestFinished(() => void [click.mockRestore(), revoke.mockRestore()]);

    // save, then wait a task
    const clock = new SimulatedClock(0);
    new FileDialog(document, clock).save(new Blob(["{}"]), "plan.json");
    const isFreedAtOnce = revoke.mock.calls.length > 0;
    clock.advance(0);
    await vi.waitFor(() => expect(revoke).toHaveBeenCalled());

    expect({ followed, isFreedAtOnce, freed: revoke.mock.calls.length }).toEqual({
        followed: [{ name: "plan.json", isLive: true }],
        isFreedAtOnce: false,
        freed: 1,
    });
});
