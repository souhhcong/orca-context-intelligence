import { execFile, spawn } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { refreshAccountUsage } from '../shared/antigravity-context/parser.mjs';

const CODEX_QUOTA_TTL_MS = 60_000;
const CODEX_QUOTA_ERROR_BACKOFF_MS = 60_000;
const CODEX_REQUEST_TIMEOUT_MS = 12_000;
const ACCOUNT_QUOTA_TTL_MS = 60_000;
const ACCOUNT_QUOTA_ERROR_BACKOFF_MS = 60_000;
const ACCOUNT_QUOTA_REQUEST_TIMEOUT_MS = 8_000;
const execFileAsync = promisify(execFile);

const accountQuotaStates = new Map();
const ACCOUNT_QUOTA_REQUESTS = Object.freeze({
  claude: fetchClaudeQuota,
  codex: refreshCodexQuota,
  copilot: fetchCopilotQuota,
  gemini: fetchGeminiQuota,
  kimi: fetchKimiQuota
});

const QUOTA_CAPABILITIES = Object.freeze({
  antigravity: {
    native: true,
    reason: ''
  },
  claude: {
    native: true,
    reason: 'Claude quota requires a saved Claude Code account login.'
  },
  codex: {
    native: true,
    reason: 'Quota requires Codex to be installed and signed in.'
  },
  gemini: {
    native: true,
    reason: 'Gemini quota requires a saved Gemini CLI login and an eligible Code Assist project.'
  },
  copilot: {
    native: true,
    reason: 'Copilot quota requires an authenticated GitHub CLI account.'
  },
  opencode: {
    native: false,
    reason: 'OpenCode quota depends on the configured model provider; OpenCode has no single account quota.'
  },
  pi: {
    native: false,
    reason: 'pi quota depends on the configured model provider; pi has no single account quota.'
  },
  'qwen-code': {
    native: false,
    reason: 'Qwen Code quota is not available through a stable read-only worker interface.'
  },
  kimi: {
    native: true,
    reason: 'Kimi quota requires a saved Kimi Code account login.'
  },
  hermes: {
    native: false,
    reason: 'Hermes quota depends on the configured model provider; Hermes has no single account quota.'
  }
});

let codexQuotaState = {
  data: null,
  fetchedAtMs: 0,
  lastErrorAtMs: 0,
  inFlight: null
};

function sourceFromConversationId(conversationId) {
  if (typeof conversationId !== 'string') return '';
  const separator = conversationId.indexOf('|');
  return separator > 0 ? conversationId.slice(0, separator) : '';
}

function normalizeWindow(window, nowMs) {
  if (!window || !Number.isFinite(window.usedPercent)) return null;
  const usedFraction = Math.max(0, Math.min(1, window.usedPercent / 100));
  const resetTimeMs = Number.isFinite(window.resetsAt) ? window.resetsAt * 1000 : null;
  return {
    remainingFraction: 1 - usedFraction,
    usedFraction,
    resetTimeMs,
    windowStartMs: Number.isFinite(window.windowDurationMins) && resetTimeMs != null
      ? resetTimeMs - window.windowDurationMins * 60_000
      : null,
    description: '',
    expired: resetTimeMs != null && resetTimeMs <= nowMs,
    source: 'native'
  };
}

export function normalizeCodexQuotaResponse(response, nowMs = Date.now()) {
  const limitsById = response?.rateLimitsByLimitId;
  const rateLimits = limitsById?.codex || response?.rateLimits ||
    (limitsById && Object.values(limitsById).find((value) => value && typeof value === 'object'));
  if (!rateLimits || typeof rateLimits !== 'object') return null;

  const fiveHour = normalizeWindow(rateLimits.primary, nowMs);
  const weekly = normalizeWindow(rateLimits.secondary, nowMs);
  if (!fiveHour && !weekly) return null;
  return {
    group: 'codex',
    groupName: typeof rateLimits.limitName === 'string' && rateLimits.limitName
      ? rateLimits.limitName
      : 'Codex',
    fetchedAtMs: nowMs,
    fiveHour,
    weekly
  };
}

function parsedCredential(value) {
  if (!value) return null;
  try {
    return JSON.parse(value);
  } catch {
    return null;
  }
}

function readCredentialFile(filePath) {
  try {
    return parsedCredential(readFileSync(filePath, 'utf8'));
  } catch {
    return null;
  }
}

