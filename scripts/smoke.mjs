// Copyright 2026 Kanthi Sharath Kumar. Licensed under the MIT License.
process.env.LLM_MODE = process.env.LLM_MODE || 'deterministic';
const { createApp } = await import('../src/app.js');
const { app } = createApp({ dataFile: ':memory:' });
const server = app.listen(0, '127.0.0.1');
await new Promise((resolve) => server.once('listening', resolve));
const base = `http://127.0.0.1:${server.address().port}`;

async function api(path, { method = 'GET', token, body } = {}) {
  const response = await fetch(`${base}${path}`, {
    method,
    headers: { 'content-type': 'application/json', ...(token ? { authorization: `Bearer ${token}` } : {}) },
    body: body == null ? undefined : JSON.stringify(body)
  });
  const data = await response.json();
  if (!response.ok) throw new Error(data.error?.message || response.status);
  return data;
}

try {
  console.log('Health:', await api('/health'));
  const { token } = await api('/api/eval/token', {
    method: 'POST',
    body: { diet: 'veg', allergens: ['peanut'], city: 'Bengaluru', budget: 500 }
  });
  const mcpResponse = await fetch(`${base}/mcp`, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      accept: 'application/json, text/event-stream',
      authorization: `Bearer ${token}`
    },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list', params: {} })
  });
  const mcp = await mcpResponse.json();
  console.log('MCP tools:', mcp.result.tools.map((tool) => tool.name).join(', '));

  const first = await api('/api/genie/chat', {
    method: 'POST',
    token,
    body: {
      message: 'order something spicy under 300 that arrives in 30 minutes, no peanuts, I am vegetarian',
      stream: false,
      conversation_id: 'smoke'
    }
  });
  console.log('\nUser: order something spicy under ₹300 that arrives in 30 minutes, no peanuts, I am vegetarian');
  console.log('Tool calls:', first.tool_calls.map((call) => call.name).join(' → '));
  console.log('Genie:', first.reply);

  const placed = await api('/api/genie/chat', {
    method: 'POST', token, body: { message: 'yes', stream: false, conversation_id: 'smoke' }
  });
  console.log('\nUser: yes');
  console.log('Genie:', placed.reply);
  const tracked = await api(`/api/orders/${placed.order.id}`, { token });
  console.log('Tracking:', tracked.order.id, tracked.order.status, `₹${tracked.order.total}`);
} finally {
  await new Promise((resolve) => server.close(resolve));
}
