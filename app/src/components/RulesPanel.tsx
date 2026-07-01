import { useState } from "react";
import type { Rule } from "../pipeline/rules";
import { BUILTIN_RULES } from "../pipeline/rules";
import { validateRule } from "../project";

/** Built-ins are identified by NAME: a rule whose name matches a built-in
 * can be disabled (or even edited) but never deleted, so "Restore built-ins"
 * always has a stable anchor. Renaming a built-in effectively forks it —
 * the original then counts as missing and can be restored. */
const BUILTIN_NAMES = new Set(BUILTIN_RULES.map((r) => r.name));

const NEW_RULE_TEMPLATE = JSON.stringify(
  {
    name: "My rule",
    match: "^(Note):",
    scope: "paragraph-start",
    action: { bold: "$1:" },
    enabled: true,
  },
  null,
  2,
);

interface RulesPanelProps {
  rules: Rule[];
  onRulesChange: (rules: Rule[]) => void;
}

/** Compact human summary of a rule's action, e.g. `bold "$1:"` or `strip`. */
function actionSummary(action: Rule["action"]): string {
  const parts: string[] = [];
  if (action.strip) parts.push("strip");
  if (action.heading) parts.push(`heading ${action.heading}`);
  if (action.bold !== undefined) parts.push(`bold ${JSON.stringify(action.bold)}`);
  if (action.italic !== undefined) parts.push(`italic ${JSON.stringify(action.italic)}`);
  return parts.join(", ") || "no-op";
}

function RulesPanel({ rules, onRulesChange }: RulesPanelProps) {
  /** Index of the rule whose JSON is open in the editor, or "new". */
  const [editing, setEditing] = useState<number | "new" | null>(null);
  const [draft, setDraft] = useState("");
  const [draftError, setDraftError] = useState<string | null>(null);

  const openEditor = (target: number | "new") => {
    setEditing(target);
    setDraftError(null);
    setDraft(target === "new" ? NEW_RULE_TEMPLATE : JSON.stringify(rules[target], null, 2));
  };

  const closeEditor = () => {
    setEditing(null);
    setDraftError(null);
  };

  const handleDraftSave = () => {
    let parsed: unknown;
    try {
      parsed = JSON.parse(draft);
    } catch (err) {
      setDraftError(`Invalid JSON: ${err instanceof Error ? err.message : String(err)}`);
      return;
    }
    const error = validateRule(parsed);
    if (error) {
      setDraftError(error);
      return;
    }
    const rule = parsed as Rule;
    if (editing === "new") {
      onRulesChange([...rules, rule]);
    } else if (typeof editing === "number") {
      const next = rules.slice();
      next[editing] = rule;
      onRulesChange(next);
    }
    closeEditor();
  };

  const handleToggle = (i: number) => {
    const next = rules.slice();
    const wasEnabled = next[i].enabled !== false; // enabled defaults to true
    next[i] = { ...next[i], enabled: !wasEnabled };
    onRulesChange(next);
  };

  const handleDelete = (i: number) => {
    if (BUILTIN_NAMES.has(rules[i].name)) return; // built-ins are permanent
    onRulesChange(rules.filter((_, idx) => idx !== i));
    if (editing === i) closeEditor();
  };

  /** Re-add any built-in rules that were renamed away; user rules are kept. */
  const handleRestoreBuiltins = () => {
    const missing = BUILTIN_RULES.filter((b) => !rules.some((r) => r.name === b.name));
    if (missing.length > 0) onRulesChange([...rules, ...missing]);
  };

  return (
    <aside className="rules-panel" aria-label="Recompose rules">
      <div className="rules-panel-header">
        <h2 className="rules-panel-title">Rules</h2>
        <button
          type="button"
          className="rules-panel-btn"
          onClick={handleRestoreBuiltins}
          title="Re-add any missing built-in rules (user rules are kept)"
        >
          Restore built-ins
        </button>
      </div>

      <div className="rules-list">
        {rules.map((rule, i) => {
          const isBuiltin = BUILTIN_NAMES.has(rule.name);
          return (
            <div className="rule-item" key={`${rule.name}-${i}`}>
              <div className="rule-item-head">
                <label className="rule-enable">
                  <input
                    type="checkbox"
                    checked={rule.enabled !== false}
                    onChange={() => handleToggle(i)}
                    aria-label={`Enable rule ${rule.name}`}
                  />
                  <span className="rule-name">{rule.name}</span>
                </label>
                {isBuiltin && <span className="rule-builtin-tag">built-in</span>}
              </div>
              <div className="rule-summary">
                <span className="rule-scope">{rule.scope}</span>
                <span className="rule-action">{actionSummary(rule.action)}</span>
              </div>
              <code className="rule-match" title="Regex applied to paragraph text">
                {rule.match}
              </code>
              <div className="rule-item-actions">
                <button type="button" className="rules-panel-btn" onClick={() => openEditor(i)}>
                  Edit
                </button>
                <button
                  type="button"
                  className="rules-panel-btn"
                  onClick={() => handleDelete(i)}
                  disabled={isBuiltin}
                  title={
                    isBuiltin
                      ? "Built-in rules can be disabled but not deleted"
                      : "Delete this rule"
                  }
                >
                  Delete
                </button>
              </div>
              {editing === i && (
                <div className="rule-editor">
                  <textarea
                    className="rule-editor-text"
                    value={draft}
                    onChange={(e) => setDraft(e.target.value)}
                    rows={8}
                    spellCheck={false}
                    aria-label={`Edit rule ${rule.name} as JSON`}
                  />
                  {draftError && <p className="rule-editor-error">{draftError}</p>}
                  <div className="rule-item-actions">
                    <button type="button" className="rules-panel-btn" onClick={handleDraftSave}>
                      Validate + Save
                    </button>
                    <button type="button" className="rules-panel-btn" onClick={closeEditor}>
                      Cancel
                    </button>
                  </div>
                </div>
              )}
            </div>
          );
        })}

        {editing === "new" ? (
          <div className="rule-editor">
            <textarea
              className="rule-editor-text"
              value={draft}
              onChange={(e) => setDraft(e.target.value)}
              rows={8}
              spellCheck={false}
              aria-label="New rule JSON"
            />
            {draftError && <p className="rule-editor-error">{draftError}</p>}
            <div className="rule-item-actions">
              <button type="button" className="rules-panel-btn" onClick={handleDraftSave}>
                Validate + Save
              </button>
              <button type="button" className="rules-panel-btn" onClick={closeEditor}>
                Cancel
              </button>
            </div>
          </div>
        ) : (
          <button type="button" className="rules-panel-btn rules-add-btn" onClick={() => openEditor("new")}>
            + Add rule
          </button>
        )}
      </div>

      <p className="rules-panel-footer">
        Rule changes apply to the <strong>next</strong> "Send to editor" — content already in the
        editor is not reprocessed. Built-in rules can be disabled but not deleted.
      </p>
    </aside>
  );
}

export default RulesPanel;
