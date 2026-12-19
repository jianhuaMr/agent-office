/**
 * `--fresh-ids` of scripts/replay.mjs (unit-tested in tests/unit/scripts/replayIds.test.ts):
 * give the message, turn and tool ids of one replay a suffix of their own, so the same fixture
 * replayed again into the same session reads as new turns, as it would from Claude Code. The
 * parser remembers which message ids already ended a turn (`turn.end` is deduplicated per
 * message id); without this, a second replay of a fixture into a session never ends its turn and
 * the person looks busy forever. Session ids, agent ids (subagent files) and everything else are
 * left as they are.
 */

/** keys whose string value is the identity of a record, message or tool call */
const ID_KEYS = new Set(['uuid', 'parentUuid', 'leafUuid', 'logicalParentUuid', 'requestId', 'messageId', 'promptId', 'turnPromptId', 'commandUuid', 'tool_use_id', 'toolUseID', 'sourceToolUseID', 'sourceToolAssistantUUID']);
/** objects whose own `id` is such an identity: an API message, a tool call */
const ID_TYPES = new Set(['message', 'tool_use', 'server_tool_use']);

/**
 * A copy of `value` with every identity string suffixed with `-<tag>` (same tag → same result,
 * so references inside one replay still match).
 * @param {unknown} value
 * @param {string} tag
 * @returns {unknown}
 */
export function freshIds(value, tag) {
  if (Array.isArray(value)) return value.map((v) => freshIds(v, tag));
  if (!value || typeof value !== 'object') return value;
  /** @type {Record<string, unknown>} */
  const src = /** @type {Record<string, unknown>} */ (value);
  /** @type {Record<string, unknown>} */
  const out = {};
  const ownId = typeof src.type === 'string' && ID_TYPES.has(src.type);
  for (const [k, v] of Object.entries(src)) {
    if (typeof v === 'string' && v && (ID_KEYS.has(k) || (k === 'id' && ownId))) out[k] = `${v}-${tag}`;
    else out[k] = freshIds(v, tag);
  }
  return out;
}
