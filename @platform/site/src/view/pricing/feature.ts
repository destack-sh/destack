import type { IconName } from "@destack/icon";

/** A feature the plans list: its name, what it means, and the icon it is listed with. */
export type Feature = { name: string; detail: string; icon: IconName };

/** Every feature the plan cards and the plan comparison list, under one name each. */
export const features = {
    // software
    members: {
        name: "members and guests",
        detail: "Any number of members, each on the plan's price, and guests in your spaces for free.",
        icon: "users",
    },
    pooled: {
        name: "pooled usage",
        detail: "Every member's fee is usage, and an organisation's members share one pool.",
        icon: "layers",
    },
    agents: {
        name: "unlimited agents",
        detail: "Run as many agents as you like, with no per-agent fee; their models bill as usage.",
        icon: "bot",
    },
    apps: {
        name: "built-in apps",
        detail: "Every app that ships with Destack, with no seats or licences to pay.",
        icon: "layout-grid",
    },
    integrations: {
        name: "integrations",
        detail: "Connect the services you already use, with no fee per connection.",
        icon: "puzzle",
    },
    branches: {
        name: "branches and previews",
        detail: "Every app branches, with a preview for each branch.",
        icon: "shuffle",
    },
    access: {
        name: "roles and permissions",
        detail: "One set of roles for the people, guests and agents in your spaces.",
        icon: "key-round",
    },
    secrets: { name: "secrets", detail: "Keys and passwords, encrypted and shared.", icon: "lock" },
    audit: { name: "audit log", detail: "Every change, by whom and when.", icon: "file" },
    observability: {
        name: "logs and traces",
        detail: "Logs, traces and alerts.",
        icon: "audio-lines",
    },

    // hosting
    selfHosting: {
        name: "self-hosting",
        detail: "Run your spaces on your own machines, with no fee for the software.",
        icon: "monitor",
    },
    cloudHosting: {
        name: "cloud hosting",
        detail: "Run your spaces on our cloud, on machines shared with other accounts.",
        icon: "server",
    },
    residency: {
        name: "data residency",
        detail: "Choose whether your data stays in the European Union or the United States.",
        icon: "globe",
    },
    tunnels: {
        name: "tunnels to your machines",
        detail: "Reach your machines from anywhere.",
        icon: "external-link",
    },
    domains: {
        name: "custom domains",
        detail: "Serve your spaces and your profile under your own domain names.",
        icon: "link",
    },
    dedicated: {
        name: "dedicated machines",
        detail: "A machine of your own, billed by the hour up to a monthly cap.",
        icon: "cpu",
    },

    // ai
    ownAi: {
        name: "bring your own AI",
        detail: "Use your subscriptions, your API keys or local models.",
        icon: "plug",
    },
    managedAi: {
        name: "managed AI",
        detail: "Use models through us, with no keys or accounts to manage, billed as usage.",
        icon: "cloud",
    },

    // usage
    included: {
        name: "included usage",
        detail: "Usage is billed at the unit prices below.",
        icon: "inbox",
    },
    uncapped: {
        name: "pay as you go",
        detail: "Keep going past the included usage at the unit prices, up to a monthly limit you set, instead of stopping writes.",
        icon: "arrow-up",
    },
    retention: {
        name: "retention",
        detail: "How long logs, traces and activity stay: their default spans, or as long as you like.",
        icon: "clock",
    },
    defaultRetention: {
        name: "default retention",
        detail: "Logs, traces and activity stay for their default spans, or shorter if you like.",
        icon: "clock",
    },
    customRetention: {
        name: "custom retention",
        detail: "Keep logs, traces and activity as long as you like. They count as storage.",
        icon: "clock",
    },

    // support
    support: {
        name: "support",
        detail: "Email on every plan, priority on Pro, and guaranteed response times on Enterprise.",
        icon: "circle-question-mark",
    },
    emailSupport: {
        name: "email support",
        detail: "Write to the people who build Destack, or ask on Discord and GitHub.",
        icon: "mail",
    },
    prioritySupport: {
        name: "priority support",
        detail: "Your questions go to the front of the queue.",
        icon: "zap",
    },
    slaSupport: {
        name: "SLA support",
        detail: "Guaranteed response times from engineers who know your stack.",
        icon: "circle-question-mark",
    },
    early: {
        name: "early access",
        detail: "Try new apps and features before everyone else.",
        icon: "star",
    },

    // enterprise
    sla: {
        name: "SLAs",
        detail: "A promised uptime with credits when we miss it, and guaranteed response times.",
        icon: "check",
    },
    uptime: {
        name: "uptime SLA",
        detail: "An uptime we promise in your contract, with credits when we miss it.",
        icon: "check",
    },
    engineer: {
        name: "dedicated engineer",
        detail: "An engineer of ours moves your data and tools over and helps build your apps.",
        icon: "user",
    },
    invoice: {
        name: "invoice billing",
        detail: "Pay by invoice and bank transfer, with purchase orders.",
        icon: "file",
    },
    agreement: {
        name: "data processing agreement",
        detail: "A signed agreement on how we process your data, for your privacy reviews.",
        icon: "lock",
    },
} as const satisfies Readonly<Record<string, Feature>>;

/** What fair use means, for the terms marked with it. */
export const FAIR_USE = "Within reasonable fair use, at our discretion.";

/** The features free or unlimited within fair use. */
export const fairUse: ReadonlySet<Feature> = new Set([
    features.members,
    features.agents,
    features.tunnels,
]);
