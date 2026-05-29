import { config, isNotionConfigured } from "./config.js";
import type { DraftItem } from "./types.js";

type NotionDatabaseProperty = {
  id: string;
  name: string;
  type: string;
};

type NotionDatabaseResponse = {
  properties: Record<string, NotionDatabaseProperty & Record<string, unknown>>;
};

type NotionCreateResponse = {
  id: string;
};

type NotionPropertyValue = {
  type: string;
  title?: Array<{ plain_text: string }>;
  rich_text?: Array<{ plain_text: string }>;
  select?: { name: string } | null;
  status?: { name: string } | null;
  date?: { start: string } | null;
  people?: Array<{ name?: string; id: string }>;
  relation?: Array<{ id: string }>;
};

type NotionQueryResponse = {
  results: Array<{
    id: string;
    created_time: string;
    icon: { type: string; emoji?: string } | null;
    properties: Record<string, NotionPropertyValue>;
  }>;
};

export type NotionTaskSummary = {
  id: string;
  title: string;
  assignee: string | null;
  dueDate: string | null;
  status: string | null;
  createdTime: string;
};

function chunkText(value: string, max = 1900): Array<{ text: { content: string } }> {
  if (!value.trim()) return [];
  const chunks: Array<{ text: { content: string } }> = [];
  for (let index = 0; index < value.length; index += max) {
    chunks.push({ text: { content: value.slice(index, index + max) } });
  }
  return chunks;
}

function plainContext(draft: DraftItem): string {
  return [draft.rawText, draft.captionText].filter(Boolean).join("\n\n").trim();
}

function localIsoDate(offsetDays = 0): string {
  const date = new Date();
  date.setDate(date.getDate() + offsetDays);
  const year = date.getFullYear();
  const month = `${date.getMonth() + 1}`.padStart(2, "0");
  const day = `${date.getDate()}`.padStart(2, "0");
  return `${year}-${month}-${day}`;
}

function isUuidLike(value: string): boolean {
  return /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(value);
}

export class NotionClient {
  private schemaCache: Map<string, NotionDatabaseProperty> | null = null;

  ensureConfigured(): void {
    if (!isNotionConfigured()) {
      throw new Error("Notion is not configured. Set NOTION_TOKEN and NOTION_DATABASE_ID.");
    }
  }

  private headers(): Record<string, string> {
    return {
      Authorization: `Bearer ${config.notion.token}`,
      "Notion-Version": config.notion.version,
      "Content-Type": "application/json",
    };
  }

  private async getSchema(): Promise<Map<string, NotionDatabaseProperty>> {
    if (this.schemaCache) return this.schemaCache;
    this.ensureConfigured();

    const response = await fetch(`https://api.notion.com/v1/databases/${config.notion.databaseId}`, {
      headers: this.headers(),
    });

    if (!response.ok) {
      throw new Error(`Failed to fetch Notion database schema: ${response.status} ${await response.text()}`);
    }

    const data = (await response.json()) as NotionDatabaseResponse;
    this.schemaCache = new Map(
      Object.entries(data.properties || {}).map(([name, property]) => [name, { id: property.id, name, type: property.type }]),
    );
    return this.schemaCache;
  }

  private buildPropertyValue(type: string, value: string): Record<string, unknown> | null {
    if (!value.trim()) return null;

    switch (type) {
      case "title":
        return { title: chunkText(value) };
      case "rich_text":
        return { rich_text: chunkText(value) };
      case "select":
        return { select: { name: value } };
      case "status":
        return { status: { name: value } };
      case "date":
        return { date: { start: value } };
      case "people":
        return { people: [{ id: value }] };
      case "relation":
        return { relation: [{ id: value }] };
      case "multi_select":
        return { multi_select: value.split(",").map((item) => ({ name: item.trim() })).filter((item) => item.name) };
      case "url":
        return { url: value };
      default:
        return null;
    }
  }

