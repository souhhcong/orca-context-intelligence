// Claude Code (and Qoder CLI, which logs the same way) and Codex transcripts
// as the step list the shared analyzer reads (see TranscriptStep in
// shared/antigravity-context/parser/types.mjs): one PLANNER_RESPONSE per
// model call, followed by one result step per tool call it made (in the
// order of its tool_calls), USER_INPUT for what the user typed, CHECKPOINT
// for a compaction, ERROR_MESSAGE for a failed request. Tool names and
// arguments are mapped to the analyzer's (view_file, run_command, ...) so
// it can attribute context to files, terminal, web and so on.
//
// Steps keep sizes, not text (`content_length`, `thinking_length`,
// `json_length`; tool arguments are cut to short strings): a transcript can
// run to tens of megabytes. Files are read incrementally, so a poll reads
// only what was appended since the last one.

import { IncrementalJsonlCache } from '../vendor/orca-turn-metrics/src/adapters/common.ts';
import { extractModelEffort } from '../shared/antigravity-context/parser/models.mjs';

/** Codex reasoning efforts the analyzer can read off a model name. */
const CODEX_EFFORTS = new Set(['minimal', 'low', 'medium', 'high', 'xhigh']);

// Prompt characters an attached image stands for (~1.5K tokens at the
// analyzer's 3.2 characters per token).
const IMAGE_CHARS = 4_800;
const MAX_ARG_CHARS = 400;
const MAX_USER_TEXT = 2_000;

function cutString(value, max = MAX_ARG_CHARS) {
  return typeof value === 'string' && value.length > max ? value.slice(0, max) : value;
}

/** A tool call the analyzer reads: mapped name, short args, and its real serialized size. */
function toolCall(name, args, raw) {
  const slim = {};
  for (const [key, value] of Object.entries(args || {})) {
    if (value == null) continue;
    slim[key] = typeof value === 'string' ? cutString(value) : value;
  }
  let jsonLength = 0;
  try {
    jsonLength = JSON.stringify(raw ?? { name, args }).length;
  } catch {
    jsonLength = 0;
  }
  return { name, args: slim, json_length: jsonLength };
}

/** Characters of tool output (text, or a fixed size per image). */
function outputLength(output) {
  if (typeof output === 'string') return output.length;
  if (Array.isArray(output)) {
    let n = 0;
    for (const part of output) {
      if (typeof part === 'string') n += part.length;
      else if (part && typeof part === 'object') {
        if (typeof part.text === 'string') n += part.text.length;
        else if (/image/.test(String(part.type || ''))) n += IMAGE_CHARS;
        else if (part.type === 'tool_reference') n += 200;
      }
    }
    return n;
  }
  if (output && typeof output === 'object') {
    if (typeof output.content === 'string' || Array.isArray(output.content)) return outputLength(output.content);
    if (typeof output.output === 'string') return output.output.length;
    try {
      return JSON.stringify(output).length;
    } catch {
      return 0;
    }
  }
  return 0;
}

const iso = (ts) => (typeof ts === 'string' && ts ? ts : undefined);

// ---- Claude Code ---------------------------------------------------------

