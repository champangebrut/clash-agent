import dotenv from "dotenv";
import path from "node:path";
import type { TeamMember } from "./types.js";

dotenv.config();

function required(name: string): string {
  const value = process.env[name]?.trim();
  if (!value) {
    throw new Error(`Missing required environment variable: ${name}`);
  }
  return value;
}

function optional(name: string): string | null {
  const value = process.env[name]?.trim();
  return value ? value : null;
}

function csvNumbers(name: string): number[] {
  const raw = optional(name);
  if (!raw) return [];
  return raw
    .split(",")
    .map((part) => Number(part.trim()))
    .filter((part) => Number.isFinite(part));
}

function parseTeamMembers(name: string): TeamMember[] {
  const raw = optional(name);
  if (!raw) return [];
  return raw.split(",").map((entry) => {
    const parts = entry.split(":").map((s) => s.trim());
    return {
      name: parts[0] || "?",
      telegramUserId: parts[1] ? Number(parts[1]) || null : null,
      notionUserId: parts[2] || null,
    };
  }).filter((m) => m.name !== "?");
}

export const config = {
  telegramBotToken: required("TELEGRAM_BOT_TOKEN"),
  sqlitePath: path.resolve(process.cwd(), process.env.SQLITE_PATH?.trim() || "./data/clash.db"),
  snoozeHours: Math.max(1, Number(process.env.SNOOZE_HOURS || 24)),
  allowedTelegramUserIds: csvNumbers("ALLOWED_TELEGRAM_USER_IDS"),
  teamMembers: parseTeamMembers("TEAM_MEMBERS"),
  digestChatId: optional("DIGEST_CHAT_ID") ? Number(optional("DIGEST_CHAT_ID")) : null,
  digestHour: Math.max(0, Math.min(23, Number(process.env.DIGEST_HOUR || 21))),
  notion: {
    token: optional("NOTION_TOKEN"),
    databaseId: optional("NOTION_DATABASE_ID"),
    version: process.env.NOTION_VERSION?.trim() || "2022-06-28",
    titleProperty: process.env.NOTION_TITLE_PROPERTY?.trim() || "Name",
    assigneeProperty: optional("NOTION_ASSIGNEE_PROPERTY"),
    statusProperty: optional("NOTION_STATUS_PROPERTY"),
    dueDateProperty: optional("NOTION_DUE_DATE_PROPERTY"),
    rawContextProperty: optional("NOTION_RAW_CONTEXT_PROPERTY"),
    defaultStatus: optional("NOTION_DEFAULT_STATUS"),
    defaultAssigneeId: optional("NOTION_DEFAULT_ASSIGNEE_ID"),
    projectDatabaseId: optional("NOTION_PROJECT_DATABASE_ID"),
    projectProperty: process.env.NOTION_PROJECT_PROPERTY?.trim() || "Project",
  },
};

export function isNotionConfigured(): boolean {
  return Boolean(config.notion.token && config.notion.databaseId);
}
