import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import assert from "node:assert/strict";
import { DraftStore } from "../src/store.js";

function makeStore(): { store: DraftStore; dbPath: string } {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "clash-store-"));
  const dbPath = path.join(dir, "test.db");
  return { store: new DraftStore(dbPath), dbPath };
}

test("DraftStore de-duplicates incoming messages", () => {
  const { store } = makeStore();
  const input = {
    telegramChatId: 1,
    telegramMessageId: 100,
    telegramUserId: 2,
    sourcePerson: "другое" as const,
    messageType: "text" as const,
    rawText: "do this",
    captionText: "",
    attachmentRefs: [],
    suggestedTitle: "do this",
    suggestedBody: "do this",
    suggestedAssignee: null,
    selectedAssigneeId: null,
    selectedAssigneeLabel: null,
    suggestedDueDate: null,
    suggestedDueDateLabel: null,
    selectedProjectId: null,
    selectedProjectName: null,
    confidence: 0.6,
  };

  const first = store.upsertDraft(input);
  const second = store.upsertDraft(input);

  assert.equal(first.id, second.id);
});

test("DraftStore snoozed draft returns after due time", () => {
  const { store } = makeStore();
  const draft = store.upsertDraft({
    telegramChatId: 1,
    telegramMessageId: 101,
    telegramUserId: 2,
    sourcePerson: "другое",
    messageType: "text",
    rawText: "follow up tomorrow",
    captionText: "",
    attachmentRefs: [],
    suggestedTitle: "follow up tomorrow",
    suggestedBody: "follow up tomorrow",
    suggestedAssignee: null,
    selectedAssigneeId: null,
    selectedAssigneeLabel: null,
    suggestedDueDate: null,
    suggestedDueDateLabel: null,
    selectedProjectId: null,
    selectedProjectName: null,
    confidence: 0.5,
  });

  store.snoozeDraft(draft.id, new Date(Date.now() - 5_000).toISOString());
  const queue = store.listPending();

  assert.equal(queue.length, 1);
  assert.equal(queue[0]?.id, draft.id);
});
