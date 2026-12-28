import type { RegionCode } from "@destack/account/object";
import { type Identifier, schema } from "@destack/schema";

/** A region Destack serves. */
export interface PlatformRegion {
    /** The code people choose, such as eu. */
    readonly code: RegionCode;
    /** The display name. */
    readonly name: string;
    /** The countries whose people are offered it first when signing up, ISO 3166-1 alpha-2. */
    readonly countries: readonly string[];
    /** The region location near its data, such as eu-central-1. */
    readonly location: string;
    /** The managed machine serving it: its identifier and its name. */
    readonly machine: {
        readonly id: Identifier<"machine">;
        readonly name: string;
    };
}

/** The regions Destack serves, each with its managed machine. */
export const REGIONS: readonly PlatformRegion[] = [
    {
        code: "eu",
        name: "European Union",
        // the European Union and the European Economic Area, with Switzerland and the United Kingdom
        countries: [
            "AT",
            "BE",
            "BG",
            "CH",
            "CY",
            "CZ",
            "DE",
            "DK",
            "EE",
            "ES",
            "FI",
            "FR",
            "GB",
            "GR",
            "HR",
            "HU",
            "IE",
            "IS",
            "IT",
            "LI",
            "LT",
            "LU",
            "LV",
            "MT",
            "NL",
            "NO",
            "PL",
            "PT",
            "RO",
            "SE",
            "SI",
            "SK",
        ],
        location: "eu-central-1",
        machine: {
            id: schema.identifier("machine").parse("machine-01a11e60-7834-77f0-ad65-3470b05f0b39"),
            name: "eu-central",
        },
    },
    {
        code: "us",
        name: "United States",
        countries: ["US"],
        location: "us-east-1",
        machine: {
            id: schema.identifier("machine").parse("machine-01a11e60-7834-77f0-ad65-3a267795a630"),
            name: "us-east",
        },
    },
];
