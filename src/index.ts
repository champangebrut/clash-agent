import { Bot, InlineKeyboard } from "grammy";
import type { Context } from "grammy";
import { config } from "./config.js";
import { buildDigestMessages, disableDigest, enableDigest, getDigestChatId, startDigestScheduler } from "./digest.js";
import { normalizeDraft } from "./normalize.js";
import { NotionClient } from "./notion.js";
import { DraftStore } from "./store.js";
import type { DraftItem, InboundDraft, MessageType, TeamMember } from "./types.js";

const store = new DraftStore(config.sqlitePath);
const notion = new NotionClient();
const bot = new Bot(config.telegramBotToken);

let projectsCache: Array<{ id: string; name: string; emoji?: string }> | null = null;

async function getProjects(): Promise<Array<{ id: string; name: string; emoji?: string }>> {
  if (projectsCache) return projectsCache;
  projectsCache = await notion.listProjects();
  return projectsCache;
}

function isAllowedUser(ctx: Context): boolean {
  if (config.allowedTelegramUserIds.length === 0) return true;
  const userId = ctx.from?.id;
  return typeof userId === "number" && config.allowedTelegramUserIds.includes(userId);
}

const TOP_PROJECTS_COUNT = 6;
const DEFAULT_DUE_DAYS = 3;

function localIsoDate(offsetDays = 0): string {
  const date = new Date();
  date.setDate(date.getDate() + offsetDays);
  const year = date.getFullYear();
  const month = `${date.getMonth() + 1}`.padStart(2, "0");
  const day = `${date.getDate()}`.padStart(2, "0");
  return `${year}-${month}-${day}`;
}

function dateLabelForOffset(offsetDays: number): string {
  if (offsetDays === 0) return "сегодня";
  if (offsetDays === 1) return "завтра";
  return `+${offsetDays} дней`;
}

function parseDateInput(value: string): { date: string; label: string } | null {
  const normalized = value.trim().toLowerCase();
  if (!normalized) return null;

  if (normalized === "сегодня" || normalized === "today") {
    return { date: localIsoDate(0), label: "сегодня" };
  }
  if (normalized === "завтра" || normalized === "tomorrow") {
    return { date: localIsoDate(1), label: "завтра" };
  }

  const relative = normalized.match(/^\+(\d+)\s*(?:д(?:ен(?:ь|я|ей)?)?|days?|d)?$/i);
  if (relative?.[1]) {
    const days = Number(relative[1]);
    if (Number.isFinite(days) && days >= 0) {
      return { date: localIsoDate(days), label: dateLabelForOffset(days) };
    }
  }

  const isoDate = normalized.match(/^\d{4}-\d{2}-\d{2}$/);
  if (isoDate) return { date: normalized, label: normalized };

  return null;
}

function escapeHtml(text: string): string {
  return text.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
}

function getTeamMemberByIndex(index: number): TeamMember | null {
  return config.teamMembers[index] ?? null;
}

function findMemberByTelegramId(tgId: number | null): TeamMember | null {
  if (!tgId) return null;
  return config.teamMembers.find((m) => m.telegramUserId === tgId) ?? null;
}

function buildCardText(draft: DraftItem, notionUrl: string): string {
  const project = draft.selectedProjectName || "без проекта";
  const assignee = draft.suggestedAssignee || "не назначен";
  const date = draft.suggestedDueDateLabel || draft.suggestedDueDate || "+3 дня";

  return [
    `записала ✅ <b>${escapeHtml(draft.suggestedTitle)}</b>`,
    `в ${escapeHtml(project)}, на ${escapeHtml(assignee)}, дедлайн ${escapeHtml(date)}`,
    "",
    `можно добавить контекст или поменять что-то 👇`,
    `<a href="${notionUrl}">открыть в notion</a>`,
  ].join("\n");
}

// ── Auto-assign sender as assignee ──────────────────────────

function autoAssignSender(draft: InboundDraft): InboundDraft {
  const member = findMemberByTelegramId(draft.telegramUserId);
  if (member) {
    return {
      ...draft,
      suggestedAssignee: member.name,
      selectedAssigneeId: member.notionUserId,
      selectedAssigneeLabel: member.name,
    };
  }
  return draft;
}

// ── Flow: title → project → create ─────────────────────────

