import type { IconName } from "@destack/icon";
import { LOGO_COLORS } from "@destack/icon/icons";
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
        icon: "logo/notion",
        tint: LOGO_COLORS["logo/notion"],
        subscription: "Notion",
    },
    {
        name: "Google Docs",
        label: "Docs",
        category: "documents",
        icon: "logo/googledocs",
        tint: LOGO_COLORS["logo/googledocs"],
        subscription: "Google Workspace",
    },
    {
        name: "Confluence",
        label: "Confluence",
        category: "documents",
        icon: "logo/confluence",
        tint: LOGO_COLORS["logo/confluence"],
        subscription: "Confluence",
    },
    {
        name: "Obsidian",
        label: "Obsidian",
        category: "documents",
        icon: "logo/obsidian",
        tint: LOGO_COLORS["logo/obsidian"],
        subscription: "Obsidian",
    },
    {
        name: "Word",
        label: "Word",
        category: "documents",
        icon: "logo/microsoftword",
        tint: LOGO_COLORS["logo/microsoftword"],
        subscription: "Microsoft 365",
    },

    // tasks
    {
        name: "Linear",
        label: "Linear",
        category: "tasks",
        icon: "logo/linear",
        tint: LOGO_COLORS["logo/linear"],
        subscription: "Linear",
    },
    {
        name: "Jira",
        label: "Jira",
        category: "tasks",
        icon: "logo/jira",
        tint: LOGO_COLORS["logo/jira"],
        subscription: "Jira",
    },
    {
        name: "Asana",
        label: "Asana",
        category: "tasks",
        icon: "logo/asana",
        tint: LOGO_COLORS["logo/asana"],
        subscription: "Asana",
    },
    {
        name: "Trello",
        label: "Trello",
        category: "tasks",
        icon: "logo/trello",
        tint: LOGO_COLORS["logo/trello"],
        subscription: "Trello",
    },
    {
        name: "ClickUp",
        label: "ClickUp",
        category: "tasks",
        icon: "logo/clickup",
        tint: LOGO_COLORS["logo/clickup"],
        subscription: "ClickUp",
    },

    // chat
    {
        name: "Slack",
        label: "Slack",
        category: "chat",
        icon: "logo/slack",
        tint: LOGO_COLORS["logo/slack"],
        subscription: "Slack",
    },
    {
        name: "Teams",
        label: "Teams",
        category: "chat",
        icon: "logo/microsoftteams",
        tint: LOGO_COLORS["logo/microsoftteams"],
        subscription: "Microsoft 365",
    },
    {
        name: "Discord",
        label: "Discord",
        category: "chat",
        icon: "logo/discord",
        tint: LOGO_COLORS["logo/discord"],
        subscription: "Discord",
    },
    {
        name: "Google Chat",
        label: "Chat",
        category: "chat",
        icon: "logo/googlechat",
        tint: LOGO_COLORS["logo/googlechat"],
        subscription: "Google Workspace",
    },
    {
        name: "WhatsApp",
        label: "WhatsApp",
        category: "chat",
        icon: "logo/whatsapp",
        tint: LOGO_COLORS["logo/whatsapp"],
        subscription: "WhatsApp",
    },

    // calendar
    {
        name: "Calendly",
        label: "Calendly",
        category: "calendar",
        icon: "logo/calendly",
        tint: LOGO_COLORS["logo/calendly"],
        subscription: "Calendly",
    },
    {
        name: "Cal.com",
        label: "Cal.com",
        category: "calendar",
        icon: "logo/caldotcom",
        tint: LOGO_COLORS["logo/caldotcom"],
        subscription: "Cal.com",
    },
    {
        name: "Google Calendar",
        label: "Calendar",
        category: "calendar",
        icon: "logo/googlecalendar",
        tint: LOGO_COLORS["logo/googlecalendar"],
        subscription: "Google Workspace",
    },
    {
        name: "Outlook Calendar",
        label: "Outlook",
        category: "calendar",
        icon: "logo/microsoftoutlook",
        tint: LOGO_COLORS["logo/microsoftoutlook"],
        subscription: "Microsoft 365",
    },

    // mail
    {
        name: "Gmail",
        label: "Gmail",
        category: "mail",
        icon: "logo/gmail",
        tint: LOGO_COLORS["logo/gmail"],
        subscription: "Google Workspace",
    },
    {
        name: "Outlook",
        label: "Outlook",
        category: "mail",
        icon: "logo/microsoftoutlook",
        tint: LOGO_COLORS["logo/microsoftoutlook"],
        subscription: "Microsoft 365",
    },
    {
        name: "Superhuman",
        label: "Superhuman",
        category: "mail",
        icon: "logo/superhuman",
        tint: LOGO_COLORS["logo/superhuman"],
        subscription: "Superhuman",
    },
    {
        name: "Thunderbird",
        label: "Thunderbird",
        category: "mail",
        icon: "logo/thunderbird",
        tint: LOGO_COLORS["logo/thunderbird"],
        subscription: "Thunderbird",
    },

    // tables
    {
        name: "Airtable",
        label: "Airtable",
        category: "tables",
        icon: "logo/airtable",
        tint: LOGO_COLORS["logo/airtable"],
        subscription: "Airtable",
    },
    {
        name: "Google Sheets",
        label: "Sheets",
        category: "tables",
        icon: "logo/googlesheets",
        tint: LOGO_COLORS["logo/googlesheets"],
        subscription: "Google Workspace",
    },
    {
        name: "Excel",
        label: "Excel",
        category: "tables",
        icon: "logo/microsoftexcel",
        tint: LOGO_COLORS["logo/microsoftexcel"],
        subscription: "Microsoft 365",
    },
    {
        name: "Coda",
        label: "Coda",
        category: "tables",
        icon: "logo/coda",
        tint: LOGO_COLORS["logo/coda"],
        subscription: "Coda",
    },
    {
        name: "Notion",
        label: "Notion",
        category: "tables",
        icon: "logo/notion",
        tint: LOGO_COLORS["logo/notion"],
        subscription: "Notion",
    },

    // canvas
    {
        name: "FigJam",
        label: "FigJam",
        category: "canvas",
        icon: "logo/figma",
        tint: LOGO_COLORS["logo/figma"],
        subscription: "FigJam",
    },
    {
        name: "Miro",
        label: "Miro",
        category: "canvas",
        icon: "logo/miro",
        tint: LOGO_COLORS["logo/miro"],
        subscription: "Miro",
    },
    {
        name: "tldraw",
        label: "tldraw",
        category: "canvas",
        icon: "logo/tldraw",
        tint: LOGO_COLORS["logo/tldraw"],
        subscription: "tldraw",
    },
    {
        name: "Lucid",
        label: "Lucid",
        category: "canvas",
        icon: "logo/lucid",
        tint: LOGO_COLORS["logo/lucid"],
        subscription: "Lucid",
    },
    {
        name: "Excalidraw",
        label: "Excalidraw",
        category: "canvas",
        icon: "logo/excalidraw",
        tint: LOGO_COLORS["logo/excalidraw"],
        subscription: "Excalidraw",
    },

    // workflows
    {
        name: "Zapier",
        label: "Zapier",
        category: "workflows",
        icon: "logo/zapier",
        tint: LOGO_COLORS["logo/zapier"],
        subscription: "Zapier",
    },
    {
        name: "Make",
        label: "Make",
        category: "workflows",
        icon: "logo/make",
        tint: LOGO_COLORS["logo/make"],
        subscription: "Make",
    },
    {
        name: "n8n",
        label: "n8n",
        category: "workflows",
        icon: "logo/n8n",
        tint: LOGO_COLORS["logo/n8n"],
        subscription: "n8n",
    },
    {
        name: "Power Automate",
        label: "Power Automate",
        category: "workflows",
        icon: "brand-microsoftpowerautomate",
        tint: "#0066FF",
        subscription: "Microsoft 365",
    },
    {
        name: "IFTTT",
        label: "IFTTT",
        category: "workflows",
        icon: "logo/ifttt",
        tint: LOGO_COLORS["logo/ifttt"],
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
