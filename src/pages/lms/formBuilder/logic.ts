/**
 * Evaluation of a form's "If field X equals Y, then …" rules, shared by the
 * builder's preview and the employee's fill-in screen so the two can't drift.
 * The backend applies the same hide/show semantics on submit.
 */
import type { LogicRule } from "./types";

export type FieldAnswer = string | string[];
export type FieldAnswers = Record<string, FieldAnswer>;

export function isAnswerEmpty(value: FieldAnswer | undefined): boolean {
  if (value === undefined) return true;
  return Array.isArray(value) ? value.length === 0 : value.trim() === "";
}

export function answerEquals(value: FieldAnswer | undefined, expected: string | undefined): boolean {
  if (expected === undefined || value === undefined || isAnswerEmpty(value)) return false;
  return Array.isArray(value) ? value.includes(expected) : value === expected;
}

function evaluateOnce(logic: LogicRule[], answers: FieldAnswers) {
  const hidden = new Set<string>();
  const flagged = new Set<string>();
  const followups = new Set<string>();
  let skipTarget: string | null = null;
  for (const rule of logic) {
    if (!answerEquals(answers[rule.sourceFieldId], rule.condition.equals)) continue;
    for (const action of rule.actions) {
      if (action.type === "hide") hidden.add(action.targetId);
      if (action.type === "show") hidden.delete(action.targetId);
      if (action.type === "flag") flagged.add(rule.sourceFieldId);
      if (action.type === "require_followup") followups.add(action.fieldId);
      if (action.type === "skip_to") skipTarget ??= action.targetPageId;
    }
  }
  return { hidden, flagged, followups, skipTarget };
}

/** Repeats until stable, so a hidden field's leftover answer can't drive other rules. */
export function evaluateLogic(logic: LogicRule[], answers: FieldAnswers) {
  let result = evaluateOnce(logic, answers);
  for (let pass = 0; pass < 4; pass += 1) {
    const visible = Object.fromEntries(Object.entries(answers).filter(([id]) => !result.hidden.has(id)));
    const next = evaluateOnce(logic, visible);
    const stable = next.hidden.size === result.hidden.size && Array.from(next.hidden).every((id) => result.hidden.has(id));
    result = next;
    if (stable) break;
  }
  return result;
}
