import type { MessageType, NormalizedDraft, SourcePerson } from "./types.js";

const KATIA_PATTERNS = [/кат[яи]/i, /katia/i, /katya/i];
const SASHA_PATTERNS = [/саш/i, /alex/i, /sasha/i];
const TASK_PATTERNS = [
  /нужно/i,
  /надо/i,
  /сделай/i,
  /сделать/i,
  /пожалуйста/i,
  /давай/i,
  /can you/i,
  /please/i,
  /follow\s*up/i,
  /дедлайн/i,
  /сегодня/i,
  /завтра/i,
];

function trimText(value: string, max = 220): string {
  return value.replace(/\s+/g, " ").trim().slice(0, max).trim();
}

function formatIsoDate(date: Date): string {
  const year = date.getFullYear();
  const month = `${date.getMonth() + 1}`.padStart(2, "0");
  const day = `${date.getDate()}`.padStart(2, "0");
  return `${year}-${month}-${day}`;
}

function addDays(days: number): Date {
  const value = new Date();
  value.setDate(value.getDate() + days);
  return value;
}

function inferSourcePerson(text: string, senderName = ""): SourcePerson {
  const combined = `${text} ${senderName}`.trim();
  if (KATIA_PATTERNS.some((pattern) => pattern.test(combined))) return "Катя";
  if (SASHA_PATTERNS.some((pattern) => pattern.test(combined))) return "Саша";
  return "другое";
}

function scoreTaskLikelihood(text: string, messageType: MessageType): number {
  const compact = trimText(text);
  if (!compact) return messageType === "photo" ? 0.1 : 0.2;

  let score = 0.25;
  if (compact.length > 40) score += 0.15;
  if (compact.length > 120) score += 0.1;
  if (TASK_PATTERNS.some((pattern) => pattern.test(compact))) score += 0.25;
  if (/\?|что думаешь|FYI/i.test(compact)) score -= 0.1;
  if (messageType === "forward") score += 0.1;
  return Math.max(0.05, Math.min(0.95, Number(score.toFixed(2))));
}

function capitalize(s: string): string {
  return s.charAt(0).toUpperCase() + s.slice(1);
}

function toActionTitle(text: string): string {
  return capitalize(
    text
      .replace(/^(нужно|надо|можешь|сделай|сделать|пожалуйста|please|can you)\s+/i, "")
      .replace(/^(fw:|fwd:|переслано:?)\s*/i, "")
      .replace(/^[-*•]+\s*/, "")
      .trim(),
  );
}

function buildTitle(text: string, messageType: MessageType): string {
  const lines = text
    .split(/\n+/)
    .map((line) => trimText(line, 120))
    .filter(Boolean);

  if (lines.length === 0) {
    return messageType === "photo" ? "Разобрать скриншот" : "Разобрать входящее";
  }

  const title = toActionTitle(lines[0]);
  return title.slice(0, 90) || "Разобрать входящее";
}

function inferDueDate(text: string): { dueDate: string; label: string } {
  const compact = trimText(text, 4000);
  if (compact.toLowerCase().includes("сегодня") || compact.toLowerCase().includes("today")) {
    return { dueDate: formatIsoDate(addDays(0)), label: "сегодня" };
  }
  if (compact.toLowerCase().includes("завтра") || compact.toLowerCase().includes("tomorrow")) {
    return { dueDate: formatIsoDate(addDays(1)), label: "завтра" };
  }

  const relative = compact.match(/\+(\d+)\s*д/i) ?? compact.match(/\+(\d+)\s*day/i);
  if (relative?.[1]) {
    const days = Number(relative[1]);
    if (Number.isFinite(days) && days >= 0) {
      return { dueDate: formatIsoDate(addDays(days)), label: `+${days} дней` };
    }
  }

  return { dueDate: formatIsoDate(addDays(1)), label: "завтра" };
}

export function normalizeDraft(input: { rawText: string; captionText: string; messageType: MessageType; senderName?: string }): NormalizedDraft {
  const combined = `${input.captionText} ${input.rawText}`.trim();
  const textForAnalysis = trimText(combined, 4000);
  const suggestedBody = combined.slice(0, 4000);
  const sourcePerson = inferSourcePerson(textForAnalysis, input.senderName ?? "");
  const suggestedTitle = buildTitle(textForAnalysis, input.messageType);
  const { dueDate, label } = inferDueDate(textForAnalysis);
  const confidence = scoreTaskLikelihood(textForAnalysis, input.messageType);

  return {
    sourcePerson,
    suggestedTitle,
    suggestedBody,
    suggestedAssignee: sourcePerson === "другое" ? null : sourcePerson,
    selectedAssigneeId: null,
    selectedAssigneeLabel: null,
    suggestedDueDate: dueDate,
    suggestedDueDateLabel: label,
    confidence,
  };
}
