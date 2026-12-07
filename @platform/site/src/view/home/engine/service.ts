/** A service of the engine: the job it does, the glyph of its tag, and its name. */
export type Service = {
    /** The job the service does, as its tag names it. */
    label: string;
    /** The glyph of its tag. */
    glyph: string;
    /** The service's name in the engine. */
    name: string;
};

/** The engine's services an app runs on, as the x-ray tags each part of the page. */
export const services: readonly Service[] = [
    { label: "Identity", glyph: "accounts", name: "Accounts" },
    { label: "Secrets", glyph: "vault", name: "Vault" },
    { label: "Database", glyph: "storage", name: "Database" },
    { label: "Messaging", glyph: "notify", name: "Notifications" },
    { label: "Jobs", glyph: "sync", name: "Workflows" },
    { label: "Analytics", glyph: "telemetry", name: "Telemetry" },
    { label: "Observability", glyph: "audit", name: "Observability" },
    { label: "Hosting", glyph: "hosts", name: "Hosting" },
    { label: "Code", glyph: "source", name: "Forge" },
];

/** Return the index of the service with a label. */
export function serviceIndexOf(label: string): number {
    const index = services.findIndex((service) => service.label === label);
    if (index === -1) {
        throw new RangeError(`service '${label}' not found`);
    }

    return index;
}
