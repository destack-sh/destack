/** The flush of each type of events: hourly, 2,000 a segment, about 12 MB as it encodes them. */
export const EVENT_FLUSH = { maxAge: { hours: 1 }, maxRows: 2000 } as const;
