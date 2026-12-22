import type { TimeZone } from "./zone.ts";
import zones from "./windows.json" with { type: "json" };

/** The IANA time zone of each Windows one, from windowsZones of Unicode CLDR 49. */
const ZONES: ReadonlyMap<string, string> = new Map(Object.entries(zones));

/** The time zone names of Windows, which files from Outlook and Exchange use. */
export const WindowsTimeZone = {
    /** Find the IANA time zone of a Windows one, such as "W. Europe Standard Time". */
    zone(name: string): TimeZone | undefined {
        return ZONES.get(name);
    },
};
