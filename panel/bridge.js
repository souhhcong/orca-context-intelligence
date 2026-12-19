function pluginResponse(data) {
  return {
    ok: true,
    status: 200,
    json: async () => data
  };
}

async function pluginRequest(name, input, timeoutMs = 15_000) {
  return window.orca.plugin.request(name, input, { timeoutMs });
}

window.sidecar = {
  host: 'orca',
  conversationId: '',
  async fetch(resource, init = {}) {
    const url = new URL(resource, window.location.href);
    const method = String(init.method || 'GET').toUpperCase();
    if (url.pathname === '/api/context') {
      return pluginResponse(await pluginRequest('context.snapshot', {
        conversationId: url.searchParams.get('conversationId') || '',
        etag: url.searchParams.get('etag') || ''
      }));
    }
    if (url.pathname === '/api/focus') {
      return pluginResponse(await pluginRequest('context.focus', {}, 5_000));
    }
    if (url.pathname === '/api/sessions') {
      const body = method === 'POST' && init.body ? JSON.parse(init.body) : {};
      const input = {
        query: url.searchParams.get('q') || '',
        limit: Number(url.searchParams.get('limit') || 20),
        cursor: url.searchParams.get('cursor') || '',
        movedAfter: url.searchParams.get('movedAfter') || ''
      };
      if (url.searchParams.has('since')) input.since = Number(url.searchParams.get('since'));
      if (Object.hasOwn(body, 'pinned')) {
        input.pinned = body.pinned;
      }
      return pluginResponse(await pluginRequest('context.sessions', input, 60_000));
    }
    return {
      ok: false,
      status: 404,
      json: async () => ({ error: 'Unsupported panel route' })
    };
  }
};