async function readKeychainCredential(service, account = '') {
  if (process.platform !== 'darwin') return null;
  const args = ['find-generic-password', '-s', service];
  if (account) args.push('-a', account);
  args.push('-w');
  try {
    const { stdout } = await execFileAsync(
      'security',
      args,
      { timeout: 3_000, maxBuffer: 256 * 1024, windowsHide: true }
    );
    return parsedCredential(stdout.trim());
  } catch {
    return null;
  }
}

function oauthAccessToken(credentials) {
  return credentials?.claudeAiOauth?.accessToken ||
    credentials?.oauth?.accessToken ||
    credentials?.token?.accessToken ||
    credentials?.accessToken ||
    credentials?.access_token ||
    null;
}

async function claudeAccessToken() {
  const credentials = readCredentialFile(join(homedir(), '.claude', '.credentials.json')) ||
    await readKeychainCredential('Claude Code-credentials');
  const token = oauthAccessToken(credentials);
  if (!token) throw new Error('No Claude Code OAuth credentials were found.');
  return token;
}

async function kimiAccessToken() {
  const credentials = readCredentialFile(join(homedir(), '.kimi', 'credentials', 'kimi-code.json')) ||
    await readKeychainCredential('kimi-code', 'oauth/kimi-code');
  const token = oauthAccessToken(credentials);
  if (!token) throw new Error('No Kimi Code OAuth credentials were found.');
  return token;
}

async function requestJson(url, { method = 'GET', headers = {}, body, timeoutMs = ACCOUNT_QUOTA_REQUEST_TIMEOUT_MS } = {}) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const response = await fetch(url, {
      method,
      headers,
      redirect: 'error',
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      signal: controller.signal
    });
    if (!response.ok) throw new Error(`Quota endpoint returned HTTP ${response.status}.`);
    return await response.json();
  } finally {
    clearTimeout(timer);
  }
}

function parseResetTime(value) {
  if (typeof value === 'number' && Number.isFinite(value)) {
    return value > 10_000_000_000 ? value : value * 1000;
  }
  if (typeof value !== 'string' || !value) return null;
  const parsed = Date.parse(value);
  return Number.isFinite(parsed) ? parsed : null;
}

function fraction(value) {
  if (value == null || value === '') return null;
  const number = Number(value);
  if (!Number.isFinite(number)) return null;
  return Math.max(0, Math.min(1, number > 1 ? number / 100 : number));
}

function percentage(value) {
  if (value == null || value === '') return null;
  const number = Number(value);
  return Number.isFinite(number) ? Math.max(0, Math.min(1, number / 100)) : null;
}

function usageWindow(label, { usedFraction, remainingFraction, resetTimeMs = null }) {
  const used = fraction(usedFraction);
  const remaining = fraction(remainingFraction);
  if (used == null && remaining == null) return null;
  const usedValue = used ?? 1 - remaining;
  const remainingValue = remaining ?? 1 - usedValue;
  return {
    label,
    usedFraction: usedValue,
    remainingFraction: remainingValue,
    resetTimeMs,
    expired: resetTimeMs != null && resetTimeMs <= Date.now(),
    source: 'native'
  };
}

export function normalizeClaudeQuotaResponse(response, nowMs = Date.now()) {
  if (!response || typeof response !== 'object') return null;
  const entries = [
    ['5h', response.five_hour],
    ['7d', response.seven_day],
    ['7d Sonnet', response.seven_day_sonnet],
    ['7d Opus', response.seven_day_opus],
    ['7d OAuth apps', response.seven_day_oauth_apps]
  ];
  const windows = entries.map(([label, bucket]) => {
    if (!bucket || typeof bucket !== 'object') return null;
    return usageWindow(label, {
      usedFraction: percentage(bucket.utilization),
      resetTimeMs: parseResetTime(bucket.resets_at ?? bucket.reset_at)
    });
  }).filter(Boolean);
  if (!windows.length) return null;
  return { groupName: 'Claude Code', fetchedAtMs: nowMs, windows };
}

async function fetchClaudeQuota() {
  const token = await claudeAccessToken();
  const response = await requestJson('https://api.anthropic.com/api/oauth/usage', {
    headers: {
      authorization: `Bearer ${token}`,
      'anthropic-beta': 'oauth-2025-04-20',
      'user-agent': 'claude-code'
    }
  });
  const quota = normalizeClaudeQuotaResponse(response);
  if (!quota) throw new Error('Claude account did not return quota windows.');
  return quota;
}