async function sendFlowTitlePrompt(ctx: Context, draftId: number): Promise<void> {
  const draft = store.getDraft(draftId);
  const truncated = draft.suggestedTitle.length > 35 ? `${draft.suggestedTitle.slice(0, 33)}…` : draft.suggestedTitle;
  const kb = new InlineKeyboard().text(`✓ ${truncated}`, `titlekeep:${draftId}`);
  const sent = await ctx.reply("как назовём? напиши или оставь 👇", {
    reply_markup: kb,
  });
  store.linkBotPrompt(draftId, sent.message_id, "flow:title");
}

async function sendFlowProjectPrompt(ctx: Context, draftId: number): Promise<void> {
  const projects = await getProjects();
  if (projects.length === 0) {
    await createAndShowCard(ctx, draftId);
    return;
  }

  const draft = store.getDraft(draftId);
  const sent = await ctx.reply("в какой проект? 📁", {
    reply_markup: buildProjectKeyboard(draftId, projects, false, draft.telegramUserId),
  });
  store.linkBotPrompt(draftId, sent.message_id, "flow:project");
}

async function createAndShowCard(ctx: Context, draftId: number): Promise<void> {
  store.clearBotPrompt(draftId);
  const draft = store.getDraft(draftId);

  try {
    const notionPageId = await notion.createTaskFromDraft(draft);
    store.markConfirmed(draftId, notionPageId);
    const notionUrl = `https://notion.so/${notionPageId.replace(/-/g, "")}`;

    const sent = await ctx.reply(
      buildCardText(draft, notionUrl),
      {
        parse_mode: "HTML",
        reply_markup: buildEditKeyboard(draftId),
      },
    );
    store.linkCardMessage(draftId, sent.message_id);
  } catch (error) {
    const message = error instanceof Error ? error.message : "Unknown error";
    await ctx.reply(`ой, не получилось 😔 ${message}`);
  }
}

async function refreshCard(ctx: Context, draftId: number): Promise<void> {
  const draft = store.getDraft(draftId);
  if (!draft.cardMessageId || !draft.notionPageId) return;

  const notionUrl = `https://notion.so/${draft.notionPageId.replace(/-/g, "")}`;

  try {
    await ctx.api.editMessageText(draft.telegramChatId, draft.cardMessageId, buildCardText(draft, notionUrl), {
      parse_mode: "HTML",
      reply_markup: buildEditKeyboard(draftId),
    });
  } catch {
    // message not modified — that's fine
  }
}

// ── Keyboards ───────────────────────────────────────────────

function buildEditKeyboard(draftId: number): InlineKeyboard {
  return new InlineKeyboard()
    .text("📅 дата", `editdate:${draftId}`)
    .text("👤 ответственный", `editassignee:${draftId}`)
    .row()
    .text("📎 добавить контекст", `addcontext:${draftId}`);
}

function buildProjectKeyboard(
  draftId: number,
  projects: Array<{ id: string; name: string; emoji?: string }>,
  showAll = false,
  telegramUserId?: number | null,
): InlineKeyboard {
  const usageMap = store.getProjectUsageMap(telegramUserId);
  const sorted = [...projects].sort((a, b) => (usageMap.get(b.id) ?? 0) - (usageMap.get(a.id) ?? 0));
  const visible = showAll ? sorted : sorted.slice(0, TOP_PROJECTS_COUNT);
  const hasMore = !showAll && sorted.length > TOP_PROJECTS_COUNT;

  const kb = new InlineKeyboard();
  for (let i = 0; i < visible.length; i += 2) {
    const left = visible[i];
    const right = visible[i + 1];
    const leftLabel = left.emoji ? `${left.emoji} ${left.name}` : left.name;
    if (right) {
      const rightLabel = right.emoji ? `${right.emoji} ${right.name}` : right.name;
      kb.text(leftLabel, `projectset:${draftId}:${left.id}`).text(rightLabel, `projectset:${draftId}:${right.id}`).row();
    } else {
      kb.text(leftLabel, `projectset:${draftId}:${left.id}`).row();
    }
  }

  if (hasMore) {
    kb.text(`ещё (${sorted.length - TOP_PROJECTS_COUNT}) →`, `moreprojects:${draftId}`).row();
  }

  kb.text("без проекта", `projectclear:${draftId}`);
  return kb;
}

