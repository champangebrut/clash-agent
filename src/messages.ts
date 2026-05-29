import type { DraftItem } from "./types.js";

function escapeHtml(text: string): string {
  return text.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
}

export function renderDraftCard(draft: DraftItem): string {
  const body = draft.suggestedBody || "Без текста";
  const preview = body.length > 500 ? `${body.slice(0, 497)}...` : body;
  const assignee = draft.suggestedAssignee || "не задан";
  const project = draft.selectedProjectName || "не выбран";
  const dueDate = draft.suggestedDueDateLabel
    ? `${draft.suggestedDueDateLabel} (${draft.suggestedDueDate})`
    : draft.suggestedDueDate || "не задана";

  return [
    `<b>${escapeHtml(draft.suggestedTitle)}</b>`,
    "",
    `<b>Ответственный:</b> ${escapeHtml(assignee)}`,
    `<b>Проект:</b> ${escapeHtml(project)}`,
    `<b>Дата:</b> ${escapeHtml(dueDate)}`,
    "",
    escapeHtml(preview),
  ].join("\n");
}

export function renderQueueItem(draft: DraftItem): string {
  const snooze = draft.snoozeUntil ? ` | до ${draft.snoozeUntil}` : "";
  return `#${draft.id} | ${draft.suggestedTitle}${snooze}`;
}