  async listProjects(): Promise<Array<{ id: string; name: string; emoji?: string }>> {
    if (!config.notion.projectDatabaseId) return [];
    this.ensureConfigured();

    const response = await fetch(
      `https://api.notion.com/v1/databases/${config.notion.projectDatabaseId}/query`,
      {
        method: "POST",
        headers: this.headers(),
        body: JSON.stringify({ page_size: 100 }),
      },
    );

    if (!response.ok) {
      throw new Error(`Failed to fetch projects: ${response.status} ${await response.text()}`);
    }

    const data = (await response.json()) as NotionQueryResponse;

    return data.results.flatMap((page) => {
      const titleProp = Object.values(page.properties).find((p) => p.type === "title");
      const name = titleProp?.title?.map((t) => t.plain_text).join("").trim() ?? "";
      const emoji = page.icon?.type === "emoji" ? page.icon.emoji : undefined;
      return name ? [{ id: page.id, name, emoji }] : [];
    });
  }

  async createTaskFromDraft(draft: DraftItem, projectPageId?: string): Promise<string> {
    const schema = await this.getSchema();
    const properties: Record<string, unknown> = {};
    const selectedProjectId = projectPageId || draft.selectedProjectId || undefined;

    const titleProperty = schema.get(config.notion.titleProperty);
    if (!titleProperty) {
      throw new Error(`Notion title property '${config.notion.titleProperty}' was not found in the database schema.`);
    }

    const titleValue = this.buildPropertyValue(titleProperty.type, draft.suggestedTitle);
    if (!titleValue) {
      throw new Error("Could not build Notion title value from the draft title.");
    }
    properties[config.notion.titleProperty] = titleValue;

    const maybeSet = (propertyName: string | null, rawValue: string | null): void => {
      if (!propertyName || !rawValue) return;
      const property = schema.get(propertyName);
      if (!property) return;
      const notionValue = this.buildPropertyValue(property.type, rawValue);
      if (notionValue) {
        properties[propertyName] = notionValue;
      }
    };

    const assigneeProperty = config.notion.assigneeProperty ? schema.get(config.notion.assigneeProperty) : null;
    if (assigneeProperty) {
      if (assigneeProperty.type === "people") {
        const assigneeId = draft.selectedAssigneeId || config.notion.defaultAssigneeId;
        if (assigneeId && isUuidLike(assigneeId)) {
          maybeSet(config.notion.assigneeProperty, assigneeId);
        }
      } else {
        const assigneeLabel = draft.selectedAssigneeLabel || draft.suggestedAssignee;
        if (assigneeLabel) {
          maybeSet(config.notion.assigneeProperty, assigneeLabel);
        }
      }
    }

    maybeSet(config.notion.statusProperty, config.notion.defaultStatus);
    maybeSet(config.notion.dueDateProperty, draft.suggestedDueDate || localIsoDate(1));
    maybeSet(config.notion.rawContextProperty, plainContext(draft));

    if (selectedProjectId && config.notion.projectProperty) {
      const projectProp = schema.get(config.notion.projectProperty);
      if (projectProp) {
        const notionValue = this.buildPropertyValue("relation", selectedProjectId);
        if (notionValue) properties[config.notion.projectProperty] = notionValue;
      }
    }

    const response = await fetch("https://api.notion.com/v1/pages", {
      method: "POST",
      headers: this.headers(),
      body: JSON.stringify({
        parent: { database_id: config.notion.databaseId },
        properties,
      }),
    });

    if (!response.ok) {
      throw new Error(`Failed to create Notion page: ${response.status} ${await response.text()}`);
    }

    const data = (await response.json()) as NotionCreateResponse;
    return data.id;
  }

  async updateTaskDate(pageId: string, date: string): Promise<void> {
    if (!config.notion.dueDateProperty) return;
    const schema = await this.getSchema();
    const prop = schema.get(config.notion.dueDateProperty);
    if (!prop) return;

    const value = this.buildPropertyValue(prop.type, date);
    if (!value) return;

    await fetch(`https://api.notion.com/v1/pages/${pageId}`, {
      method: "PATCH",
      headers: this.headers(),
      body: JSON.stringify({ properties: { [config.notion.dueDateProperty]: value } }),
    });
  }

  async updateTaskAssignee(pageId: string, notionUserId: string): Promise<void> {
    if (!config.notion.assigneeProperty) return;
    const schema = await this.getSchema();
    const prop = schema.get(config.notion.assigneeProperty);
    if (!prop) return;

    const value = this.buildPropertyValue(prop.type, notionUserId);
    if (!value) return;

    await fetch(`https://api.notion.com/v1/pages/${pageId}`, {
      method: "PATCH",
      headers: this.headers(),
      body: JSON.stringify({ properties: { [config.notion.assigneeProperty]: value } }),
    });
  }

