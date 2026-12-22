import { expect, test } from "@destack/test";
import zones from "./windows.json" with { type: "json" };
import { WindowsTimeZone } from "./windows.ts";
import { TimeZone } from "./zone.ts";

test("know the time zone of every Windows name", () => {
    const unknown = Object.values(zones).filter((zone) => !TimeZone.isKnown(zone));

    expect(unknown).toEqual([]);
    expect(WindowsTimeZone.zone("W. Europe Standard Time")).toBe("Europe/Berlin");
    expect(WindowsTimeZone.zone("Europe/Zurich")).toBeUndefined();
});
