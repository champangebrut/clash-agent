export type DraftStatus = "new" | "snoozed" | "confirmed" | "dismissed";

export type SourcePerson = "Катя" | "Саша" | "другое";

export type MessageType = "text" | "forward" | "photo";

export type DraftItem = {
  id: number;
  telegramChatId: number;
  telegramMessageId: number;
  telegramUserId: number | null;
  sourcePerson: SourcePerson;
  messageType: MessageType;
  rawText: string;
  captionText: string;
  attachmentRefs: string[];
  suggestedTitle: string;
  suggestedBody: string;
  suggestedAssignee: string | null;
  selectedAssigneeId: string | null;
  selectedAssigneeLabel: string | null;
  suggestedDueDate: string | null;
  suggestedDueDateLabel: string | null;
  selectedProjectId: string | null;
  selectedProjectName: string | null;
  status: DraftStatus;
  confidence: number;
  snoozeUntil: string | null;
  notionPageId: string | null;
  botPromptMessageId: number | null;
  botPromptKind: string | null;
  cardMessageId: number | null;
  createdAt: string;
  updatedAt: string;
};

export type InboundDraft = Omit<
  DraftItem,
  | "id"
  | "status"
  | "snoozeUntil"
  | "notionPageId"
  | "botPromptMessageId"
  | "botPromptKind"
  | "cardMessageId"
  | "createdAt"
  | "updatedAt"
>;

export type NormalizedDraft = {
  sourcePerson: SourcePerson;
  suggestedTitle: string;
  suggestedBody: string;
  suggestedAssignee: string | null;
  selectedAssigneeId: string | null;
  selectedAssigneeLabel: string | null;
  suggestedDueDate: string | null;
  suggestedDueDateLabel: string | null;
  confidence: number;
};

export type TeamMember = {
  name: string;
  telegramUserId: number | null;
  notionUserId: string | null;
};

export type QueueFilter = DraftStatus[];
