import type { IconName } from "@destack/icon";
import { BRAND_COLORS } from "@destack/icon/icons";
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
    /** The tool's mark. */
    icon: IconName;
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
        icon: "fill/brand-notion",
        tint: BRAND_COLORS["brand-notion"],
        subscription: "Notion",
    },
    {
        name: "Google Docs",
        label: "Docs",
        category: "documents",
        icon: "fill/brand-googledocs",
        tint: BRAND_COLORS["brand-googledocs"],
        subscription: "Google Workspace",
    },
    {
        name: "Confluence",
        label: "Confluence",
        category: "documents",
        icon: "fill/brand-confluence",
        tint: BRAND_COLORS["brand-confluence"],
        subscription: "Confluence",
    },
    {
        name: "Obsidian",
        label: "Obsidian",
        category: "documents",
        icon: "fill/brand-obsidian",
        tint: BRAND_COLORS["brand-obsidian"],
        subscription: "Obsidian",
    },
    {
        name: "Word",
        label: "Word",
        category: "documents",
        icon: "fill/brand-microsoftword",
        tint: BRAND_COLORS["brand-microsoftword"],
        subscription: "Microsoft 365",
    },

    // tasks
    {
        name: "Linear",
        label: "Linear",
        category: "tasks",
        icon: "fill/brand-linear",
        tint: BRAND_COLORS["brand-linear"],
        subscription: "Linear",
    },
    {
        name: "Jira",
        label: "Jira",
        category: "tasks",
        icon: "fill/brand-jira",
        tint: BRAND_COLORS["brand-jira"],
        subscription: "Jira",
    },
    {
        name: "Asana",
        label: "Asana",
        category: "tasks",
        icon: "fill/brand-asana",
        tint: BRAND_COLORS["brand-asana"],
        subscription: "Asana",
    },
    {
        name: "Trello",
        label: "Trello",
        category: "tasks",
        icon: "fill/brand-trello",
        tint: BRAND_COLORS["brand-trello"],
        subscription: "Trello",
    },
    {
        name: "ClickUp",
        label: "ClickUp",
        category: "tasks",
        icon: "fill/brand-clickup",
        tint: BRAND_COLORS["brand-clickup"],
        subscription: "ClickUp",
    },

    // chat
    {
        name: "Slack",
        label: "Slack",
        category: "chat",
        icon: "fill/brand-slack",
        tint: BRAND_COLORS["brand-slack"],
        subscription: "Slack",
    },
    {
        name: "Teams",
        label: "Teams",
        category: "chat",
        icon: "fill/brand-microsoftteams",
        tint: BRAND_COLORS["brand-microsoftteams"],
        subscription: "Microsoft 365",
    },
    {
        name: "Discord",
        label: "Discord",
        category: "chat",
        icon: "fill/brand-discord",
        tint: BRAND_COLORS["brand-discord"],
        subscription: "Discord",
    },
    {
        name: "Google Chat",
        label: "Chat",
        category: "chat",
        icon: "fill/brand-googlechat",
        tint: BRAND_COLORS["brand-googlechat"],
        subscription: "Google Workspace",
    },
    {
        name: "WhatsApp",
        label: "WhatsApp",
        category: "chat",
        icon: "fill/brand-whatsapp",
        tint: BRAND_COLORS["brand-whatsapp"],
        subscription: "WhatsApp",
    },

    // calendar
    {
        name: "Calendly",
        label: "Calendly",
        category: "calendar",
        icon: "fill/brand-calendly",
        tint: BRAND_COLORS["brand-calendly"],
        subscription: "Calendly",
    },
    {
        name: "Cal.com",
        label: "Cal.com",
        category: "calendar",
        icon: "fill/brand-caldotcom",
        tint: BRAND_COLORS["brand-caldotcom"],
        subscription: "Cal.com",
    },
    {
        name: "Google Calendar",
        label: "Calendar",
        category: "calendar",
        icon: "fill/brand-googlecalendar",
        tint: BRAND_COLORS["brand-googlecalendar"],
        subscription: "Google Workspace",
    },
    {
        name: "Outlook Calendar",
        label: "Outlook",
        category: "calendar",
        icon: "fill/brand-microsoftoutlook",
        tint: BRAND_COLORS["brand-microsoftoutlook"],
        subscription: "Microsoft 365",
    },

    // mail
    {
        name: "Gmail",
        label: "Gmail",
        category: "mail",
        icon: "fill/brand-gmail",
        tint: BRAND_COLORS["brand-gmail"],
        subscription: "Google Workspace",
    },
    {
        name: "Outlook",
        label: "Outlook",
        category: "mail",
        icon: "fill/brand-microsoftoutlook",
        tint: BRAND_COLORS["brand-microsoftoutlook"],
        subscription: "Microsoft 365",
    },
    {
        name: "Superhuman",
        label: "Superhuman",
        category: "mail",
        icon: "fill/brand-superhuman",
        tint: BRAND_COLORS["brand-superhuman"],
        subscription: "Superhuman",
    },
    {
        name: "Thunderbird",
        label: "Thunderbird",
        category: "mail",
        icon: "fill/brand-thunderbird",
        tint: BRAND_COLORS["brand-thunderbird"],
        subscription: "Thunderbird",
    },

    // tables
    {
        name: "Airtable",
        label: "Airtable",
        category: "tables",
        icon: "fill/brand-airtable",
        tint: BRAND_COLORS["brand-airtable"],
        subscription: "Airtable",
    },
    {
        name: "Google Sheets",
        label: "Sheets",
        category: "tables",
        icon: "fill/brand-googlesheets",
        tint: BRAND_COLORS["brand-googlesheets"],
        subscription: "Google Workspace",
    },
    {
        name: "Excel",
        label: "Excel",
        category: "tables",
        icon: "fill/brand-microsoftexcel",
        tint: BRAND_COLORS["brand-microsoftexcel"],
        subscription: "Microsoft 365",
    },
    {
        name: "Coda",
        label: "Coda",
        category: "tables",
        icon: "fill/brand-coda",
        tint: BRAND_COLORS["brand-coda"],
        subscription: "Coda",
    },
    {
        name: "Notion",
        label: "Notion",
        category: "tables",
        icon: "fill/brand-notion",
        tint: BRAND_COLORS["brand-notion"],
        subscription: "Notion",
    },

    // canvas
    {
        name: "FigJam",
        label: "FigJam",
        category: "canvas",
        icon: "fill/brand-figma",
        tint: BRAND_COLORS["brand-figma"],
        subscription: "FigJam",
    },
    {
        name: "Miro",
        label: "Miro",
        category: "canvas",
        icon: "fill/brand-miro",
        tint: BRAND_COLORS["brand-miro"],
        subscription: "Miro",
    },
    {
        name: "tldraw",
        label: "tldraw",
        category: "canvas",
        icon: "fill/brand-tldraw",
        tint: BRAND_COLORS["brand-tldraw"],
        subscription: "tldraw",
    },
    {
        name: "Lucid",
        label: "Lucid",
        category: "canvas",
        icon: "fill/brand-lucid",
        tint: BRAND_COLORS["brand-lucid"],
        subscription: "Lucid",
    },
    {
        name: "Excalidraw",
        label: "Excalidraw",
        category: "canvas",
        icon: "fill/brand-excalidraw",
        tint: BRAND_COLORS["brand-excalidraw"],
        subscription: "Excalidraw",
    },

    // workflows
    {
        name: "Zapier",
        label: "Zapier",
        category: "workflows",
        icon: "fill/brand-zapier",
        tint: BRAND_COLORS["brand-zapier"],
        subscription: "Zapier",
    },
    {
        name: "Make",
        label: "Make",
        category: "workflows",
        icon: "fill/brand-make",
        tint: BRAND_COLORS["brand-make"],
        subscription: "Make",
    },
    {
        name: "n8n",
        label: "n8n",
        category: "workflows",
        icon: "fill/brand-n8n",
        tint: BRAND_COLORS["brand-n8n"],
        subscription: "n8n",
    },
    {
        name: "Power Automate",
        label: "Power Automate",
        category: "workflows",
        icon: "fill/brand-microsoftpowerautomate",
        tint: BRAND_COLORS["brand-microsoftpowerautomate"],
        subscription: "Microsoft 365",
    },
    {
        name: "IFTTT",
        label: "IFTTT",
        category: "workflows",
        icon: "fill/brand-ifttt",
        tint: BRAND_COLORS["brand-ifttt"],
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