  async appendContext(pageId: string, text: string): Promise<void> {
    this.ensureConfigured();

    const response = await fetch(`https://api.notion.com/v1/blocks/${pageId}/children`, {
      method: "PATCH",
      headers: this.headers(),
      body: JSON.stringify({
        children: [
          {
            object: "block",
            type: "paragraph",
            paragraph: { rich_text: chunkText(text) },
          },
        ],
      }),
    });

    if (!response.ok) {
      throw new Error(`Failed to append context: ${response.status}`);
    }
  }

  private extractText(prop: NotionPropertyValue | undefined): string | null {
    if (!prop) return null;
    if (prop.title) return prop.title.map((t) => t.plain_text).join("").trim() || null;
    if (prop.rich_text) return prop.rich_text.map((t) => t.plain_text).join("").trim() || null;
    if (prop.select) return prop.select?.name ?? null;
    if (prop.status) return prop.status?.name ?? null;
    if (prop.people?.length) return prop.people.map((p) => p.name || p.id).join(", ");
    if (prop.date) return prop.date?.start ?? null;
    return null;
  }

  async listTasksCreatedSince(sinceDate: string): Promise<NotionTaskSummary[]> {
    this.ensureConfigured();

    const response = await fetch(
      `https://api.notion.com/v1/databases/${config.notion.databaseId}/query`,
      {
        method: "POST",
        headers: this.headers(),
        body: JSON.stringify({
          filter: {
            timestamp: "created_time",
            created_time: { on_or_after: sinceDate },
          },
          sorts: [{ timestamp: "created_time", direction: "ascending" }],
          page_size: 100,
        }),
      },
    );

    if (!response.ok) {
      throw new Error(`Failed to query Notion tasks: ${response.status} ${await response.text()}`);
    }

    const data = (await response.json()) as NotionQueryResponse;

    return data.results.map((page) => {
      const titleProp = Object.values(page.properties).find((p) => p.type === "title");
      const title = titleProp?.title?.map((t) => t.plain_text).join("").trim() ?? "Без названия";

      const assignee = config.notion.assigneeProperty
        ? this.extractText(page.properties[config.notion.assigneeProperty])
        : null;

      const dueDate = config.notion.dueDateProperty
        ? this.extractText(page.properties[config.notion.dueDateProperty])
        : null;

      const status = config.notion.statusProperty
        ? this.extractText(page.properties[config.notion.statusProperty])
        : null;

      return { id: page.id, title, assignee, dueDate, status, createdTime: page.created_time };
    });
  }

  private parseTaskSummary(page: NotionQueryResponse["results"][number]): NotionTaskSummary {
    const titleProp = Object.values(page.properties).find((p) => p.type === "title");
    const title = titleProp?.title?.map((t) => t.plain_text).join("").trim() ?? "Без названия";

    const assignee = config.notion.assigneeProperty
      ? this.extractText(page.properties[config.notion.assigneeProperty])
      : null;

    const dueDate = config.notion.dueDateProperty
      ? this.extractText(page.properties[config.notion.dueDateProperty])
      : null;

    const status = config.notion.statusProperty
      ? this.extractText(page.properties[config.notion.statusProperty])
      : null;

    return { id: page.id, title, assignee, dueDate, status, createdTime: page.created_time };
  }

  async listAllTasks(): Promise<NotionTaskSummary[]> {
    this.ensureConfigured();

    const all: NotionTaskSummary[] = [];
    let cursor: string | undefined;

    do {
      const body: Record<string, unknown> = { page_size: 100 };
      if (cursor) body.start_cursor = cursor;

      const response = await fetch(
        `https://api.notion.com/v1/databases/${config.notion.databaseId}/query`,
        { method: "POST", headers: this.headers(), body: JSON.stringify(body) },
      );

      if (!response.ok) {
        throw new Error(`Failed to query Notion: ${response.status} ${await response.text()}`);
      }

      const data = (await response.json()) as NotionQueryResponse & { has_more: boolean; next_cursor: string | null };
      all.push(...data.results.map((p) => this.parseTaskSummary(p)));
      cursor = data.has_more ? (data.next_cursor ?? undefined) : undefined;
    } while (cursor);

    return all;
  }
}