async function geminiAccessToken() {
  const credentials = readCredentialFile(join(homedir(), '.gemini', 'oauth_creds.json')) ||
    await readKeychainCredential('gemini-cli-oauth', 'main-account');
  const token = oauthAccessToken(credentials);
  if (!token) throw new Error('No Gemini CLI OAuth credentials were found.');
  return token;
}

export function normalizeGeminiQuotaResponse(response, nowMs = Date.now()) {
  const windows = (Array.isArray(response?.buckets) ? response.buckets : [])
    .map((bucket) => {
      if (!bucket || typeof bucket !== 'object') return null;
      const remainingFraction = fraction(bucket.remainingFraction);
      if (remainingFraction == null) return null;
      return usageWindow(String(bucket.modelId || 'Gemini'), {
        remainingFraction,
        resetTimeMs: parseResetTime(bucket.resetTime ?? bucket.resetTimeMs)
      });
    })
    .filter(Boolean);
  if (!windows.length) return null;
  return { groupName: 'Gemini CLI', fetchedAtMs: nowMs, windows };
}

async function fetchGeminiQuota() {
  const token = await geminiAccessToken();
  const headers = {
    authorization: `Bearer ${token}`,
    'content-type': 'application/json'
  };
  const projectId = process.env.GOOGLE_CLOUD_PROJECT || process.env.GOOGLE_CLOUD_PROJECT_ID || '';
  let project = projectId;
  if (!project) {
    const setup = await requestJson('https://cloudcode-pa.googleapis.com/v1internal:loadCodeAssist', {
      method: 'POST',
      headers,
      body: {
        metadata: {
          ideType: 'IDE_UNSPECIFIED',
          platform: 'PLATFORM_UNSPECIFIED',
          pluginType: 'GEMINI'
        },
        mode: 'HEALTH_CHECK'
      }
    });
    const configuredProject = setup?.cloudaicompanionProject;
    project = typeof configuredProject === 'string'
      ? configuredProject
      : configuredProject?.id || '';
  }
  if (!project) throw new Error('Gemini Code Assist did not provide a quota project.');
  const response = await requestJson('https://cloudcode-pa.googleapis.com/v1internal:retrieveUserQuota', {
    method: 'POST',
    headers,
    body: { project }
  });
  const quota = normalizeGeminiQuotaResponse(response);
  if (!quota) throw new Error('Gemini Code Assist did not return quota windows.');
  return quota;
}

function toCount(value) {
  if (value == null || value === '') return null;
  const number = Number(value);
  return Number.isFinite(number) && number >= 0 ? number : null;
}

function kimiUsageWindow(label, details) {
  if (!details || typeof details !== 'object') return null;
  const limit = toCount(details.limit);
  const used = toCount(details.used);
  const remaining = toCount(details.remaining);
  let usedFraction = fraction(details.used_fraction ?? details.usedFraction);
  let remainingFraction = fraction(details.remaining_fraction ?? details.remainingFraction);
  if (usedFraction == null && remainingFraction == null && limit > 0) {
    if (used != null) usedFraction = used / limit;
    else if (remaining != null) remainingFraction = remaining / limit;
  }
  const resetTimeMs = parseResetTime(
    details.reset_at ?? details.resetAt ?? details.reset_time ?? details.resetTime
  );
  return usageWindow(label, { usedFraction, remainingFraction, resetTimeMs });
}

export function normalizeKimiQuotaResponse(response, nowMs = Date.now()) {
  if (!response || typeof response !== 'object') return null;
  const windows = [];
  const summary = kimiUsageWindow('Account usage', response.usage);
  if (summary) windows.push(summary);
  for (const [index, item] of (Array.isArray(response.limits) ? response.limits : []).entries()) {
    if (!item || typeof item !== 'object') continue;
    const detail = item.detail && typeof item.detail === 'object' ? item.detail : item;
    const window = item.window && typeof item.window === 'object' ? item.window : {};
    const duration = toCount(window.duration ?? item.duration ?? detail.duration);
    const unit = String(window.timeUnit ?? item.timeUnit ?? detail.timeUnit ?? '').toLowerCase();
    const durationLabel = duration
      ? `${duration}${unit.includes('minute') ? 'm' : unit.includes('hour') ? 'h' : unit.includes('day') ? 'd' : 's'}`
      : `Limit ${index + 1}`;
    const label = String(item.name || item.title || item.scope || detail.name || detail.title || durationLabel);
    const usage = kimiUsageWindow(label, detail);
    if (usage) windows.push(usage);
  }
  if (!windows.length) return null;
  return { groupName: 'Kimi Code', fetchedAtMs: nowMs, windows };
}