/** Claude Code's tool call as the analyzer's. */
export function mapClaudeTool(name, input = {}) {
  const raw = { name, input };
  const i = input && typeof input === 'object' ? input : {};
  switch (name) {
    case 'Read': {
      const start = Number(i.offset) > 0 ? Number(i.offset) : null;
      const limit = Number(i.limit) > 0 ? Number(i.limit) : null;
      return toolCall('view_file', {
        AbsolutePath: i.file_path,
        StartLine: start ?? (limit ? 1 : undefined),
        EndLine: limit ? (start ?? 1) + limit - 1 : undefined
      }, raw);
    }
    case 'Write':
      return toolCall('write_file', { TargetFile: i.file_path }, raw);
    case 'Edit':
      return toolCall('replace_file_content', { TargetFile: i.file_path }, raw);
    case 'MultiEdit':
      return toolCall('multi_replace_file_content', { TargetFile: i.file_path }, raw);
    case 'NotebookEdit':
      return toolCall('edit_file', { TargetFile: i.notebook_path }, raw);
    case 'Bash':
      return toolCall('run_command', { CommandLine: i.command, toolSummary: i.description }, raw);
    case 'BashOutput':
    case 'KillShell':
    case 'KillBash':
    case 'TaskOutput':
    case 'TaskStop':
      return toolCall('command_status', {}, raw);
    case 'Glob':
      return toolCall('find_by_name', { Pattern: i.pattern, SearchPath: i.path }, raw);
    case 'Grep':
      return toolCall('grep_search', { Query: i.pattern, SearchPath: i.path }, raw);
    case 'LS':
      return toolCall('list_dir', { DirectoryPath: i.path }, raw);
    case 'WebSearch':
      return toolCall('search_web', { query: i.query }, raw);
    case 'WebFetch':
      return toolCall('read_url_content', { Url: i.url }, raw);
    case 'Skill':
      // The skill's SKILL.md joins the context (the analyzer's "Skills").
      return toolCall('view_file', { AbsolutePath: `skills/${i.skill || i.command || 'skill'}/SKILL.md` }, raw);
    case 'ToolSearch':
      // Loads deferred tool definitions: the tool set (prompt prefix) changes.
      return toolCall('load_tool', { Query: i.query }, raw);
    default:
      if (typeof name === 'string' && name.startsWith('mcp__')) {
        const [, server = '', ...rest] = name.split('__');
        return toolCall('call_mcp_tool', { ServerName: server, ToolName: rest.join('__') }, raw);
      }
      return toolCall(typeof name === 'string' && name ? name : 'tool', {}, raw);
  }
}

function claudeText(content) {
  if (typeof content === 'string') return { text: content, media: 0 };
  let text = '';
  let media = 0;
  for (const block of Array.isArray(content) ? content : []) {
    if (block?.type === 'text' && typeof block.text === 'string') text += (text ? '\n' : '') + block.text;
    else if (block?.type === 'image' || block?.type === 'document') media += 1;
  }
  return { text, media };
}

function createClaudeState() {
  return {
    steps: [],
    open: null,
    checkpoint: null,
    doneIds: new Set(),
    measured: 0,
    subagentLinks: [],
    autoCompacts: []
  };
}

function cloneOpen(open) {
  if (!open) return null;
  return {
    ...open,
    planner: { ...open.planner, tool_calls: open.planner.tool_calls.slice() },
    ids: open.ids.slice(),
    calls: new Map(open.calls),
    results: new Map([...open.results].map(([k, v]) => [k, { ...v }])),
    rows: new Set(open.rows)
  };
}

function cloneClaudeState(state) {
  return {
    ...state,
    steps: state.steps.slice(),
    open: cloneOpen(state.open),
    checkpoint: state.checkpoint ? { ...state.checkpoint } : null,
    doneIds: new Set(state.doneIds),
    subagentLinks: state.subagentLinks.slice(),
    autoCompacts: state.autoCompacts.slice()
  };
}

/** The planner step and one result per tool call, in call order. */
function openSteps(open) {
  const out = [open.planner];
  open.ids.forEach((id, index) => {
    const result = open.results.get(id);
    out.push({
      type: 'TOOL_RESULT',
      step_index: open.planner.step_index + index + 1,
      created_at: result?.created_at || open.planner.created_at,
      content_length: result?.length || 0
    });
  });
  return out;
}

function nextIndex(state) {
  return (state.steps.at(-1)?.step_index ?? -1) + 1;
}

function flushClaude(state) {
  if (state.checkpoint) {
    state.steps.push(state.checkpoint);
    state.checkpoint = null;
  }
  if (state.open) {
    state.steps.push(...openSteps(state.open));
    state.doneIds.add(state.open.id);
    if (state.doneIds.size > 256) state.doneIds.delete(state.doneIds.values().next().value);
    state.open = null;
  }
}

