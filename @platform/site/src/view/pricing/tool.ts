import { present } from "@destack/schema";

/** What a team rents a tool for, as it shops for one. */
export type Category =
    | "documents"
    | "tables"
    | "tasks"
    | "calendar"
    | "chat"
    | "mail"
    | "canvas"
    | "workflows";

/** A tool a team rents: its mark and the plan it bills under. */
export type Tool = {
    /** The tool's name. */
    name: string;
    /** The tool's name in a row of its category, its brand left to its mark, such as Docs. */
    label: string;
    /** What a team rents it for. */
    category: Category;
    /** The tool's mark in the diagram icons. */
    icon: string;
    /** The tool's brand colour. */
    tint: string;
    /** The subscription it bills under, shared by a suite's tools. */
    subscription: string;
};

/** Every tool the page names, grouped by category, a tool rented for two jobs listed in each. */
export const tools: readonly Tool[] = [
    // docs
    {
        name: "Notion",
        label: "Notion",
        category: "documents",
        icon: "notion",
        tint: "#191919",
        subscription: "Notion",
    },
    {
        name: "Google Docs",
        label: "Docs",
        category: "documents",
        icon: "googledocs",
        tint: "#4285f4",
        subscription: "Google Workspace",
    },
    {
        name: "Confluence",
        label: "Confluence",
        category: "documents",
        icon: "confluence",
        tint: "#1868db",
        subscription: "Confluence",
    },
    {
        name: "Obsidian",
        label: "Obsidian",
        category: "documents",
        icon: "obsidian",
        tint: "#7c3aed",
        subscription: "Obsidian",
    },
    {
        name: "Word",
        label: "Word",
        category: "documents",
        icon: "word",
        tint: "#185abd",
        subscription: "Microsoft 365",
    },

    // tasks
    {
        name: "Linear",
        label: "Linear",
        category: "tasks",
        icon: "linear",
        tint: "#5e6ad2",
        subscription: "Linear",
    },
    {
        name: "Jira",
        label: "Jira",
        category: "tasks",
        icon: "jira",
        tint: "#1868db",
        subscription: "Jira",
    },
    {
        name: "Asana",
        label: "Asana",
        category: "tasks",
        icon: "asana",
        tint: "#f06a6a",
        subscription: "Asana",
    },
    {
        name: "Trello",
        label: "Trello",
        category: "tasks",
        icon: "trello",
        tint: "#0052cc",
        subscription: "Trello",
    },
    {
        name: "ClickUp",
        label: "ClickUp",
        category: "tasks",
        icon: "clickup",
        tint: "#7b68ee",
        subscription: "ClickUp",
    },

    // chat
    {
        name: "Slack",
        label: "Slack",
        category: "chat",
        icon: "slack",
        tint: "#4a154b",
        subscription: "Slack",
    },
    {
        name: "Teams",
        label: "Teams",
        category: "chat",
        icon: "teams",
        tint: "#5059c9",
        subscription: "Microsoft 365",
    },
    {
        name: "Discord",
        label: "Discord",
        category: "chat",
        icon: "discord",
        tint: "#5865f2",
        subscription: "Discord",
    },
    {
        name: "Google Chat",
        label: "Chat",
        category: "chat",
        icon: "googlechat",
        tint: "#00ac47",
        subscription: "Google Workspace",
    },
    {
        name: "WhatsApp",
        label: "WhatsApp",
        category: "chat",
        icon: "whatsapp",
        tint: "#25d366",
        subscription: "WhatsApp",
    },

    // calendar
    {
        name: "Calendly",
        label: "Calendly",
        category: "calendar",
        icon: "calendly",
        tint: "#006bff",
        subscription: "Calendly",
    },
    {
        name: "Cal.com",
        label: "Cal.com",
        category: "calendar",
        icon: "caldotcom",
        tint: "#292929",
        subscription: "Cal.com",
    },
    {
        name: "Google Calendar",
        label: "Calendar",
        category: "calendar",
        icon: "googlecalendar",
        tint: "#4285f4",
        subscription: "Google Workspace",
    },
    {
        name: "Outlook Calendar",
        label: "Outlook",
        category: "calendar",
        icon: "outlook",
        tint: "#0078d4",
        subscription: "Microsoft 365",
    },

    // mail
    {
        name: "Gmail",
        label: "Gmail",
        category: "mail",
        icon: "gmail",
        tint: "#ea4335",
        subscription: "Google Workspace",
    },
    {
        name: "Outlook",
        label: "Outlook",
        category: "mail",
        icon: "outlook",
        tint: "#0078d4",
        subscription: "Microsoft 365",
    },
    {
        name: "Superhuman",
        label: "Superhuman",
        category: "mail",
        icon: "superhuman",
        tint: "#3d1832",
        subscription: "Superhuman",
    },
    {
        name: "Thunderbird",
        label: "Thunderbird",
        category: "mail",
        icon: "thunderbird",
        tint: "#0a84ff",
        subscription: "Thunderbird",
    },

    // tables
    {
        name: "Airtable",
        label: "Airtable",
        category: "tables",
        icon: "airtable",
        tint: "#18bfff",
        subscription: "Airtable",
    },
    {
        name: "Google Sheets",
        label: "Sheets",
        category: "tables",
        icon: "googlesheets",
        tint: "#34a853",
        subscription: "Google Workspace",
    },
    {
        name: "Excel",
        label: "Excel",
        category: "tables",
        icon: "excel",
        tint: "#107c41",
        subscription: "Microsoft 365",
    },
    {
        name: "Coda",
        label: "Coda",
        category: "tables",
        icon: "coda",
        tint: "#f46a54",
        subscription: "Coda",
    },
    {
        name: "Notion",
        label: "Notion",
        category: "tables",
        icon: "notion",
        tint: "#191919",
        subscription: "Notion",
    },

    // canvas
    {
        name: "FigJam",
        label: "FigJam",
        category: "canvas",
        icon: "figma",
        tint: "#a259ff",
        subscription: "FigJam",
    },
    {
        name: "Miro",
        label: "Miro",
        category: "canvas",
        icon: "miro",
        tint: "#050038",
        subscription: "Miro",
    },
    {
        name: "tldraw",
        label: "tldraw",
        category: "canvas",
        icon: "tldraw",
        tint: "#1d1d1d",
        subscription: "tldraw",
    },
    {
        name: "Lucid",
        label: "Lucid",
        category: "canvas",
        icon: "lucid",
        tint: "#282c33",
        subscription: "Lucid",
    },
    {
        name: "Excalidraw",
        label: "Excalidraw",
        category: "canvas",
        icon: "excalidraw",
        tint: "#6965db",
        subscription: "Excalidraw",
    },

    // workflows
    {
        name: "Zapier",
        label: "Zapier",
        category: "workflows",
        icon: "zapier",
        tint: "#ff4f00",
        subscription: "Zapier",
    },
    {
        name: "Make",
        label: "Make",
        category: "workflows",
        icon: "make",
        tint: "#6d00cc",
        subscription: "Make",
    },
    {
        name: "n8n",
        label: "n8n",
        category: "workflows",
        icon: "n8n",
        tint: "#ea4b71",
        subscription: "n8n",
    },
    {
        name: "Power Automate",
        label: "Power Automate",
        category: "workflows",
        icon: "powerautomate",
        tint: "#0066ff",
        subscription: "Microsoft 365",
    },
    {
        name: "IFTTT",
        label: "IFTTT",
        category: "workflows",
        icon: "ifttt",
        tint: "#000000",
        subscription: "IFTTT",
    },
];

/** Return a tool's first entry by its name, the job it is rented for first. */
export function toolOf(name: string): Tool {
    return present(
        tools.find((tool) => tool.name === name),
        `tool ${name}`,
    );
}
