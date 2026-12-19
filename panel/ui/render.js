// Rendering a snapshot and the Cache tab, polling the host, and the tab buttons.

function renderCacheTab(snap) {
  if (!snap || !snap.hasData) return;
  const ctx = resolveCurveContext(snap);
  renderCurveModelTabs(snap, ctx);
  renderSurvivalChart(snap);
  renderCurveDetail(snap);
}

function render(rawSnap) {
  state.rawSnapshot = rawSnap;
  const snap = applyManualTtl(rawSnap);
  state.snapshot = snap;
  const modelEl = $('model-name');
  if (!snap || !snap.hasData) {
    modelEl.textContent = '';
    modelEl.title = '';
    $('coverage-note').classList.add('hidden');
    $('coverage-note').textContent = '';
    const hostSummary = snap?.hostSummary;
    if (hostSummary?.totalTokens > 0) {
      $('empty-title').textContent = 'Provider cache telemetry unavailable';
      $('empty-sub').textContent =
        `${hostSummary.agent} history reports ${fmtTok(hostSummary.totalTokens)} tokens across ${fmtTok(hostSummary.messageCount)} messages, but this log has no measured prompt/cache usage. Choose another session or continue a model turn.`;
    } else if (!state.convId && !state.sessionsLoaded) {
      // The session list hasn't answered yet (a worker that just started,
      // say after an update, is still reading logs): nothing is missing yet.
      $('empty-title').textContent = 'Waiting for session data…';
      $('empty-sub').textContent = 'Reading agent session logs on this device.';
    } else {
      $('empty-title').textContent = state.convId ? 'No token telemetry for this session' : 'No supported session logs found';
      $('empty-sub').textContent = state.convId
        ? 'This provider log has no measured prompt or cache usage yet. Choose another session or continue a model turn.'
        : 'Select a session after an agent has recorded prompt and token usage locally.';
    }
    // Settings (the update check's opt-out, Beta) needs no transcript, so it
    // stays reachable; the data tabs wait for the first turn.
    const settingsOnly = state.tab === 'settings';
    $('empty-state').classList.toggle('hidden', settingsOnly);
    $('content').classList.toggle('hidden', !settingsOnly);
    for (const name of DATA_TABS) $(`tabbtn-${name}`).classList.add('hidden');
    return;
  }

  $('empty-state').classList.add('hidden');
  $('content').classList.remove('hidden');
  for (const name of DATA_TABS) $(`tabbtn-${name}`).classList.remove('hidden');

  const limit = resolveLimit(snap);
  const ctx = snap.currentContext || 0;
  const bd = snap.breakdown || {};
  const measuredContext = snap.coverage?.measuredContext !== false;
  const providerUsage = snap.providerUsage;
  const providerUsageTotal = providerUsage
    ? providerUsage.inputTokens + providerUsage.cachedTokens + providerUsage.cacheWriteTokens
    : 0;
  const free = Math.max(0, limit - ctx);
  const coverageNote = $('coverage-note');
  if (snap.coverage) {
    const contextLabel = snap.coverage.measuredContext === false
      ? 'Context size may be estimated from provider usage records.'
      : 'Token and cache metrics come from provider usage records.';
    const quotaLabel = snap.coverage.quota
      ? 'Account quota is available from the agent.'
      : snap.coverage.quotaReason || 'Account quota is unavailable for this source.';
    const missing = [
      snap.coverage.breakdown === false && 'prompt categories',
      snap.coverage.toolDetails === false && 'tool attribution',
      snap.coverage.subagents === false && 'subagent links'
    ].filter(Boolean);
    const missingLabel = missing.length
      ? ` ${missing.join(', ').replace(/^./, (c) => c.toUpperCase()).replace(/, ([^,]*)$/, ' and $1')} ${missing.length > 1 ? 'are' : 'is'} unavailable for this source.`
      : '';
    coverageNote.textContent = `${snap.coverage.source}: ${contextLabel}${missingLabel} ${quotaLabel}`;
    coverageNote.classList.remove('hidden');
  } else {
    coverageNote.classList.add('hidden');
    coverageNote.textContent = '';
  }

  modelEl.textContent = snap.modelName || snap.rawModel || '';
  if (snap.plannerModelName && snap.executorModelName && snap.plannerModelName !== snap.executorModelName) {
    modelEl.title = `Plan: ${snap.plannerModelName} · Execute: ${snap.executorModelName}`;
  } else {
    modelEl.title = snap.rawModel || snap.modelName || '';
  }
  const usedPct = limit > 0 ? Math.round((ctx / limit) * 100) : 0;
  $('used-pct').textContent = measuredContext
    ? `${usedPct}% used`
    : providerUsageTotal > 0
      ? 'Prompt usage (aggregate)'
      : 'Context size unavailable';
  $('used-tokens').textContent = fmtTok(measuredContext ? ctx : providerUsageTotal) || '—';
  const headlineTitle = measuredContext
    ? snap.compactedPending ? 'Estimated after compaction (exact on next turn)' : HEADLINE_NOTE
    : 'Aggregate provider-reported prompt usage; the current context size is not measured.';
  $('used-tokens').title = headlineTitle;
  $('used-pct').title = headlineTitle;
  const limitBtn = $('limit-btn');
  limitBtn.closest('.limit-wrap').classList.toggle('hidden', !measuredContext);
  document.querySelector('.usage-sep').classList.toggle('hidden', !measuredContext);
  limitBtn.textContent = fmtLimit(limit);
  limitBtn.title =
    state.limitSetting === 'auto'
      ? `${autoLimitText(snap, limit)} · Click to change`
      : `Custom limit (${fmtLimit(limit)}) · Click to change`;
  updateLimitMenuUI(snap);

  const hasProviderUsage = snap.coverage?.breakdown === false && providerUsage;
  $('seg-bar').hidden = snap.coverage?.breakdown === false && !hasProviderUsage;
  $('breakdown').classList.toggle('hidden', snap.coverage?.breakdown === false && !hasProviderUsage);
  if (hasProviderUsage) renderBreakdown(bd, limit, free, snap.providerUsage, measuredContext);
  else if (snap.coverage?.breakdown !== false) renderBreakdown(bd, limit, free);
  else {
    $('seg-bar').replaceChildren();
    $('breakdown').replaceChildren();
  }
  $('compact-row').classList.toggle('hidden', !measuredContext);
  $('compact-scale').classList.toggle('hidden', !measuredContext);
  $('burn-hint').classList.toggle('hidden', !measuredContext);
  $('waste-hint').classList.toggle('hidden', !measuredContext);
  $('waste-list').classList.toggle('hidden', !measuredContext || !state.wasteOpen);
  if (measuredContext) renderCompactControl(ctx, limit);
  renderBurnHint(snap, limit);
  renderWasteHint(snap);
  renderCacheSection(snap);
  renderCost(snap);
  renderOutputSection(snap);
  renderSubagents(snap);
  renderHogs(snap);

  const turnStr = String(snap.turnCount || 0);
  $('tab-turn-badge').textContent = turnStr;

  if (state.hoverTurnIdx != null && state.hoverTurnIdx >= (snap.turns?.length || 0)) {
    state.hoverTurnIdx = null;
  }
  renderTurnDetail(snap);
  if (state.tab === 'history') {
    renderChart(snap);
  } else if (state.tab === 'cache') {
    renderCacheTab(snap);
  }
}

