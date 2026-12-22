/** The flush of every observability events type: hourly, or at a segment of 100,000 events. */
export const EVENT_FLUSH = { maxAge: { hours: 1 }, maxRows: 100_000 } as const;

/** How long spans, logs and metrics stay: a week, to follow up on what a person reports. */
export const TELEMETRY_RETENTION = { days: 7 } as const;

/** How long exceptions and sessions stay: 30 days, a month of incidents to look back on. */
export const INCIDENT_RETENTION = { days: 30 } as const;

/** How long visits and actions stay: 395 days, a year of comparisons plus a month. */
export const ANALYTICS_RETENTION = { days: 395 } as const;
