# Clash

Clash is a Telegram intake bot for a small team. It catches incoming requests from Telegram, stores them as local drafts in SQLite, and creates a task in Notion only after you confirm it.

## Features

- Handles text messages, forwards, and screenshots
- Keeps raw Telegram input in a local SQLite queue
- Suggests the main task fields inline: title, assignee, project, and due date
- Sends confirmed drafts directly into a Notion database
- Prevents duplicates by Telegram message key
- After a forwarded message, walks you through title, assignee, project, and due date one by one

## Setup

1. Copy `.env.example` to `.env`
2. Fill in `TELEGRAM_BOT_TOKEN`
3. Fill in your Notion config:
   - `NOTION_TOKEN`
   - `NOTION_DATABASE_ID`
   - `NOTION_TITLE_PROPERTY`
   - `NOTION_ASSIGNEE_PROPERTY`
   - `NOTION_STATUS_PROPERTY`
   - `NOTION_DUE_DATE_PROPERTY`
   - `NOTION_RAW_CONTEXT_PROPERTY`
   - `NOTION_DEFAULT_ASSIGNEE_ID`
4. Install dependencies with `npm install`
5. Run `npm start`

## Notion mapping

Clash proposes the task title itself from the Telegram text and sends a minimal, stable set of fields into Notion:

- title
- assignee
- status
- due date
- raw context

By default, the intended setup is:

- `Status = Not started`
- `Due Date = tomorrow`
- `Assigned To = you`
- `Comment = raw Telegram text`

If your assignee field is a Notion `Select`, Clash will use the suggested assignee label directly. If it is a `People` field, keep `NOTION_DEFAULT_ASSIGNEE_ID` set to a valid Notion user ID.

If an optional property is not configured or is missing in the database schema, Clash skips it instead of failing.
