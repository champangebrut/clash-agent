import type { Bot } from "grammy";
import type { DraftStore } from "./store.js";
import type { NotionClient, NotionTaskSummary } from "./notion.js";
import { config } from "./config.js";

const DIGEST_CHAT_KEY = "digest_chat_id";
const TG_MAX_LENGTH = 4000;

function todayDate(): string {
  const now = new Date();
  const year = now.getFullYear();
  const month = `${now.getMonth() + 1}`.padStart(2, "0");
  const day = `${now.getDate()}`.padStart(2, "0");
  return `${year}-${month}-${day}`;
}

function escapeHtml(text: string): string {
  return text.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
}

export function getDigestChatId(store: DraftStore): number | null {
  const saved = store.getSetting(DIGEST_CHAT_KEY);
  if (saved) return Number(saved);
  return config.digestChatId;
}

export function enableDigest(store: DraftStore, chatId: number): void {
  store.setSetting(DIGEST_CHAT_KEY, String(chatId));
}

export function disableDigest(store: DraftStore): void {
  store.deleteSetting(DIGEST_CHAT_KEY);
}

type TaskSnap = { id: string; title: string; status: string | null; assignee: string | null; dueDate: string | null };

type DigestDiff = {
  added: NotionTaskSummary[];
  completed: Array<{ title: string; assignee: string | null }>;
  changed: Array<{ title: string; changes: string[] }>;
  removed: Array<{ title: string }>;
};

const DONE_STATUSES = ["done", "готово", "завершено", "completed", "closed", "archived"];

function isDone(status: string | null): boolean {
  if (!status) return false;
  return DONE_STATUSES.includes(status.toLowerCase());
}

function diffSnapshots(prev: TaskSnap[], current: NotionTaskSummary[]): DigestDiff {
  const prevMap = new Map(prev.map((t) => [t.id, t]));
  const currMap = new Map(current.map((t) => [t.id, t]));

  const added: NotionTaskSummary[] = [];
  const completed: DigestDiff["completed"] = [];
  const changed: DigestDiff["changed"] = [];
  const removed: DigestDiff["removed"] = [];

  for (const task of current) {
    const old = prevMap.get(task.id);
    if (!old) {
      added.push(task);
      continue;
    }

    if (!isDone(old.status) && isDone(task.status)) {
      completed.push({ title: task.title, assignee: task.assignee });
      continue;
    }

    const changes: string[] = [];
    if (old.title !== task.title) {
      changes.push(`название: ${old.title} → ${task.title}`);
    }
    if (old.status !== task.status) {
      changes.push(`статус: ${old.status || "—"} → ${task.status || "—"}`);
    }
    if (old.assignee !== task.assignee) {
      changes.push(`ответственный: ${old.assignee || "—"} → ${task.assignee || "—"}`);
    }
    if (old.dueDate !== task.dueDate) {
      changes.push(`дедлайн: ${old.dueDate || "—"} → ${task.dueDate || "—"}`);
    }

    if (changes.length > 0) {
      changed.push({ title: task.title, changes });
    }
  }

  for (const old of prev) {
    if (!currMap.has(old.id)) {
      removed.push({ title: old.title });
    }
  }

  return { added, completed, changed, removed };
}

function splitIntoMessages(header: string, sections: string[]): string[] {
  const messages: string[] = [];
  let current = header;

  for (const section of sections) {
    if (current.length + section.length + 2 > TG_MAX_LENGTH) {
      if (current.length > 0) messages.push(current);
      current = section;
    } else {
      current += (current.length > 0 ? "\n\n" : "") + section;
    }
  }

  if (current.length > 0) messages.push(current);
  return messages;
}

function formatDiff(diff: DigestDiff): string[] | null {
  const sections: string[] = [];

  if (diff.added.length > 0) {
    const lines = diff.added.map((t) => {
      const who = t.assignee || "—";
      const due = t.dueDate ? `, ${escapeHtml(t.dueDate)}` : "";
      return `  • <b>${escapeHtml(t.title)}</b> → ${escapeHtml(who)}${due}`;
    });
    sections.push(`✨ <b>новые (${diff.added.length})</b>\n${lines.join("\n")}`);
  }

  if (diff.completed.length > 0) {
    const lines = diff.completed.map((t) => `  • ${escapeHtml(t.title)}`);
    sections.push(`✅ <b>завершены (${diff.completed.length})</b>\n${lines.join("\n")}`);
  }

  if (diff.changed.length > 0) {
    const lines = diff.changed.map((t) => {
      const details = t.changes.map((c) => escapeHtml(c)).join("; ");
      return `  • <b>${escapeHtml(t.title)}</b> — ${details}`;
    });
    sections.push(`🔄 <b>изменены (${diff.changed.length})</b>\n${lines.join("\n")}`);
  }

  if (diff.removed.length > 0) {
    const lines = diff.removed.map((t) => `  • ${escapeHtml(t.title)}`);
    sections.push(`🗑 <b>удалены (${diff.removed.length})</b>\n${lines.join("\n")}`);
  }

  if (sections.length === 0) return null;

  const total = diff.added.length + diff.completed.length + diff.changed.length + diff.removed.length;
  const header = `📋 <b>notion за сегодня — ${total} изменений</b>`;
  return splitIntoMessages(header, sections);
}

export async function buildDigestMessages(store: DraftStore, notion: NotionClient): Promise<string[] | null> {
  const today = todayDate();
  const current = await notion.listAllTasks();

  const lastDate = store.getLastSnapshotDate();
  if (!lastDate) {
    store.saveSnapshot(today, current);
    return [`📋 <b>снапшот сохранён — ${current.length} задач в notion</b>\nсо следующего раза покажу все изменения`];
  }

  const prev = store.getSnapshot(lastDate);
  const diff = diffSnapshots(prev, current);
  store.saveSnapshot(today, current);
  return formatDiff(diff);
}

export async function sendDigest(bot: Bot, store: DraftStore, notion: NotionClient, chatId: number): Promise<boolean> {
  const messages = await buildDigestMessages(store, notion);
  if (!messages) return false;
  for (const text of messages) {
    await bot.api.sendMessage(chatId, text, { parse_mode: "HTML" });
  }
  return true;
}

export function startDigestScheduler(bot: Bot, store: DraftStore, notion: NotionClient): void {
  let lastSentDate = "";

  setInterval(() => {
    const now = new Date();
    if (now.getHours() !== config.digestHour) return;

    const chatId = getDigestChatId(store);
    if (!chatId) return;

    const today = now.toISOString().slice(0, 10);
    if (lastSentDate === today) return;
    lastSentDate = today;

    sendDigest(bot, store, notion, chatId).catch((err) => {
      console.error("Digest send failed:", err);
    });
  }, 60_000);
}