async function fetchKimiQuota() {
  const token = await kimiAccessToken();
  const response = await requestJson('https://api.kimi.com/coding/v1/usages', {
    headers: { authorization: `Bearer ${token}` }
  });
  const quota = normalizeKimiQuotaResponse(response);
  if (!quota) throw new Error('Kimi Code did not return quota windows.');
  return quota;
}

export function normalizeCopilotQuotaResponse(response, nowMs = Date.now()) {
  const snapshots = response?.quota_snapshots;
  if (!snapshots || typeof snapshots !== 'object') return null;
  const windows = [];
  for (const [key, value] of Object.entries(snapshots)) {
    if (!value || typeof value !== 'object') continue;
    const remaining = percentage(value.percent_remaining);
    const entitlement = toCount(value.entitlement);
    const remainingCount = toCount(value.remaining);
    const usedFraction = remaining == null && entitlement > 0 && remainingCount != null
      ? 1 - remainingCount / entitlement
      : remaining == null
        ? null
        : 1 - remaining;
    const resetTimeMs = parseResetTime(value.reset_date ?? value.quota_reset_date ?? value.reset_at);
    const window = usageWindow(
      String(value.display_name || key).replaceAll('_', ' '),
      { usedFraction, remainingFraction: remaining, resetTimeMs }
    );
    if (window) windows.push(window);
  }
  if (!windows.length) return null;
  return { groupName: 'GitHub Copilot', fetchedAtMs: nowMs, windows };
}

async function fetchCopilotQuota() {
  let result;
  try {
    ({ stdout: result } = await execFileAsync(
      'gh',
      ['api', 'copilot_internal/user'],
      { timeout: ACCOUNT_QUOTA_REQUEST_TIMEOUT_MS, maxBuffer: 1024 * 1024, windowsHide: true }
    ));
  } catch {
    throw new Error('Could not read Copilot quota using the authenticated GitHub CLI.');
  }
  let payload;
  try {
    payload = JSON.parse(result);
  } catch {
    throw new Error('GitHub returned an invalid Copilot quota response.');
  }
  const quota = normalizeCopilotQuotaResponse(payload);
  if (!quota) throw new Error('GitHub did not return Copilot quota windows.');
  return quota;
}

function requestCodexRateLimits({ spawnProcess = spawn, timeoutMs = CODEX_REQUEST_TIMEOUT_MS } = {}) {
  return new Promise((resolve, reject) => {
    let child;
    try {
      child = spawnProcess('codex', ['app-server', '--stdio'], {
        stdio: ['pipe', 'pipe', 'ignore'],
        windowsHide: true
      });
    } catch (error) {
      reject(error);
      return;
    }

    let settled = false;
    let buffer = '';
    const pending = new Map();
    const timer = setTimeout(() => finish(new Error('Codex quota request timed out.')), timeoutMs);

    const finish = (error, result) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      for (const waiter of pending.values()) waiter.reject(error || new Error('Codex app-server closed.'));
      pending.clear();
      if (error) {
        child.kill();
        reject(error);
      } else {
        child.stdin.end();
        child.kill();
        resolve(result);
      }
    };

    const sendRequest = (id, method, params) => new Promise((resolveRequest, rejectRequest) => {
      pending.set(id, { resolve: resolveRequest, reject: rejectRequest });
      const request = { id, method, params };
      child.stdin.write(`${JSON.stringify(request)}\n`, (error) => {
        if (error) {
          pending.delete(id);
          rejectRequest(error);
        }
      });
    });

    child.on('error', (error) => finish(error));
    child.on('close', (code) => {
      if (!settled) finish(new Error(`Codex app-server exited before replying${code == null ? '' : ` (${code})`}.`));
    });
    child.stdout.on('data', (chunk) => {
      buffer += chunk.toString();
      if (buffer.length > 1024 * 1024) {
        finish(new Error('Codex app-server response exceeded the size limit.'));
        return;
      }
      let newline;
      while ((newline = buffer.indexOf('\n')) >= 0) {
        const line = buffer.slice(0, newline);
        buffer = buffer.slice(newline + 1);
        if (!line.trim()) continue;
        let message;
        try {
          message = JSON.parse(line);
        } catch {
          finish(new Error('Codex app-server returned invalid JSON.'));
          return;
        }
        if (!Number.isInteger(message?.id)) continue;
        const waiter = pending.get(message.id);
        if (!waiter) continue;
        pending.delete(message.id);
        if (message.error) {
          waiter.reject(new Error(message.error.message || 'Codex app-server request failed.'));
        } else {
          waiter.resolve(message.result);
        }
      }
    });

    void (async () => {
      try {
        await sendRequest(1, 'initialize', {
          clientInfo: { name: 'orca-context-intelligence', version: '0.2.0' },
          capabilities: { experimentalApi: true }
        });
        child.stdin.write(`${JSON.stringify({ method: 'initialized' })}\n`);
        const result = await sendRequest(2, 'account/rateLimits/read', {
          excludeResetCreditDetails: true
        });
        finish(null, result);
      } catch (error) {
        finish(error instanceof Error ? error : new Error(String(error)));
      }
    })();
  });
}

