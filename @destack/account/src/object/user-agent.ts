import { Platform } from "./platform.ts";

/** The browsers in a user agent string without client hints, the more specific first. */
const USER_AGENT_BRANDS: readonly (readonly [RegExp, string])[] = [
    [/Firefox\//u, "Firefox"],
    [/Edg\//u, "Edge"],
    [/Chrome\//u, "Chrome"],
    [/Safari\//u, "Safari"],
];

/** The platforms in a user agent string without client hints, the more specific first. */
const USER_AGENT_PLATFORMS: readonly (readonly [RegExp, Platform])[] = [
    [/iPhone|iPad/u, "iOS"],
    [/Android/u, "Android"],
    [/Mac OS X/u, "macOS"],
    [/Windows/u, "Windows"],
    [/CrOS/u, "Chrome OS"],
    [/Linux/u, "Linux"],
];

/** A browser and its operating system, as its user agent tells them. */
export class UserAgent {
    /** The browser's brand, such as Safari, absent for one outside of the list. */
    readonly brand: string | undefined;
    /** The operating system, absent for one outside of the list. */
    readonly platform: Platform | undefined;

    /** Read the brand and the system from a user agent string. */
    constructor(agent: string) {
        this.brand = USER_AGENT_BRANDS.find(([pattern]) => pattern.test(agent))?.[1];
        this.platform = USER_AGENT_PLATFORMS.find(([pattern]) => pattern.test(agent))?.[1];
    }

    /** What people read, such as Safari on iOS. */
    get title(): string {
        return [this.brand ?? "Browser", this.platform].filter(Boolean).join(" on ");
    }
}
