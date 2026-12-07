import type { Category } from "./tool";

/** The bytes in a megabyte. */
const MB = 1_000_000;

/** The bytes in a gigabyte. */
const GB = 1_000_000_000;

/** The attachments a person adds to issues a month: 80 screenshots of 300 KB, six 20 MB clips. */
const ATTACHMENTS = 150 * MB;

/** The requests a page load makes. */
const REQUESTS_PER_PAGE = 7;

/** The workdays in a month. */
const WORKDAYS = 22;

/** The hours in a month, a year's 8,760 over twelve. */
const HOURS_PER_MONTH = 730;

/** The units in a million, the quantity counted meters are priced per. */
const MILLION = 1_000_000;

/** The memory an instance holds in GB, the 128 MB that @platform/pricing's workloads hold. */
const INSTANCE_MEMORY = 0.128;

/** The people one instance serves at once, far fewer than the connections it can hold. */
const PEOPLE_PER_INSTANCE = 25;

/** The CPU time a request takes in milliseconds, as @platform/pricing's typical app. */
const CPU_PER_REQUEST = 5;

/** The database rows a request reads, as @platform/pricing's typical app. */
const ROWS_READ_PER_REQUEST = 33;

/** The database rows a request writes, as @platform/pricing's typical app. */
const ROWS_WRITTEN_PER_REQUEST = 1;

/** The size of a file in bytes, as @platform/pricing's storage workload. */
const FILE_SIZE = MB;

/** The reads each file write brings, as @platform/pricing's storage workload. */
const FILE_READS_PER_WRITE = 10;

/** What a tool costs a team a month: its own fee, or a share of a suite billed in another row. */
export type Price =
    | { kind: "fee"; monthlyAt: (people: number) => number; basis: string }
    | { kind: "bundled"; basis: string };

/** Return a monthly fee charged for every person on the plan. */
function seat(monthly: number, basis: string): Price {
    return { kind: "fee", monthlyAt: (people) => monthly * people, basis };
}

/** Return a monthly fee charged once, however many people use it. */
function flat(monthly: number, basis: string): Price {
    return { kind: "fee", monthlyAt: () => monthly, basis };
}

/** Return a monthly fee for one person's plan, or the team plan from a second person on. */
function personal(single: number, team: number, basis: string): Price {
    return { kind: "fee", monthlyAt: (people) => (people === 1 ? single : team), basis };
}

/** The list prices of each tool's least plan that does its job for the team, by date checked. */
const prices: Readonly<Record<string, Price>> = {
    // per seat, billed annually, checked on 2026-10-17
    Notion: seat(20, "Business, annual"),
    Linear: seat(16, "Business, annual"),
    Slack: seat(7.25, "Pro, annual"),
    Calendly: seat(16, "Teams, annual"),
    "Google Workspace": seat(14, "Business Standard, annual"),
    "Microsoft 365": seat(7, "Business Basic, annual"),
    Superhuman: seat(33, "Business, annual"),
    Obsidian: seat(4, "Sync, annual"),
    ClickUp: seat(7, "Unlimited, annual"),
    Excalidraw: seat(6, "Excalidraw+, annual"),
    FigJam: seat(3, "Professional, annual"),
    Lucid: seat(10, "Lucidspark Team, annual"),
    "Cal.com": seat(12, "Teams, annual"),
    Coda: seat(30, "Team, annual"),
    Trello: seat(5, "Standard, annual"),
    Asana: seat(10.99, "Starter, annual"),
    IFTTT: seat(2.99, "Pro, annual"),
    Airtable: seat(20, "Team, annual"),
    Miro: seat(16, "Business, annual"),

    // per seat, with one price however billed, checked on 2026-10-17
    Confluence: seat(5.78, "Standard"),
    Jira: seat(8.48, "Standard"),

    // flat, billed annually where offered, checked on 2026-10-17
    n8n: flat(20, "Starter, annual, in euros"),
    Discord: flat(0, "Free"),
    Thunderbird: flat(0, "Free"),
    tldraw: flat(0, "Free"),
    WhatsApp: flat(0, "Free"),

    // one person's plan, or the team plan from a second person on, checked on 2026-10-17
    Make: personal(9, 29, "Core, or Teams, annual"),
    Zapier: personal(19.99, 69, "Professional, or Team, annual"),
};

/** The work a job takes for each person: what they keep, their hours open and their requests. */
export type Workload = {
    /** The bytes each person keeps in databases, averaged over the month. */
    database: number;
    /** The bytes each person keeps in buckets, averaged over the month. */
    files: number;
    /** The hours each person has the app open a workday. */
    hours: number;
    /** The requests each person makes a workday. */
    requests: number;
};

