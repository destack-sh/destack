import { expect, test } from "@destack/test";
import { Sky } from "./sky.ts";

/** J2000: noon on 1 January 2000, in milliseconds since the epoch. */
const J2000 = Date.UTC(2000, 0, 1, 12);

/** Read a number to three places, as positions read on a band hundreds of pixels across. */
function rounded(value: number): number {
    return Math.round(value * 1000) / 1000;
}

test("read the sky over Greenwich at J2000", () => {
    // the sidereal time is 18.697 hours, the Sun near 281.3° and -23.0°, just east of the meridian
    const state = new Sky({ latitude: 51.48, longitude: 0 }).at(J2000);
    expect(rounded(state.hours)).toBe(18.697);
    expect(rounded(state.bodies.sun.x)).toBe(-0.002);
    expect(rounded(state.bodies.sun.y)).toBe(0.628);
});

test("turn the stars an hour ahead 15 degrees east", () => {
    // a longitude 15° east reads the sidereal time an hour later
    const greenwich = new Sky({ latitude: 0, longitude: 0 }).at(J2000);
    const east = new Sky({ latitude: 0, longitude: 15 }).at(J2000);
    expect(rounded(east.hours - greenwich.hours)).toBe(1);
});

test("turn dark once the sky is darker than mid grey", () => {
    // read the scheme over Zurich on a December day: at noon, with the Sun at 7.4 and 5 degrees, and after sunset
    const schemes = [
        Date.UTC(2026, 11, 8, 11, 0),
        Date.UTC(2026, 11, 8, 14, 30),
        Date.UTC(2026, 11, 8, 14, 50),
        Date.UTC(2026, 11, 8, 15, 46),
    ].map((time) => Sky.of("Europe/Zurich").scheme(time));

    expect(schemes).toEqual(["light", "light", "dark", "dark"]);
});

test("see each zone's own sky at one moment", () => {
    // read noon in Tokyo, which is four in the morning in Zurich
    const at = Date.UTC(2026, 11, 8, 3, 0);
    const schemes = ["Asia/Tokyo", "Europe/Zurich"].map((zone) => Sky.of(zone).scheme(at));

    expect(schemes).toEqual(["light", "dark"]);
});

test("place every time zone the runtime knows", () => {
    // open a sky over each zone, its legacy names and bare offsets included, failing on a zone without a place
    const zones = Intl.supportedValuesOf("timeZone");
    const observers = zones.map((zone) => Sky.of(zone).observer);

    expect(observers.length).toBe(zones.length);
});
