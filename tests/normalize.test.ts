import test from "node:test";
import assert from "node:assert/strict";
import { normalizeDraft } from "../src/normalize.js";

test("normalizeDraft infers Katya and produces a title", () => {
  const result = normalizeDraft({
    rawText: "Катя, пожалуйста, собери summary по вчерашнему созвону до завтра.",
    captionText: "",
    messageType: "text",
  });

  assert.equal(result.sourcePerson, "Катя");
  assert.match(result.suggestedTitle, /summary/i);
  assert.equal(result.suggestedAssignee, "Катя");
  assert.equal(result.suggestedDueDateLabel, "завтра");
  assert.ok(result.confidence >= 0.5);
});

test("normalizeDraft keeps screenshots without text at low confidence", () => {
  const result = normalizeDraft({
    rawText: "",
    captionText: "",
    messageType: "photo",
  });

  assert.equal(result.suggestedTitle, "Разобрать скриншот");
  assert.equal(result.suggestedAssignee, null);
  assert.ok(result.confidence <= 0.15);
});

test("normalizeDraft uses sender name when text does not mention the person", () => {
  const result = normalizeDraft({
    rawText: "сделай, пожалуйста, это сегодня",
    captionText: "",
    messageType: "text",
    senderName: "Sasha",
  });

  assert.equal(result.sourcePerson, "Саша");
  assert.equal(result.suggestedAssignee, "Саша");
  assert.equal(result.suggestedDueDateLabel, "сегодня");
});