async function poll() {
  const convId = currentConv();
  if (convId !== state.convId) {
    state.convId = convId;
    state.resolvedConvId = '';
    state.etag = '';
    state.hoverTurnIdx = null;
    state.chartModelFilter = undefined;
    state.curveModelName = null;
    state.curveHoverBinIdx = null;
    state.curveHoverDot = null;
    state.curveHoverX = null;
    // The picker label must not keep naming the session tracked before.
    renderSessionPicker();
  }
  if (!convId) {
    render(null);
    return;
  }
  const seq = ++state.contextSeq;
  try {
    const data = await fetchContext(convId, state.etag);
    // A newer poll or push has started since: this reply is stale.
    if (seq !== state.contextSeq) return;
    applySnapshot(data);
  } catch (error) {
    console.error('Context Intelligence could not load session telemetry.', error);
  }
}

/** Render a fetched or pushed snapshot (an `unchanged` reply only updates the etag). */
function applySnapshot(data) {
  if (!data || typeof data !== 'object') return;
  if (!data.conversationId && !data.unchanged && state.resolvedConvId) {
    // No session any more (in VS Code: the last transcript went away, and
    // the host dropped its pin with it). The picker follows right away.
    state.resolvedConvId = '';
    state.hoverTurnIdx = null;
    state.chartModelFilter = undefined;
    state.curveModelName = null;
    state.curveHoverBinIdx = null;
    state.curveHoverDot = null;
    state.curveHoverX = null;
    renderSessionPicker();
    if (state.sessionsLoaded && state.hostPinsSession) requestSessions();
  }
  if (data.conversationId && data.conversationId !== state.resolvedConvId) {
    if (state.resolvedConvId) {
      state.hoverTurnIdx = null;
      state.chartModelFilter = undefined;
      state.curveModelName = null;
      state.curveHoverBinIdx = null;
      state.curveHoverDot = null;
      state.curveHoverX = null;
    }
    state.resolvedConvId = data.conversationId;
    // The label follows it. Once the list has loaded, refresh it
    // for a session not listed yet (just started) or when the host keeps
    // the pin (its own Select Session command may have moved it).
    renderSessionPicker();
    if (state.sessionsLoaded && (state.hostPinsSession || !state.sessions.some((s) => s.id === data.conversationId))) {
      requestSessions();
    }
  }
  if (data.etag) state.etag = data.etag;
  if (data.unchanged) return;
  render(data);
}

// Hosts that poll on their own (the VS Code extension, at its
// pollIntervalMs setting) push each changed snapshot instead; the page then
// runs no timer of its own and only fetches on load, refresh and re-show.
const hostPushes = typeof window.sidecar?.onSnapshot === 'function';

function schedulePoll() {
  if (state.pollTimer) clearTimeout(state.pollTimer);
  if (hostPushes) return;
  const delay = document.hidden ? POLL_HIDDEN_MS : POLL_VISIBLE_MS;
  state.pollTimer = setTimeout(async () => {
    await poll();
    schedulePoll();
  }, delay);
}

// Tab switching
$('tabbtn-overview').addEventListener('click', () => switchTab('overview'));
$('tabbtn-history').addEventListener('click', () => switchTab('history'));
$('tabbtn-cache').addEventListener('click', () => switchTab('cache'));
$('tabbtn-settings').addEventListener('click', () => switchTab('settings'));
$('empty-settings')?.addEventListener('click', () => {
  switchTab('settings');
  render(state.rawSnapshot);
});
switchTab(state.tab);
