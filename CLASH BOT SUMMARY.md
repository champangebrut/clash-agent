# Clash Bot — Technical Summary

## What it does
Personal Telegram bot for task intake and triage. Catches incoming messages (text, photos, forwards), stores them as drafts in SQLite, lets the user triage via inline buttons, and pushes confirmed tasks to a Notion database.

## Tech stack
- **Runtime:** Node.js 20, TypeScript (ES2022, strict)
- **Bot framework:** grammy 1.42.0
- **Database:** SQLite 3 via better-sqlite3 (WAL mode)
- **External APIs:** Telegram Bot API, Notion API
- **Deployment:** Railway (nixpacks, Node 20)

## File structure
```
src/
  index.ts       — Bot init, all message handlers, callback routing, conversation flow
  store.ts       — DraftStore class: SQLite CRUD + queue queries
  notion.ts      — NotionClient: create task, fetch projects, schema cache
  normalize.ts   — Text heuristics: task scoring, source-person inference, title suggestion
  messages.ts    — HTML message formatting for Telegram
  config.ts      — .env loading + validation
  types.ts       — All TypeScript types (DraftItem, DraftStatus, MessageType, etc.)
data/
  clash.db       — SQLite database
```

## Message flow
```
User sends message
  → allowlist check (ALLOWED_TELEGRAM_USER_IDS)
  → detectMessageType() → text | photo | forward
  → normalizeDraft() → infers source person, suggests title, scores confidence (0–1)
  → dedup check (chat_id + message_id) → skip if already stored
  → store as draft (status: "new")
  → ask user for title via force_reply
User confirms/edits title
  → show triage card with inline buttons
User clicks "Создать в Work Focus"
  → fetch Notion projects (sorted by use_count)
  → user selects project
  → notion.createTaskFromDraft() → Notion page created
  → draft.status = "confirmed", notion_page_id stored
  → send Notion page link to user
```

## Database schema

### `draft_items`
| Column | Type | Notes |
|---|---|---|
| id | INTEGER PK | auto-increment |
| telegram_chat_id | INTEGER | composite unique key with message_id |
| telegram_message_id | INTEGER | composite unique key |
| telegram_user_id | INTEGER | nullable, sender's Telegram ID |
| source_person | TEXT | "Катя" / "Саша" / "другое" — inferred from text |
| message_type | TEXT | text / forward / photo |
| raw_text | TEXT | original message body |
| caption_text | TEXT | photo caption if any |
| attachment_refs | TEXT | JSON array of Telegram file IDs |
| suggested_title | TEXT | auto-generated or user-edited |
| suggested_body | TEXT | preview text |
| status | TEXT | new / snoozed / confirmed / dismissed |
| confidence | REAL | 0–1 task likelihood score |
| snooze_until | TEXT | ISO 8601, nullable |
| notion_page_id | TEXT | set after successful Notion push |
| bot_prompt_message_id | INTEGER | ID of bot's title-request message |
| created_at / updated_at | TEXT | ISO 8601 UTC |

### `project_usage`
| Column | Type | Notes |
|---|---|---|
| project_id | TEXT PK | Notion page ID |
| use_count | INTEGER | incremented on each task creation |

## Key env vars
| Variable | Required | Purpose |
|---|---|---|
| TELEGRAM_BOT_TOKEN | ✓ | BotFather token |
| NOTION_TOKEN | ✓* | Notion integration token |
| NOTION_DATABASE_ID | ✓* | Tasks DB UUID |
| NOTION_PROJECT_DATABASE_ID | — | Projects DB UUID |
| ALLOWED_TELEGRAM_USER_IDS | — | CSV allowlist; empty = allow all |
| SNOOZE_HOURS | — | Default snooze duration (default 24) |
| NOTION_TITLE_PROPERTY etc. | — | Notion property name mapping |

*required for Notion integration; bot works without it (local queue only)

## Triage actions
| Button | Effect |
|---|---|
| Создать в Work Focus | → project picker → Notion push |
| ✏️ Название | Prompts title rename via force_reply |
| Отложить | Sets status=snoozed, snooze_until=now+SNOOZE_HOURS |
| Не задача | Sets status=dismissed |
| Открыть очередь | Lists pending drafts |

`/queue` command also lists all pending drafts (limit 20).

## Notable design decisions
- **Confidence scoring:** regex patterns on Russian/English imperatives + text length + message type → clamped to [0.05, 0.95]
- **Project frequency sort:** most-used Notion projects float to top of picker
- **Graceful Notion degradation:** bot fully functional without Notion creds (queue-only mode)
- **Dual-key dedup:** (chat_id, message_id) unique index prevents duplicate captures
- **Force-reply threading:** links user's title reply back to the correct draft via bot_prompt_message_id
- **Russian-first UX:** all strings, patterns, and heuristics are Russian-primary