function feedClaudeLine(state, line) {
  let row;
  try {
    row = JSON.parse(line);
  } catch {
    return;
  }
  if (!row || typeof row !== 'object' || (row.isSidechain && !state.keepSidechain)) return;
  const ts = iso(row.timestamp);

  if (row.type === 'system' && row.subtype === 'compact_boundary') {
    flushClaude(state);
    const meta = row.compactMetadata || {};
    const pre = Number(meta.preTokens);
    if (meta.trigger === 'auto' && pre > 0) state.autoCompacts.push({ tokens: pre, at: ts || null });
    state.checkpoint = { type: 'CHECKPOINT', status: 'DONE', step_index: nextIndex(state), created_at: ts, content_length: 0 };
    return;
  }

  const msg = row.message && typeof row.message === 'object' ? row.message : null;
  if (!msg) return;

  if (row.type === 'user') {
    if (row.isCompactSummary) {
      if (state.checkpoint) state.checkpoint.content_length += claudeText(msg.content).text.length;
      return;
    }
    const blocks = Array.isArray(msg.content) ? msg.content : [];
    const results = blocks.filter((b) => b?.type === 'tool_result');
    if (results.length) {
      for (const block of results) {
        const open = state.open;
        if (!open || !open.ids.includes(block.tool_use_id)) continue;
        const prev = open.results.get(block.tool_use_id);
        open.results.set(block.tool_use_id, { created_at: prev?.created_at || ts, length: (prev?.length || 0) + outputLength(block.content) });
        const agentId = row.toolUseResult && typeof row.toolUseResult === 'object' ? row.toolUseResult.agentId : null;
        const call = open.calls.get(block.tool_use_id);
        if (typeof agentId === 'string' && /^[\w-]{6,64}$/.test(agentId) && call?.subagent) {
          state.subagentLinks.push({ ...call.subagent, id: agentId, turn: Math.max(1, state.measured), createdAt: ts || null });
        }
      }
      return;
    }
    const { text, media } = claudeText(msg.content);
    if (row.isMeta) {
      // A loaded skill's SKILL.md arrives as a meta message after the Skill call.
      const open = state.open;
      const skillId = open && open.ids.find((id) => open.calls.get(id)?.skill);
      if (skillId) {
        const prev = open.results.get(skillId);
        open.results.set(skillId, { created_at: prev?.created_at || ts, length: (prev?.length || 0) + text.length });
      }
      return;
    }
    if (!text && !media) return;
    flushClaude(state);
    state.steps.push({
      type: 'USER_INPUT',
      source: 'USER_EXPLICIT',
      step_index: nextIndex(state),
      created_at: ts,
      content: cutString(text, MAX_USER_TEXT),
      content_length: text.length,
      media: media ? Array.from({ length: media }, () => ({})) : undefined
    });
    return;
  }

  if (row.type !== 'assistant') return;
  if (msg.model === '<synthetic>') {
    if (row.isApiErrorMessage) {
      flushClaude(state);
      state.steps.push({ type: 'ERROR_MESSAGE', step_index: nextIndex(state), created_at: ts, content: 'API error' });
    }
    return;
  }
  const usage = msg.usage && typeof msg.usage === 'object' ? msg.usage : null;
  const id = String(msg.id || row.requestId || row.uuid || '');
  if (!usage || !id || state.doneIds.has(id)) return;
  if (!state.open || state.open.id !== id) {
    flushClaude(state);
    state.measured += 1;
    state.open = {
      id,
      planner: {
        type: 'PLANNER_RESPONSE',
        status: 'DONE',
        step_index: nextIndex(state),
        created_at: ts,
        model: typeof msg.model === 'string' ? msg.model : undefined,
        input_tokens: 0,
        cache_read_tokens: 0,
        output_tokens: 0,
        content_length: 0,
        thinking_length: 0,
        tool_calls: []
      },
      ids: [],
      calls: new Map(),
      results: new Map(),
      rows: new Set()
    };
  }
  const open = state.open;
  const planner = open.planner;
  const n = (v) => Math.max(0, Number(v) || 0);
  planner.input_tokens = Math.max(planner.input_tokens, n(usage.input_tokens) + n(usage.cache_creation_input_tokens));
  planner.cache_read_tokens = Math.max(planner.cache_read_tokens, n(usage.cache_read_input_tokens));
  planner.output_tokens = Math.max(planner.output_tokens, n(usage.output_tokens));
  const rowKey = String(row.uuid || '');
  if (rowKey && open.rows.has(rowKey)) return;
  if (rowKey) open.rows.add(rowKey);
  for (const block of Array.isArray(msg.content) ? msg.content : []) {
    if (block?.type === 'text' && typeof block.text === 'string') planner.content_length += block.text.length;
    else if (block?.type === 'thinking' && typeof block.thinking === 'string') planner.thinking_length += block.thinking.length;
    else if (block?.type === 'tool_use' && typeof block.id === 'string' && !open.calls.has(block.id)) {
      const mapped = mapClaudeTool(block.name, block.input);
      planner.tool_calls.push(mapped);
      open.ids.push(block.id);
      const input = block.input && typeof block.input === 'object' ? block.input : {};
      open.calls.set(block.id, {
        skill: block.name === 'Skill',
        subagent: block.name === 'Agent' || block.name === 'Task'
          ? { role: cutString(String(input.description || ''), 48), type: String(input.subagent_type || ''), model: String(input.model || '') }
          : null
      });
    }
  }
}