function buildAssigneeKeyboard(draftId: number): InlineKeyboard {
  const kb = new InlineKeyboard();
  const members = config.teamMembers;

  for (let i = 0; i < members.length; i += 2) {
    const left = members[i];
    const right = members[i + 1];
    if (right) {
      kb.text(left.name, `assigneeset:${draftId}:${i}`).text(right.name, `assigneeset:${draftId}:${i + 1}`).row();
    } else {
      kb.text(left.name, `assigneeset:${draftId}:${i}`).row();
    }
  }

  return kb;
}

function buildDateKeyboard(draftId: number): InlineKeyboard {
  return new InlineKeyboard()
    .text("Сегодня", `datepreset:${draftId}:0`)
    .text("Завтра", `datepreset:${draftId}:1`)
    .text("+3", `datepreset:${draftId}:3`)
    .text("+7", `datepreset:${draftId}:7`)
    .text("+30", `datepreset:${draftId}:30`);
}

// ── Helpers ─────────────────────────────────────────────────

function extractAttachmentRefs(ctx: Context): string[] {
  const photo = ctx.message?.photo;
  if (!photo || photo.length === 0) return [];
  return photo.map((item) => item.file_id);
}

function detectMessageType(ctx: Context): MessageType | null {
  if (ctx.message?.photo?.length) return "photo";
  if (ctx.message?.forward_origin) return "forward";
  if (typeof ctx.message?.text === "string") return "text";
  return null;
}

function buildInboundDraft(ctx: Context): InboundDraft | null {
  const messageType = detectMessageType(ctx);
  if (!messageType || !ctx.message) return null;

  const rawText = typeof ctx.message.text === "string" ? ctx.message.text : "";
  const captionText = typeof ctx.message.caption === "string" ? ctx.message.caption : "";
  const senderName = [ctx.from?.first_name, ctx.from?.last_name].filter(Boolean).join(" ");
  const normalized = normalizeDraft({ rawText, captionText, messageType, senderName });

  return {
    telegramChatId: ctx.chat!.id,
    telegramMessageId: ctx.message.message_id,
    telegramUserId: ctx.from?.id ?? null,
    sourcePerson: normalized.sourcePerson,
    messageType,
    rawText,
    captionText,
    attachmentRefs: extractAttachmentRefs(ctx),
    suggestedTitle: normalized.suggestedTitle,
    suggestedBody: normalized.suggestedBody,
    suggestedAssignee: normalized.suggestedAssignee,
    selectedAssigneeId: normalized.selectedAssigneeId,
    selectedAssigneeLabel: normalized.selectedAssigneeLabel,
    suggestedDueDate: localIsoDate(DEFAULT_DUE_DAYS),
    suggestedDueDateLabel: dateLabelForOffset(DEFAULT_DUE_DAYS),
    selectedProjectId: null,
    selectedProjectName: null,
    confidence: normalized.confidence,
  };
}

// ── Middleware ───────────────────────────────────────────────

bot.use(async (ctx, next) => {
  if (!isAllowedUser(ctx)) {
    if (ctx.message || ctx.callbackQuery) {
      await ctx.reply("привет! я пока работаю только с командой 🔒");
    }
    return;
  }
  await next();
});

// ── Commands ────────────────────────────────────────────────

function digestToggleKeyboard(chatId: number): InlineKeyboard {
  const isOn = getDigestChatId(store) === chatId;
  if (isOn) {
    return new InlineKeyboard().text("🔕 выключить сводку", "digest:off");
  }
  return new InlineKeyboard().text(`🔔 сводка каждый день в ${config.digestHour}:00`, "digest:on");
}

bot.command("start", async (ctx) => {
  await ctx.reply(
    "привет! я клэш, в честь трека the clash ⚡\n" +
    "ловлю всё что летит в телеграме и превращаю в задачи в notion\n\n" +
    "как работать:\n" +
    "• перешли мне сообщение — выбери название и проект\n" +
    "• задача сама улетит в Work Focus на тебя, дедлайн +3 дня\n" +
    "• потом можно поменять дату и ответственного прямо на карточке\n\n" +
    "/queue — что ещё не разобрано\n" +
    "/digest — сводка задач за сегодня\n\n" +
    "всё 🤘",
    { reply_markup: digestToggleKeyboard(ctx.chat!.id) },
  );
});