export function getCachedQuotaForSource(source) {
  if (source === 'codex') return codexQuotaState.data;
  return accountQuotaStates.get(source)?.data || null;
}

export function getQuotaCapability(source) {
  return QUOTA_CAPABILITIES[source] || {
    native: false,
    reason: 'No native quota interface is configured for this source.'
  };
}

export function refreshCodexQuota({
  runRequest = requestCodexRateLimits,
  nowMs = Date.now()
} = {}) {
  if (codexQuotaState.inFlight) return codexQuotaState.inFlight;
  if (codexQuotaState.data && nowMs - codexQuotaState.fetchedAtMs < CODEX_QUOTA_TTL_MS) {
    return Promise.resolve(codexQuotaState.data);
  }
  if (codexQuotaState.lastErrorAtMs && nowMs - codexQuotaState.lastErrorAtMs < CODEX_QUOTA_ERROR_BACKOFF_MS) {
    return Promise.resolve(null);
  }

  codexQuotaState.inFlight = Promise.resolve()
    .then(() => runRequest())
    .then((response) => {
      const quota = normalizeCodexQuotaResponse(response, Date.now());
      if (!quota) throw new Error('Codex account did not return quota windows.');
      codexQuotaState.data = quota;
      codexQuotaState.fetchedAtMs = quota.fetchedAtMs;
      codexQuotaState.lastErrorAtMs = 0;
      return quota;
    })
    .catch((error) => {
      codexQuotaState.lastErrorAtMs = Date.now();
      throw error;
    })
    .finally(() => {
      codexQuotaState.inFlight = null;
    });
  return codexQuotaState.inFlight;
}

function refreshCachedAccountQuota(source, fetchQuota) {
  let state = accountQuotaStates.get(source);
  if (!state) {
    state = { data: null, fetchedAtMs: 0, lastErrorAtMs: 0, inFlight: null };
    accountQuotaStates.set(source, state);
  }
  const nowMs = Date.now();
  if (state.inFlight) return state.inFlight;
  if (state.data && nowMs - state.fetchedAtMs < ACCOUNT_QUOTA_TTL_MS) {
    return Promise.resolve(state.data);
  }
  if (state.lastErrorAtMs && nowMs - state.lastErrorAtMs < ACCOUNT_QUOTA_ERROR_BACKOFF_MS) {
    return Promise.resolve(null);
  }
  state.inFlight = Promise.resolve()
    .then(() => fetchQuota())
    .then((quota) => {
      if (!quota) throw new Error('The account did not return quota data.');
      state.data = quota;
      state.fetchedAtMs = quota.fetchedAtMs;
      state.lastErrorAtMs = 0;
      return quota;
    })
    .catch((error) => {
      state.lastErrorAtMs = Date.now();
      throw error;
    })
    .finally(() => {
      state.inFlight = null;
    });
  return state.inFlight;
}

export function refreshQuotaForConversation(conversationId, refreshers = {}) {
  const source = sourceFromConversationId(conversationId);
  if (source === 'antigravity') {
    const refresh = typeof refreshers === 'function'
      ? refreshers
      : refreshers.antigravity || refreshAccountUsage;
    return refresh();
  }
  const fetchQuota = ACCOUNT_QUOTA_REQUESTS[source];
  if (!fetchQuota) return Promise.resolve(null);
  if (typeof refreshers === 'function') return refreshers();
  if (refreshers[source]) return refreshers[source]();
  if (source === 'codex') return refreshCodexQuota();
  return refreshCachedAccountQuota(source, fetchQuota);
}
