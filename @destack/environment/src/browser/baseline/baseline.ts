import { BYTES_SHIMS } from "./bytes.ts";
import { DISPOSAL_SHIMS } from "./disposal.ts";
import { REGEXP_SHIMS } from "./regexp.ts";
import { SET_SHIMS } from "./set.ts";
import type { Shim } from "./shim.ts";
import { URL_SHIMS } from "./url.ts";

export type * from "./shim.ts";

/** The members the baseline installs where a browser lacks them. */
export const BASELINE: readonly Shim[] = [
    ...BYTES_SHIMS,
    ...SET_SHIMS,
    ...REGEXP_SHIMS,
    ...URL_SHIMS,
    ...DISPOSAL_SHIMS,
];

/** Install each baseline member a browser lacks, as the platform defines its built-ins. */
export function installBaseline(): void {
    for (const shim of BASELINE) {
        if (!(shim.name in shim.owner)) {
            Object.defineProperty(shim.owner, shim.name, {
                value: shim.implementation,
                writable: true,
                configurable: true,
            });
        }
    }
}