bot.command("digest", async (ctx) => {
  try {
    const messages = await buildDigestMessages(store, notion);
    if (!messages) {
      await ctx.reply("за сегодня изменений нет 🤷", {
        reply_markup: digestToggleKeyboard(ctx.chat!.id),
      });
      return;
    }
    for (const text of messages) {
      await ctx.reply(text, { parse_mode: "HTML" });
    }
  } catch (err) {
    console.error("Digest error:", err);
    await ctx.reply("не получилось загрузить из notion 😔");
  }
});

bot.command("queue", async (ctx) => {
  const drafts = store.listPending(20);
  if (drafts.length === 0) {
    await ctx.reply("всё разобрано, очередь пуста 🎉");
    return;
  }
  const lines = drafts.map((d) => `• ${d.suggestedTitle}`);
  await ctx.reply(`в очереди ${drafts.length}:\n${lines.join("\n")}`);
});

// ── Message handler ─────────────────────────────────────────

bot.on(["message:text", "message:photo"], async (ctx) => {
  const messageType = detectMessageType(ctx);

  // Check if we're collecting context for a task
  const contextDraft = store.findActiveFlow(ctx.chat!.id, "context");
  if (contextDraft && contextDraft.notionPageId) {
    const text = ctx.message?.text || ctx.message?.caption || "";
    if (text.trim()) {
      try {
        await notion.appendContext(contextDraft.notionPageId, text.trim());
        await ctx.reply("добавила 📎");
      } catch {
        await ctx.reply("не получилось добавить 😔");
      }
    }
    return;
  }

  // Check if there's an active title prompt waiting for text
  if (messageType === "text" && !ctx.message?.forward_origin) {
    const pending = store.findActiveFlow(ctx.chat!.id, "flow:title");
    if (pending) {
      const text = (ctx.message?.text ?? "").trim();
      if (text) {
        store.renameTitle(pending.id, text);
        await sendFlowProjectPrompt(ctx, pending.id);
        return;
      }
    }
  }

  const inbound = buildInboundDraft(ctx);
  if (!inbound) return;

  const existing = store.findByMessageKey(inbound.telegramChatId, inbound.telegramMessageId);
  if (existing) return;

  const withAssignee = autoAssignSender(inbound);
  const draft = store.upsertDraft(withAssignee);
  await sendFlowTitlePrompt(ctx, draft.id);
});

// ── Callback handler ────────────────────────────────────────

