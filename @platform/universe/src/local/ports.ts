import type { RegionCode } from "@destack/account/object";
import { PLATFORM, REGIONS } from "../platform/index.ts";

/** The local universe's domain, which resolves to loopback by RFC 6761. */
export const LOCAL_DOMAIN = "destack.localhost";

/** The redirect host that providers accept without HTTPS. */
export const PROVIDER_HOST = "localhost";

/** The loopback port each service of a local universe listens on. */
export interface LocalPorts {
    /** The universe's port, which the platform region's managed machine serves. */
    readonly universe: number;
    /** This computer's own machine's port, which the local universe's people use. */
    readonly machine: number;
    /** Each region's managed machine's port, by region code. */
    readonly machines: Readonly<Record<RegionCode, number>>;
    /** The port wrangler serves the universe's Worker on under workerd. */
    readonly worker: number;
    /** The port the local release client's OIDC issuer answers on. */
    readonly publisher: number;
    /** The port of the machine of a packed distribution under check. */
    readonly distribution: number;
}

/** The loopback ports of local universes. */
export const LocalPorts = {
    /** Lay a local universe's ports out from its universe port, the other services after it. */
    at(universe: number): LocalPorts {
        // serve the platform region at the universe's port, and each other region after it
        const others = REGIONS.filter((region) => region.code !== PLATFORM.regionId);
        const machines: Record<RegionCode, number> = Object.fromEntries([
            [PLATFORM.regionId, universe] as const,
            ...others.map((region, index) => [region.code, universe + 2 + index] as const),
        ]);

        // put the Worker after the regions, then the release client's issuer and the distribution under check
        const worker = universe + 2 + others.length;

        return {
            universe,
            machine: universe + 1,
            machines,
            worker,
            publisher: worker + 1,
            distribution: worker + 2,
        };
    },
};
