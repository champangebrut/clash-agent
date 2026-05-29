import fs from "node:fs";
import path from "node:path";
import Database from "better-sqlite3";
import type { DraftItem, DraftStatus, InboundDraft } from "./types.js";

function nowIso(): string {
  return new Date().toISOString();
}

function mapRow(row: Record<string, unknown>): DraftItem {
  return {
    id: Number(row.id),
    telegramChatId: Number(row.telegram_chat_id),
    telegramMessageId: Number(row.telegram_message_id),
    telegramUserId: row.telegram_user_id == null ? null : Number(row.telegram_user_id),
    sourcePerson: String(row.source_person) as DraftItem["sourcePerson"],
    messageType: String(row.message_type) as DraftItem["messageType"],
    rawText: String(row.raw_text || ""),
    captionText: String(row.caption_text || ""),
    attachmentRefs: JSON.parse(String(row.attachment_refs || "[]")) as string[],
    suggestedTitle: String(row.suggested_title || ""),
    suggestedBody: String(row.suggested_body || ""),
    suggestedAssignee: row.suggested_assignee ? String(row.suggested_assignee) : null,
    selectedAssigneeId: row.selected_assignee_id ? String(row.selected_assignee_id) : null,
    selectedAssigneeLabel: row.selected_assignee_label ? String(row.selected_assignee_label) : null,
    suggestedDueDate: row.suggested_due_date ? String(row.suggested_due_date) : null,
    suggestedDueDateLabel: row.suggested_due_date_label ? String(row.suggested_due_date_label) : null,
    selectedProjectId: row.selected_project_id ? String(row.selected_project_id) : null,
    selectedProjectName: row.selected_project_name ? String(row.selected_project_name) : null,
    status: String(row.status) as DraftStatus,
    confidence: Number(row.confidence || 0),
    snoozeUntil: row.snooze_until ? String(row.snooze_until) : null,
    notionPageId: row.notion_page_id ? String(row.notion_page_id) : null,
    botPromptMessageId: row.bot_prompt_message_id != null ? Number(row.bot_prompt_message_id) : null,
    botPromptKind: row.bot_prompt_kind ? String(row.bot_prompt_kind) : null,
    cardMessageId: row.card_message_id != null ? Number(row.card_message_id) : null,
    createdAt: String(row.created_at),
    updatedAt: String(row.updated_at),
  };
}

export class DraftStore {
  private readonly db: Database.Database;

  constructor(dbPath: string) {
    fs.mkdirSync(path.dirname(dbPath), { recursive: true });
    this.db = new Database(dbPath);
    this.db.pragma("journal_mode = WAL");
    this.init();
  }