bot.on("callback_query:data", async (ctx) => {
  const data = ctx.callbackQuery.data;

  if (data === "digest:on") {
    enableDigest(store, ctx.chat!.id);
    await ctx.answerCallbackQuery({ text: "сводка включена 🔔" });
    await ctx.editMessageReplyMarkup({ reply_markup: digestToggleKeyboard(ctx.chat!.id) });
    return;
  }

  if (data === "digest:off") {
    disableDigest(store);
    await ctx.answerCallbackQuery({ text: "сводка выключена 🔕" });
    await ctx.editMessageReplyMarkup({ reply_markup: digestToggleKeyboard(ctx.chat!.id) });
    return;
  }

  const parts = data.split(":");
  const action = parts[0];
  const draftId = Number(parts[1] ?? 0);

  if (!Number.isFinite(draftId) || draftId <= 0) {
    await ctx.answerCallbackQuery({ text: "хм, не нашла черновик 🤔", show_alert: true });
    return;
  }

  try {
    // ── Flow: Title ──
    if (action === "titlekeep") {
      await ctx.answerCallbackQuery({ text: "ок ✓" });
      await ctx.editMessageReplyMarkup();
      await sendFlowProjectPrompt(ctx, draftId);
      return;
    }

    // ── Flow: Project ──
    if (action === "projectset") {
      const projectPageId = parts.slice(2).join(":");
      if (!projectPageId) {
        await ctx.answerCallbackQuery({ text: "не нашла проект 🤔", show_alert: true });
        return;
      }
      const projects = await getProjects();
      const project = projects.find((item) => item.id === projectPageId);
      store.updateDraftFields(draftId, {
        selectedProjectId: projectPageId,
        selectedProjectName: project ? (project.emoji ? `${project.emoji} ${project.name}` : project.name) : projectPageId,
      });
      const userId = ctx.from?.id ?? null;
      store.incrementProjectUsage(projectPageId, userId);
      await ctx.answerCallbackQuery({ text: "ок 📁" });
      await ctx.editMessageReplyMarkup();
      await createAndShowCard(ctx, draftId);
      return;
    }

    if (action === "projectclear") {
      store.updateDraftFields(draftId, { selectedProjectId: null, selectedProjectName: null });
      await ctx.answerCallbackQuery({ text: "ок, без проекта" });
      await ctx.editMessageReplyMarkup();
      await createAndShowCard(ctx, draftId);
      return;
    }

    if (action === "moreprojects") {
      await ctx.answerCallbackQuery();
      const projects = await getProjects();
      const draft = store.getDraft(draftId);
      await ctx.editMessageReplyMarkup({ reply_markup: buildProjectKeyboard(draftId, projects, true, draft.telegramUserId) });
      return;
    }

    // ── Post-create: edit date ──
    if (action === "editdate") {
      await ctx.answerCallbackQuery();
      await ctx.reply("когда сделать? 📅", {
        reply_markup: buildDateKeyboard(draftId),
      });
      return;
    }

    if (action === "datepreset") {
      const offset = Number(parts[2] ?? "1");
      if (!Number.isFinite(offset) || offset < 0) {
        await ctx.answerCallbackQuery({ text: "не поняла дату 🤔", show_alert: true });
        return;
      }
      const newDate = localIsoDate(offset);
      const newLabel = dateLabelForOffset(offset);
      store.updateDraftFields(draftId, { suggestedDueDate: newDate, suggestedDueDateLabel: newLabel });

      const draft = store.getDraft(draftId);
      if (draft.notionPageId) {
        try {
          await notion.updateTaskDate(draft.notionPageId, newDate);
        } catch { /* best effort */ }
      }

      await ctx.answerCallbackQuery({ text: `📅 ${newLabel}` });
      await ctx.editMessageReplyMarkup();
      await refreshCard(ctx, draftId);
      return;
    }

    // ── Post-create: edit assignee ──
    if (action === "editassignee") {
      await ctx.answerCallbackQuery();
      await ctx.reply("кто берёт? 👤", {
        reply_markup: buildAssigneeKeyboard(draftId),
      });
      return;
    }

    if (action === "assigneeset") {
      const memberIndex = Number(parts[2] ?? "-1");
      const member = getTeamMemberByIndex(memberIndex);
      if (!member) {
        await ctx.answerCallbackQuery({ text: "не нашла участника 🤔", show_alert: true });
        return;
      }
      store.updateDraftFields(draftId, { suggestedAssignee: member.name });
      if (member.notionUserId) {
        store.updateAssigneeIds(draftId, member.notionUserId, member.name);
        const draft = store.getDraft(draftId);
        if (draft.notionPageId) {
          try {
            await notion.updateTaskAssignee(draft.notionPageId, member.notionUserId);
          } catch { /* best effort */ }
        }
      }
      await ctx.answerCallbackQuery({ text: `👤 ${member.name}` });
      await ctx.editMessageReplyMarkup();
      await refreshCard(ctx, draftId);
      return;
    }

    // ── Post-create: add context ──
    if (action === "addcontext") {
      await ctx.answerCallbackQuery();
      store.linkBotPrompt(draftId, 0, "context");
      const kb = new InlineKeyboard().text("✓ готово", `contextdone:${draftId}`);
      await ctx.reply("пересылай или пиши — добавлю к задаче 📎\nкогда всё — жми готово 👇", {
        reply_markup: kb,
      });
      return;
    }

    if (action === "contextdone") {
      store.clearBotPrompt(draftId);
      await ctx.answerCallbackQuery({ text: "ок, контекст добавлен ✓" });
      await ctx.editMessageReplyMarkup();
      return;
    }

    await ctx.answerCallbackQuery({ text: "что-то не то, попробуй ещё раз", show_alert: true });
  } catch (error) {
    const message = error instanceof Error ? error.message : "Unknown error";
    await ctx.answerCallbackQuery({ text: "ой, что-то сломалось 😔", show_alert: true });
    await ctx.reply(`что-то пошло не так: ${message}`);
  }
});

bot.catch((error) => {
  console.error("Telegram bot error", error.error);
});

bot.start();
startDigestScheduler(bot, store, notion);
console.log("Clash is running");