function claudeResult(state) {
  const view = cloneClaudeState(state);
  flushClaude(view);
  return { steps: view.steps, subagentLinks: view.subagentLinks, autoCompacts: view.autoCompacts };
}

// ---- Codex ---------------------------------------------------------------

const PATCH_PATH_RE = /\*\*\* (?:Update|Add|Delete) File: ((?:[^\n\\"'`]|\\(?!n))+)/;

/**
 * The shell command a Codex `exec` script runs: the string it passes to its
 * runner (`…)(\`cmd\`)`, `…)('cmd')`) or to exec_command (`cmd: "…"`).
 */
function execCommand(script) {
  const quoted = String.raw`(\`(?:[^\`\\]|\\.)*\`|'(?:[^'\\]|\\.)*'|"(?:[^"\\]|\\.)*")`;
  const m = script.match(new RegExp(String.raw`\)\s*\(\s*${quoted}\s*\)\s*;?\s*$`)) ||
    script.match(new RegExp(String.raw`\bcmd\s*:\s*${quoted}`));
  if (!m) return script.trim();
  const literal = m[1];
  if (literal[0] !== '`') {
    try {
      return JSON.parse(literal[0] === "'" ? `"${literal.slice(1, -1).replace(/\\'/g, "'").replace(/"/g, '\\"')}"` : literal);
    } catch {
      // Fall through to the raw text between the quotes.
    }
  }
  return literal.slice(1, -1);
}

/** Codex's tool call (function, custom, shell or web search) as the analyzer's. */
export function mapCodexTool(name, args = {}, rawInput = '') {
  const raw = { name, args, input: rawInput };
  const text = typeof rawInput === 'string' ? rawInput : '';
  if (name === 'apply_patch' || (name === 'exec' && /apply_patch/.test(text) && PATCH_PATH_RE.test(text))) {
    const path = (text.match(PATCH_PATH_RE)?.[1] || args.path || '').trim();
    return toolCall('replace_file_content', { TargetFile: path }, raw);
  }
  if (name === 'exec') {
    // The script runs commands through tools.exec_command; show the command it ran.
    const command = execCommand(text);
    if (/tools\.\w+__\w+\(/.test(text) && !/exec_command|`/.test(text)) {
      const [server, tool] = text.match(/tools\.(\w+?)__(\w+)\(/)?.slice(1) || [];
      return toolCall('call_mcp_tool', { ServerName: server, ToolName: tool }, raw);
    }
    return toolCall('run_command', { CommandLine: command.trim() }, raw);
  }
  if (name === 'shell' || name === 'local_shell' || name === 'container.exec') {
    // Codex runs commands as ["bash", "-lc", "<command>"]: label the command, not the shell.
    const argv = Array.isArray(args.command) ? args.command.map(String) : null;
    const wrapped = argv && argv.length === 3 && /^(?:\/\S*\/)?(?:ba|z|da)?sh$/.test(argv[0]) && /^-l?c$/.test(argv[1]);
    const cmd = wrapped ? argv[2] : argv ? argv.join(' ') : args.command;
    return toolCall('run_command', { CommandLine: cmd }, raw);
  }
  if (name === 'exec_command') return toolCall('run_command', { CommandLine: args.cmd ?? args.command }, raw);
  if (name === 'write_stdin') return toolCall('send_command_input', {}, raw);
  if (name === 'view_image') return toolCall('view_file', { AbsolutePath: args.path }, raw);
  if (name === 'web_search') return toolCall('search_web', { query: args.query }, raw);
  if (typeof name === 'string' && name.includes('__')) {
    const parts = name.replace(/^mcp__/, '').split('__');
    return toolCall('call_mcp_tool', { ServerName: parts[0], ToolName: parts.slice(1).join('__') }, raw);
  }
  return toolCall(typeof name === 'string' && name ? name : 'tool', {}, raw);
}

function createCodexState() {
  return {
    steps: [],
    last: null,
    pending: emptyPending(),
    model: '',
    seenTotals: new Set(),
    lastTotal: 0,
    sawUsageRecord: false
  };
}

function emptyPending() {
  return { created_at: undefined, content_length: 0, thinking_length: 0, tool_calls: [], ids: [], results: new Map() };
}

function clonePending(p) {
  return { ...p, tool_calls: p.tool_calls.slice(), ids: p.ids.slice(), results: new Map([...p.results].map(([k, v]) => [k, { ...v }])) };
}

function cloneCodexState(state) {
  return {
    ...state,
    steps: state.steps.slice(),
    last: state.last ? { ...state.last, planner: { ...state.last.planner }, ids: state.last.ids.slice(), results: new Map([...state.last.results].map(([k, v]) => [k, { ...v }])) } : null,
    pending: clonePending(state.pending),
    seenTotals: new Set(state.seenTotals)
  };
}

function flushCodex(state) {
  if (!state.last) return;
  state.steps.push(...openSteps(state.last));
  state.last = null;
}

function addCodexResult(state, callId, ts, length) {
  for (const group of [state.last, state.pending]) {
    if (group && group.ids.includes(callId)) {
      const prev = group.results.get(callId);
      group.results.set(callId, { created_at: prev?.created_at || ts, length: (prev?.length || 0) + length });
      return;
    }
  }
}

function addCodexCall(state, ts, id, mapped) {
  const p = state.pending;
  if (!p.created_at) p.created_at = ts;
  p.tool_calls.push(mapped);
  p.ids.push(id || `call-${p.ids.length}`);
}

// Context Codex adds as user messages: environment, AGENTS.md, permissions.
const CODEX_INJECTED_RE = /^(?:<environment_context|<user_instructions|<permissions|<INSTRUCTIONS|<turn_aborted|# AGENTS\.md)/;

function addCodexUserInput(state, ts, text, media) {
  if (!text && !media) return;
  const prev = state.steps.at(-1);
  if (!state.last && prev?.type === 'USER_INPUT' && prev.content === cutString(text, MAX_USER_TEXT)) return;
  flushCodex(state);
  state.steps.push({
    type: 'USER_INPUT',
    source: 'USER_EXPLICIT',
    step_index: nextIndex(state),
    created_at: ts,
    content: cutString(text, MAX_USER_TEXT),
    content_length: text.length,
    media: media ? Array.from({ length: media }, () => ({})) : undefined
  });
}

function feedCodexLine(state, line) {
  let row;
  try {
    row = JSON.parse(line);
  } catch {
    return;
  }
  const payload = row?.payload && typeof row.payload === 'object' ? row.payload : {};
  const ts = iso(row?.timestamp);

  if (row?.type === 'turn_context' && typeof payload.model === 'string') {
    // The analyzer reads reasoning effort from a model-name suffix
    // (gpt-x-high): a change of effort rewrites the prompt prefix, so the
    // cache miss after it is an effort switch, not an expiry.
    const effort = String(payload.effort || payload.collaboration_mode?.settings?.reasoning_effort || '').toLowerCase();
    state.model = CODEX_EFFORTS.has(effort) && !extractModelEffort(payload.model) ? `${payload.model}-${effort}` : payload.model;
    return;
  }
  if (row?.type === 'compacted') {
    flushCodex(state);
    let length = typeof payload.message === 'string' ? payload.message.length : 0;
    for (const item of Array.isArray(payload.replacement_history) ? payload.replacement_history : []) {
      length += outputLength(item?.content ?? item);
    }
    state.steps.push({ type: 'CHECKPOINT', status: 'DONE', step_index: nextIndex(state), created_at: ts, content_length: Math.max(1, length) });
    return;
  }

  let usage = null;
  let total = 0;
  if (row?.type === 'token_usage_record') {
    state.sawUsageRecord = true;
    usage = payload.usage;
    total = Number(payload.thread_token_usage?.total_tokens || 0);
  } else if (row?.type === 'event_msg' && payload.type === 'token_count') {
    // Newer logs record each call twice, token_usage_record first, and the
    // two running totals part after a compaction: keep the first kind only.
    if (state.sawUsageRecord) return;
    usage = payload.info?.last_token_usage;
    total = Number(payload.info?.total_token_usage?.total_tokens || 0);
  }
  if (usage && typeof usage === 'object') {
    // Each call is logged by token_usage_record and token_count alike, and
    // token_count repeats (e.g. on rate-limit updates): one call per total.
    if (total > 0 && (state.seenTotals.has(total) || state.lastTotal === total)) return;
    if (total > 0) {
      state.seenTotals.add(total);
      state.lastTotal = total;
    }
    const n = (v) => Math.max(0, Number(v) || 0);
    const cached = n(usage.cached_input_tokens);
    const p = state.pending;
    flushCodex(state);
    state.last = {
      planner: {
        type: 'PLANNER_RESPONSE',
        status: 'DONE',
        step_index: nextIndex(state),
        created_at: p.created_at || ts,
        model: state.model || undefined,
        input_tokens: Math.max(0, n(usage.input_tokens) - cached) + n(usage.cache_write_input_tokens),
        cache_read_tokens: cached,
        output_tokens: Math.max(n(usage.output_tokens), n(usage.reasoning_output_tokens)),
        content_length: p.content_length,
        thinking_length: p.thinking_length,
        tool_calls: p.tool_calls
      },
      ids: p.ids,
      results: p.results
    };
    state.pending = emptyPending();
    return;
  }

  if (row?.type === 'event_msg') {
    if (payload.type === 'user_message') {
      const text = typeof payload.message === 'string' ? payload.message : '';
      const media = (Array.isArray(payload.images) ? payload.images.length : 0) + (Array.isArray(payload.local_images) ? payload.local_images.length : 0);
      addCodexUserInput(state, ts, text, media);
    } else if (payload.type === 'error' || payload.type === 'stream_error') {
      flushCodex(state);
      state.steps.push({ type: 'ERROR_MESSAGE', step_index: nextIndex(state), created_at: ts, content: 'API error' });
    }
    return;
  }

  if (row?.type !== 'response_item') return;
  const p = state.pending;
  switch (payload.type) {
    case 'message':
      if (payload.role === 'assistant') {
        if (!p.created_at) p.created_at = ts;
        p.content_length += outputLength(payload.content);
      } else if (payload.role === 'user') {
        // Newer logs have only this record for what the user typed; older
        // ones also an event_msg user_message (the duplicate is dropped).
        let text = '';
        let media = 0;
        for (const part of Array.isArray(payload.content) ? payload.content : []) {
          if (typeof part?.text === 'string') text += (text ? '\n' : '') + part.text;
          else if (/image/.test(String(part?.type || ''))) media += 1;
        }
        if (!CODEX_INJECTED_RE.test(text.trimStart())) addCodexUserInput(state, ts, text, media);
      }
      return;
    case 'reasoning': {
      if (!p.created_at) p.created_at = ts;
      for (const part of Array.isArray(payload.summary) ? payload.summary : []) {
        if (typeof part?.text === 'string') p.thinking_length += part.text.length;
      }
      return;
    }
    case 'function_call': {
      let args = {};
      try {
        args = typeof payload.arguments === 'string' ? JSON.parse(payload.arguments) : payload.arguments || {};
      } catch {
        args = {};
      }
      addCodexCall(state, ts, payload.call_id, mapCodexTool(payload.name, args && typeof args === 'object' ? args : {}, payload.arguments));
      return;
    }
    case 'custom_tool_call':
      addCodexCall(state, ts, payload.call_id, mapCodexTool(payload.name, {}, payload.input));
      return;
    case 'local_shell_call':
      addCodexCall(state, ts, payload.call_id, mapCodexTool('local_shell', { command: payload.action?.command }, ''));
      return;
    case 'web_search_call':
      addCodexCall(state, ts, payload.id, mapCodexTool('web_search', { query: payload.action?.query }, ''));
      return;
    case 'function_call_output':
    case 'custom_tool_call_output':
    case 'local_shell_call_output':
      addCodexResult(state, payload.call_id, ts, outputLength(payload.output));
      return;
    default:
      return;
  }
}

function codexResult(state) {
  const view = cloneCodexState(state);
  flushCodex(view);
  return { steps: view.steps, subagentLinks: [], autoCompacts: [] };
}

// ---- Entry point ---------------------------------------------------------

const claudeCache = new IncrementalJsonlCache({
  maxEntries: 32,
  createState: createClaudeState,
  cloneState: cloneClaudeState,
  feedLine: feedClaudeLine,
  buildResult: (state) => claudeResult(state)
});

// A subagent's own transcript, every line of which is marked as a sidechain.
const claudeChildCache = new IncrementalJsonlCache({
  maxEntries: 48,
  createState: () => ({ ...createClaudeState(), keepSidechain: true }),
  cloneState: cloneClaudeState,
  feedLine: feedClaudeLine,
  buildResult: (state) => claudeResult(state)
});

const codexCache = new IncrementalJsonlCache({
  maxEntries: 16,
  createState: createCodexState,
  cloneState: cloneCodexState,
  feedLine: feedCodexLine,
  buildResult: (state) => codexResult(state)
});

/** Sources whose transcripts convert to analyzer steps. */
export const STEP_SOURCES = new Set(['claude', 'qoder', 'codex']);

/**
 * The analyzer steps of a session's transcript, with what the steps alone
 * do not carry: subagent runs it started and the context sizes at which the
 * agent compacted on its own. Null when the source is not supported or the
 * file cannot be read.
 * @param {'claude' | 'qoder' | 'codex' | string} source
 * @param {string} filePath
 * @returns {{ steps: object[], subagentLinks: object[], autoCompacts: Array<{ tokens: number, at: string | null }> } | null}
 */
export function readTranscriptSteps(source, filePath, { subagent = false } = {}) {
  if (!filePath) return null;
  if (source === 'claude' || source === 'qoder') return (subagent ? claudeChildCache : claudeCache).parse(filePath, 0);
  if (source === 'codex') return codexCache.parse(filePath, 0);
  return null;
}