/** A month of work on every meter Destack bills. */
export type Usage = {
    /** The bytes kept in databases. */
    database: number;
    /** The bytes kept in buckets. */
    files: number;
    /** The memory held, in GB-hours. */
    memory: number;
    /** The CPU time spent on requests, in milliseconds. */
    cpu: number;
    /** The requests served. */
    requests: number;
    /** The database rows read. */
    rowsRead: number;
    /** The database rows written. */
    rowsWritten: number;
    /** The bucket reads. */
    fileReads: number;
    /** The bucket writes. */
    fileWrites: number;
};

/** Destack's usage rates in US dollars: per GB-month, per GB-hour, and per million of the rest. */
export type Rates = Readonly<Record<keyof Usage, number>>;

/** The work each job takes after a year of use, whichever tool does it. */
export const jobWorkloads: Readonly<Record<Category, Workload>> = {
    // open 2 hours a workday with a request every 5 seconds
    documents: {
        hours: 2,
        requests: 1_440,
        // 30 pages a month of 200 blocks at 2 KB with indexes and history, kept a year
        database: 144 * MB,
        // 20 images a month of 400 KB, kept a year
        files: 96 * MB,
    },

    // open an hour a workday at 200 requests an hour, and 5,000 rows with history
    tables: { hours: 1, requests: 200, database: 20 * MB, files: 100 * MB },

    // open 1.5 hours a workday at 200 requests an hour
    tasks: {
        hours: 1.5,
        requests: 300,
        // 100 issues a month of 35 KB with their comments and history, kept a year
        database: 42 * MB,
        // a month's attachments, kept a year
        files: 12 * ATTACHMENTS,
    },

    // open half an hour a workday, and invitees loading 2 booking pages a workday
    calendar: {
        hours: 0.5,
        requests: 30 + 2 * REQUESTS_PER_PAGE,
        // 100 events a month of 2 KB, kept a year
        database: 2.4 * MB,
        files: 0,
    },

    // open all workday at 120 requests an hour
    chat: {
        hours: 8,
        requests: 960,
        // 200 messages a workday at 2 KB with indexes, kept a year
        database: 106 * MB,
        // 2 shared files a workday of 1 MB, kept a year
        files: 528 * MB,
    },

    // open 3 hours a workday at 120 requests an hour
    mail: {
        hours: 3,
        requests: 360,
        // an 8 GB mailbox: its index, 5% of it, and the bodies and attachments
        database: 400 * MB,
        files: 7.6 * GB,
    },

    // open an hour a workday with every cursor move sent, 600 requests an hour
    canvas: { hours: 1, requests: 600, database: 30 * MB, files: 30 * MB },

    // 750 runs a month of 5 steps, and a year of run history at 2 KB a step
    workflows: { hours: 0.5, requests: 170, database: 90 * MB, files: 0 },
};

/** Return the price of a subscription by its name, or refuse a name the price list lacks. */
export function priceOf(subscription: string): Price {
    const price = prices[subscription];
    if (price === undefined) {
        throw new Error(`price of '${subscription}' not found`);
    }

    return price;
}

/** Return the work a job takes for a team, on every meter. */
export function usageAt(workload: Workload, people: number): Usage {
    // count each person's requests over their workdays
    const requests = workload.requests * WORKDAYS * people;

    // hold an instance per 25 people awake for every open hour, none overlapping
    const hours = workload.hours * WORKDAYS * people;
    const instances = Math.ceil(people / PEOPLE_PER_INSTANCE);
    const memory = INSTANCE_MEMORY * Math.min(hours, instances * HOURS_PER_MONTH);

    // write every file again each month, and read each write ten times
    const files = workload.files * people;
    const fileWrites = files / FILE_SIZE;

    return {
        database: workload.database * people,
        files,
        memory,
        cpu: requests * CPU_PER_REQUEST,
        requests,
        rowsRead: requests * ROWS_READ_PER_REQUEST,
        rowsWritten: requests * ROWS_WRITTEN_PER_REQUEST,
        fileReads: fileWrites * FILE_READS_PER_WRITE,
        fileWrites,
    };
}

/** Return what a month's work costs at Destack's unit prices, on every meter it bills. */
export function usageCostOf(usage: Usage, rates: Rates): number {
    // price the bytes kept by the GB-month, and the memory by the GB-hour
    const kept = (usage.database / GB) * rates.database + (usage.files / GB) * rates.files;
    const memory = usage.memory * rates.memory;

    // price every counted meter by the million
    const counted =
        usage.cpu * rates.cpu +
        usage.requests * rates.requests +
        usage.rowsRead * rates.rowsRead +
        usage.rowsWritten * rates.rowsWritten +
        usage.fileReads * rates.fileReads +
        usage.fileWrites * rates.fileWrites;

    return kept + memory + counted / MILLION;
}
