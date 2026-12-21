import { expect, onTestFinished, test, vi } from "@destack/test";
import { SimulatedClock } from "@destack/environment/simulation";
import { LocalFiles } from "./file.ts";

/** Answer each file input's click with a choice of files, or a cancel without one. */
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

test("pick the files a person chooses, and none when they cancel", async () => {
    // choose two files, then cancel
    stubPicker([new File(["{}"], "plan.json"), new File(["x"], "dusk.png")]);
    const files = new LocalFiles(document, new SimulatedClock(0));
    const chosen = await files.pick({ accept: ".json,image/*", isMultiple: true });
    stubPicker("cancel");
    const cancelled = await files.pick({ accept: ".json", isMultiple: false });

    expect({ chosen: chosen.map((file) => file.name), cancelled }).toEqual({
        chosen: ["plan.json", "dusk.png"],
        cancelled: [],
    });
});

test("save a file through a link, freeing its address on a later task", async () => {
    // record the link's download and address as it is followed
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
    new LocalFiles(document, clock).save(new Blob(["{}"]), "plan.json");
    const isFreedAtOnce = revoke.mock.calls.length > 0;
    clock.advance(0);
    await vi.waitFor(() => expect(revoke).toHaveBeenCalled());

    expect({ followed, isFreedAtOnce, freed: revoke.mock.calls.length }).toEqual({
        followed: [{ name: "plan.json", isLive: true }],
        isFreedAtOnce: false,
        freed: 1,
    });
});