  private init(): void {
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS settings (
        key TEXT PRIMARY KEY,
        value TEXT NOT NULL
      );
    `);

    this.db.exec(`
      CREATE TABLE IF NOT EXISTS notion_snapshots (
        notion_page_id TEXT NOT NULL,
        title TEXT NOT NULL DEFAULT '',
        status TEXT,
        assignee TEXT,
        due_date TEXT,
        snapshot_date TEXT NOT NULL,
        PRIMARY KEY (notion_page_id, snapshot_date)
      );
      CREATE INDEX IF NOT EXISTS idx_snapshot_date
        ON notion_snapshots (snapshot_date);
    `);

    this.db.exec(`
      CREATE TABLE IF NOT EXISTS project_usage (
        project_id TEXT PRIMARY KEY,
        use_count INTEGER NOT NULL DEFAULT 0
      );
    `);

    this.db.exec(`
      CREATE TABLE IF NOT EXISTS project_usage_per_user (
        telegram_user_id INTEGER NOT NULL,
        project_id TEXT NOT NULL,
        use_count INTEGER NOT NULL DEFAULT 0,
        PRIMARY KEY (telegram_user_id, project_id)
      );
    `);

    this.db.exec(`
      CREATE TABLE IF NOT EXISTS draft_items (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        telegram_chat_id INTEGER NOT NULL,
        telegram_message_id INTEGER NOT NULL,
        telegram_user_id INTEGER,
        source_person TEXT NOT NULL,
        message_type TEXT NOT NULL,
        raw_text TEXT NOT NULL DEFAULT '',
        caption_text TEXT NOT NULL DEFAULT '',
        attachment_refs TEXT NOT NULL DEFAULT '[]',
        suggested_title TEXT NOT NULL,
        suggested_body TEXT NOT NULL DEFAULT '',
        suggested_assignee TEXT,
        selected_assignee_id TEXT,
        selected_assignee_label TEXT,
        suggested_due_date TEXT,
        suggested_due_date_label TEXT,
        selected_project_id TEXT,
        selected_project_name TEXT,
        status TEXT NOT NULL DEFAULT 'new',
        confidence REAL NOT NULL DEFAULT 0,
        snooze_until TEXT,
        notion_page_id TEXT,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );
      CREATE UNIQUE INDEX IF NOT EXISTS idx_draft_message_key
        ON draft_items (telegram_chat_id, telegram_message_id);
      CREATE INDEX IF NOT EXISTS idx_draft_status
        ON draft_items (status, snooze_until, created_at);
    `);

    const cols = (this.db.prepare(`PRAGMA table_info(draft_items)`).all() as Array<{ name: string }>).map((c) => c.name);
    if (!cols.includes("bot_prompt_message_id")) {
      this.db.exec(`ALTER TABLE draft_items ADD COLUMN bot_prompt_message_id INTEGER`);
    }
    if (!cols.includes("bot_prompt_kind")) {
      this.db.exec(`ALTER TABLE draft_items ADD COLUMN bot_prompt_kind TEXT`);
    }
    if (!cols.includes("card_message_id")) {
      this.db.exec(`ALTER TABLE draft_items ADD COLUMN card_message_id INTEGER`);
    }
    if (!cols.includes("suggested_assignee")) {
      this.db.exec(`ALTER TABLE draft_items ADD COLUMN suggested_assignee TEXT`);
    }
    if (!cols.includes("selected_assignee_id")) {
      this.db.exec(`ALTER TABLE draft_items ADD COLUMN selected_assignee_id TEXT`);
    }
    if (!cols.includes("selected_assignee_label")) {
      this.db.exec(`ALTER TABLE draft_items ADD COLUMN selected_assignee_label TEXT`);
    }
    if (!cols.includes("suggested_due_date")) {
      this.db.exec(`ALTER TABLE draft_items ADD COLUMN suggested_due_date TEXT`);
    }
    if (!cols.includes("suggested_due_date_label")) {
      this.db.exec(`ALTER TABLE draft_items ADD COLUMN suggested_due_date_label TEXT`);
    }
    if (!cols.includes("selected_project_id")) {
      this.db.exec(`ALTER TABLE draft_items ADD COLUMN selected_project_id TEXT`);
    }
    if (!cols.includes("selected_project_name")) {
      this.db.exec(`ALTER TABLE draft_items ADD COLUMN selected_project_name TEXT`);
    }

    this.db.exec(`
      CREATE UNIQUE INDEX IF NOT EXISTS idx_bot_prompt_message_id
        ON draft_items (telegram_chat_id, bot_prompt_message_id)
        WHERE bot_prompt_message_id IS NOT NULL;
    `);
  }

  upsertDraft(input: InboundDraft): DraftItem {
    const existing = this.findByMessageKey(input.telegramChatId, input.telegramMessageId);
    if (existing) {
      return existing;
    }

    const timestamp = nowIso();
    const stmt = this.db.prepare(`
      INSERT INTO draft_items (
        telegram_chat_id,
        telegram_message_id,
        telegram_user_id,
        source_person,
        message_type,
        raw_text,
        caption_text,
        attachment_refs,
        suggested_title,
        suggested_body,
        suggested_assignee,
        selected_assignee_id,
        selected_assignee_label,
        suggested_due_date,
        suggested_due_date_label,
        selected_project_id,
        selected_project_name,
        status,
        confidence,
        created_at,
        updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'new', ?, ?, ?)
    `);

    const result = stmt.run(
      input.telegramChatId,
      input.telegramMessageId,
      input.telegramUserId,
      input.sourcePerson,
      input.messageType,
      input.rawText,
      input.captionText,
      JSON.stringify(input.attachmentRefs),
      input.suggestedTitle,
      input.suggestedBody,
      input.suggestedAssignee,
      input.selectedAssigneeId,
      input.selectedAssigneeLabel,
      input.suggestedDueDate,
      input.suggestedDueDateLabel,
      input.selectedProjectId,
      input.selectedProjectName,
      input.confidence,
      timestamp,
      timestamp,
    );

    return this.getDraft(Number(result.lastInsertRowid));
  }

  findByMessageKey(chatId: number, messageId: number): DraftItem | null {
    const row = this.db
      .prepare(`SELECT * FROM draft_items WHERE telegram_chat_id = ? AND telegram_message_id = ?`)
      .get(chatId, messageId) as Record<string, unknown> | undefined;

    return row ? mapRow(row) : null;
  }

  getDraft(id: number): DraftItem {
    const row = this.db.prepare(`SELECT * FROM draft_items WHERE id = ?`).get(id) as Record<string, unknown> | undefined;
    if (!row) {
      throw new Error(`Draft ${id} not found`);
    }
    return mapRow(row);
  }

  markConfirmed(id: number, notionPageId: string): DraftItem {
    this.db
      .prepare(`UPDATE draft_items SET status = 'confirmed', notion_page_id = ?, updated_at = ?, snooze_until = NULL WHERE id = ?`)
      .run(notionPageId, nowIso(), id);
    return this.getDraft(id);
  }

  dismissDraft(id: number): DraftItem {
    this.db
      .prepare(`UPDATE draft_items SET status = 'dismissed', updated_at = ?, snooze_until = NULL WHERE id = ?`)
      .run(nowIso(), id);
    return this.getDraft(id);
  }

  snoozeDraft(id: number, untilIso: string): DraftItem {
    this.db
      .prepare(`UPDATE draft_items SET status = 'snoozed', snooze_until = ?, updated_at = ? WHERE id = ?`)
      .run(untilIso, nowIso(), id);
    return this.getDraft(id);
  }

  updateDraftFields(
    id: number,
    fields: Partial<
      Pick<
        DraftItem,
        | "suggestedTitle"
        | "suggestedAssignee"
        | "suggestedDueDate"
        | "suggestedDueDateLabel"
        | "selectedProjectId"
        | "selectedProjectName"
      >
    >,
  ): DraftItem {
    const draft = this.getDraft(id);
    const next = {
      suggestedTitle: fields.suggestedTitle ?? draft.suggestedTitle,
      suggestedAssignee: fields.suggestedAssignee ?? draft.suggestedAssignee,
      suggestedDueDate: fields.suggestedDueDate ?? draft.suggestedDueDate,
      suggestedDueDateLabel: fields.suggestedDueDateLabel ?? draft.suggestedDueDateLabel,
      selectedProjectId: fields.selectedProjectId ?? draft.selectedProjectId,
      selectedProjectName: fields.selectedProjectName ?? draft.selectedProjectName,
    };

    this.db
      .prepare(
        `UPDATE draft_items
         SET suggested_title = ?, suggested_assignee = ?, suggested_due_date = ?, suggested_due_date_label = ?,
             selected_project_id = ?, selected_project_name = ?, updated_at = ?
         WHERE id = ?`,
      )
      .run(
        next.suggestedTitle,
        next.suggestedAssignee,
        next.suggestedDueDate,
        next.suggestedDueDateLabel,
        next.selectedProjectId,
        next.selectedProjectName,
        nowIso(),
        id,
      );
    return this.getDraft(id);
  }

  updateAssigneeIds(id: number, notionUserId: string, label: string): void {
    this.db
      .prepare(`UPDATE draft_items SET selected_assignee_id = ?, selected_assignee_label = ?, updated_at = ? WHERE id = ?`)
      .run(notionUserId, label, nowIso(), id);
  }

  renameTitle(id: number, title: string): DraftItem {
    this.db
      .prepare(`UPDATE draft_items SET suggested_title = ?, updated_at = ? WHERE id = ?`)
      .run(title.slice(0, 90).trim(), nowIso(), id);
    return this.getDraft(id);
  }

  linkBotPrompt(draftId: number, botMessageId: number, kind: string): void {
    this.db
      .prepare(`UPDATE draft_items SET bot_prompt_message_id = ?, bot_prompt_kind = ?, updated_at = ? WHERE id = ?`)
      .run(botMessageId, kind, nowIso(), draftId);
  }

  clearBotPrompt(draftId: number): void {
    this.db
      .prepare(`UPDATE draft_items SET bot_prompt_message_id = NULL, bot_prompt_kind = NULL, updated_at = ? WHERE id = ?`)
      .run(nowIso(), draftId);
  }

  linkCardMessage(draftId: number, cardMessageId: number): void {
    this.db
      .prepare(`UPDATE draft_items SET card_message_id = ?, updated_at = ? WHERE id = ?`)
      .run(cardMessageId, nowIso(), draftId);
  }

  incrementProjectUsage(projectId: string, telegramUserId?: number | null): void {
    this.db
      .prepare(
        `INSERT INTO project_usage (project_id, use_count) VALUES (?, 1)
         ON CONFLICT(project_id) DO UPDATE SET use_count = use_count + 1`,
      )
      .run(projectId);

    if (telegramUserId) {
      this.db
        .prepare(
          `INSERT INTO project_usage_per_user (telegram_user_id, project_id, use_count) VALUES (?, ?, 1)
           ON CONFLICT(telegram_user_id, project_id) DO UPDATE SET use_count = use_count + 1`,
        )
        .run(telegramUserId, projectId);
    }
  }

  getProjectUsageMap(telegramUserId?: number | null): Map<string, number> {
    if (telegramUserId) {
      const rows = this.db
        .prepare(`SELECT project_id, use_count FROM project_usage_per_user WHERE telegram_user_id = ?`)
        .all(telegramUserId) as Array<{ project_id: string; use_count: number }>;
      if (rows.length > 0) {
        return new Map(rows.map((r) => [r.project_id, r.use_count]));
      }
    }
    const rows = this.db
      .prepare(`SELECT project_id, use_count FROM project_usage`)
      .all() as Array<{ project_id: string; use_count: number }>;
    return new Map(rows.map((r) => [r.project_id, r.use_count]));
  }

  findByBotPrompt(chatId: number, botMessageId: number): { draft: DraftItem; kind: string | null } | null {
    const row = this.db
      .prepare(`SELECT * FROM draft_items WHERE telegram_chat_id = ? AND bot_prompt_message_id = ?`)
      .get(chatId, botMessageId) as Record<string, unknown> | undefined;
    return row ? { draft: mapRow(row), kind: row.bot_prompt_kind ? String(row.bot_prompt_kind) : null } : null;
  }

  findActiveFlow(chatId: number, kind: string): DraftItem | null {
    const row = this.db
      .prepare(`SELECT * FROM draft_items WHERE telegram_chat_id = ? AND bot_prompt_kind = ? ORDER BY updated_at DESC LIMIT 1`)
      .get(chatId, kind) as Record<string, unknown> | undefined;
    return row ? mapRow(row) : null;
  }

  listPending(limit = 10): DraftItem[] {
    const now = nowIso();
    const rows = this.db
      .prepare(`
        SELECT *
        FROM draft_items
        WHERE status = 'new'
           OR (status = 'snoozed' AND (snooze_until IS NULL OR snooze_until <= ?))
        ORDER BY created_at ASC
        LIMIT ?
      `)
      .all(now, limit) as Record<string, unknown>[];

    return rows.map(mapRow);
  }

  getSetting(key: string): string | null {
    const row = this.db
      .prepare(`SELECT value FROM settings WHERE key = ?`)
      .get(key) as { value: string } | undefined;
    return row?.value ?? null;
  }

  setSetting(key: string, value: string): void {
    this.db
      .prepare(`INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = ?`)
      .run(key, value, value);
  }

  deleteSetting(key: string): void {
    this.db.prepare(`DELETE FROM settings WHERE key = ?`).run(key);
  }

  saveSnapshot(date: string, tasks: Array<{ id: string; title: string; status: string | null; assignee: string | null; dueDate: string | null }>): void {
    const insert = this.db.prepare(`
      INSERT OR REPLACE INTO notion_snapshots (notion_page_id, title, status, assignee, due_date, snapshot_date)
      VALUES (?, ?, ?, ?, ?, ?)
    `);
    const tx = this.db.transaction(() => {
      for (const t of tasks) {
        insert.run(t.id, t.title, t.status, t.assignee, t.dueDate, date);
      }
    });
    tx();
  }

  getSnapshot(date: string): Array<{ id: string; title: string; status: string | null; assignee: string | null; dueDate: string | null }> {
    const rows = this.db
      .prepare(`SELECT notion_page_id, title, status, assignee, due_date FROM notion_snapshots WHERE snapshot_date = ?`)
      .all(date) as Array<{ notion_page_id: string; title: string; status: string | null; assignee: string | null; due_date: string | null }>;
    return rows.map((r) => ({ id: r.notion_page_id, title: r.title, status: r.status, assignee: r.assignee, dueDate: r.due_date }));
  }

  getLastSnapshotDate(): string | null {
    const row = this.db
      .prepare(`SELECT DISTINCT snapshot_date FROM notion_snapshots ORDER BY snapshot_date DESC LIMIT 1`)
      .get() as { snapshot_date: string } | undefined;
    return row?.snapshot_date ?? null;
  }

  listConfirmedSince(sinceIso: string): DraftItem[] {
    const rows = this.db
      .prepare(`
        SELECT *
        FROM draft_items
        WHERE status = 'confirmed'
          AND updated_at >= ?
        ORDER BY updated_at ASC
      `)
      .all(sinceIso) as Record<string, unknown>[];

    return rows.map(mapRow);
  }
}
