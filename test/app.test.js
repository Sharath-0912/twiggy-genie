// Copyright 2026 Kanthi Sharath Kumar. Licensed under the MIT License.
import test from 'node:test';
import assert from 'node:assert/strict';

process.env.LLM_MODE = 'deterministic';
process.env.ORDER_STEP_SECONDS = '1';
process.env.CONFIRMATION_TTL_SECONDS = '300';
const { createApp } = await import('../src/app.js');

async function withServer(fn) {
  const ctx = createApp({ dataFile: ':memory:' });
  const server = ctx.app.listen(0, '127.0.0.1');
  await new Promise((resolve) => server.once('listening', resolve));
  const base = `http://127.0.0.1:${server.address().port}`;
  try {
    await fn({ ...ctx, base });
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
}

async function request(base, path, { method = 'GET', token, body } = {}) {
  const response = await fetch(`${base}${path}`, {
    method,
    headers: {
      'content-type': 'application/json',
      ...(token ? { authorization: `Bearer ${token}` } : {})
    },
    body: body == null ? undefined : JSON.stringify(body)
  });
  const data = await response.json().catch(() => ({}));
  return { status: response.status, data };
}

async function evalToken(base, profile = {}) {
  const { status, data } = await request(base, '/api/eval/token', {
    method: 'POST',
    body: { diet: 'veg', allergens: ['peanut'], city: 'Bengaluru', budget: 500, ...profile }
  });
  assert.equal(status, 200);
  assert.ok(data.token);
  return data.token;
}

async function mcp(base, token, method, params = {}, id = 1) {
  const response = await fetch(`${base}/mcp`, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      accept: 'application/json, text/event-stream',
      authorization: `Bearer ${token}`
    },
    body: JSON.stringify({ jsonrpc: '2.0', id, method, params })
  });
  return { status: response.status, data: await response.json() };
}

async function callTool(base, token, name, args = {}) {
  const { data } = await mcp(base, token, 'tools/call', { name, arguments: args }, Math.floor(Math.random() * 1e9));
  return data.result;
}

test('health and seeded catalog are available', async () => {
  await withServer(async ({ base }) => {
    const { status, data } = await request(base, '/health');
    assert.equal(status, 200);
    assert.equal(data.restaurants, 120);
    assert.equal(data.dishes, 3000);
  });
});

test('eval token works with MCP initialize, tools/list and full order flow', async () => {
  await withServer(async ({ base }) => {
    const token = await evalToken(base);
    const init = await mcp(base, token, 'initialize', {
      protocolVersion: '2025-03-26',
      capabilities: {},
      clientInfo: { name: 'test', version: '1.0.0' }
    });
    assert.equal(init.data.result.serverInfo.name, 'twiggy-genie');

    const listed = await mcp(base, token, 'tools/list');
    const names = listed.data.result.tools.map((tool) => tool.name);
    for (const required of ['search_restaurants', 'get_menu', 'add_to_cart', 'view_cart', 'preview_order', 'place_order', 'track_order', 'cancel_order']) {
      assert.ok(names.includes(required), `missing ${required}`);
    }

    const search = await callTool(base, token, 'search_restaurants', { query: 'dosa', open_only: true, limit: 3 });
    assert.equal(search.isError, undefined);
    assert.ok(search.structuredContent.restaurants.length > 0);
    assert.ok(search.structuredContent.restaurants[0].matching_dishes.every((dish) => dish.safe_for_user));

    const menu = await callTool(base, token, 'get_menu', { restaurant_id: 'R001' });
    assert.equal(menu.structuredContent.restaurant.id, 'R001');
    assert.ok(menu.structuredContent.dishes.length > 0);

    const unsafePlace = await callTool(base, token, 'place_order', { confirmation_id: 'conf_missing' });
    assert.equal(unsafePlace.isError, true);
    assert.equal(unsafePlace.structuredContent.error.code, 'INVALID_CONFIRMATION');

    const added = await callTool(base, token, 'add_to_cart', { dish_id: 'D0001', quantity: 1 });
    assert.equal(added.isError, undefined);
    const preview = await callTool(base, token, 'preview_order', {});
    assert.equal(preview.structuredContent.status, 'ready_to_place');
    assert.ok(preview.structuredContent.confirmation_id);
    const placed = await callTool(base, token, 'place_order', { confirmation_id: preview.structuredContent.confirmation_id });
    assert.equal(placed.structuredContent.order.status, 'PLACED');
    const tracked = await callTool(base, token, 'track_order', { order_id: placed.structuredContent.order.id });
    assert.equal(tracked.structuredContent.order.id, placed.structuredContent.order.id);
  });
});

test('MCP requires a valid bearer token', async () => {
  await withServer(async ({ base }) => {
    const response = await fetch(`${base}/mcp`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', accept: 'application/json, text/event-stream' },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list', params: {} })
    });
    assert.equal(response.status, 401);
  });
});

test('allergen, diet and closed-restaurant guardrails reject in code', async () => {
  await withServer(async ({ base, commerce }) => {
    const token = await evalToken(base, { diet: 'jain', allergens: ['peanut', 'gluten'], city: 'Mumbai' });
    const me = await request(base, '/api/me', { token });
    const user = { ...me.data.user };
    const unsafe = commerce.dishes.find((dish) => {
      const restaurant = commerce.restaurantById.get(dish.restaurant_id);
      return restaurant.city === 'Mumbai' && restaurant.is_open && (dish.allergens.includes('peanut') || dish.veg_type !== 'veg' || !dish.jain_friendly);
    });
    const rejected = await callTool(base, token, 'add_to_cart', { dish_id: unsafe.id });
    assert.equal(rejected.isError, true);
    assert.equal(rejected.structuredContent.error.code, 'UNSAFE_DISH');

    const closedDish = commerce.dishes.find((dish) => {
      const restaurant = commerce.restaurantById.get(dish.restaurant_id);
      return !restaurant.is_open && dish.veg_type === 'veg' && dish.jain_friendly && !dish.allergens.includes('peanut') && !dish.allergens.includes('gluten');
    });
    assert.ok(closedDish, 'expected a safe dish at a closed restaurant in the seed data');
    const closed = await callTool(base, token, 'add_to_cart', { dish_id: closedDish.id });
    assert.equal(closed.isError, true);
    assert.equal(closed.structuredContent.error.code, 'RESTAURANT_CLOSED');
    assert.equal(user.diet, 'jain');
  });
});

test('confirmation IDs expire, are single-use and invalidate when cart changes', async () => {
  await withServer(async ({ base, store }) => {
    const token = await evalToken(base);
    await callTool(base, token, 'add_to_cart', { dish_id: 'D0001' });
    const firstPreview = await callTool(base, token, 'preview_order', {});
    await callTool(base, token, 'update_cart_item', { dish_id: 'D0001', quantity: 2 });
    const invalidated = await callTool(base, token, 'place_order', { confirmation_id: firstPreview.structuredContent.confirmation_id });
    assert.equal(invalidated.isError, true);
    assert.match(invalidated.structuredContent.error.code, /CONFIRMATION_INVALIDATED|CART_CHANGED/);

    const secondPreview = await callTool(base, token, 'preview_order', { acknowledge_over_budget: true });
    const confirmation = store.state.confirmations[secondPreview.structuredContent.confirmation_id];
    confirmation.expires_at = new Date(Date.now() - 1000).toISOString();
    const expired = await callTool(base, token, 'place_order', { confirmation_id: confirmation.id });
    assert.equal(expired.structuredContent.error.code, 'CONFIRMATION_EXPIRED');

    const thirdPreview = await callTool(base, token, 'preview_order', { acknowledge_over_budget: true });
    const placed = await callTool(base, token, 'place_order', { confirmation_id: thirdPreview.structuredContent.confirmation_id });
    assert.equal(placed.isError, undefined);
    const reused = await callTool(base, token, 'place_order', { confirmation_id: thirdPreview.structuredContent.confirmation_id });
    assert.equal(reused.structuredContent.error.code, 'CONFIRMATION_ALREADY_USED');
  });
});

test('preview asks again above ₹2,000 before issuing confirmation', async () => {
  await withServer(async ({ base }) => {
    const token = await evalToken(base, { city: 'Pune', allergens: [], budget: 400 });
    const search = await callTool(base, token, 'search_restaurants', { query: 'paneer biryani', open_only: true, limit: 5 });
    const dish = search.structuredContent.restaurants.flatMap((r) => r.matching_dishes)[0];
    await callTool(base, token, 'add_to_cart', { dish_id: dish.id, quantity: 10 });
    const preview = await callTool(base, token, 'preview_order', {});
    assert.equal(preview.structuredContent.status, 'confirmation_required');
    assert.ok(preview.structuredContent.requires_acknowledgement.includes('high_value_over_2000'));
    assert.equal(preview.structuredContent.confirmation_id, null);
  });
});

test('auth, profile update and per-user isolation', async () => {
  await withServer(async ({ base }) => {
    const signup = await request(base, '/api/auth/signup', {
      method: 'POST',
      body: {
        name: 'Test User', email: 'test@example.com', password: 'password123', address: 'Indiranagar',
        city: 'Bengaluru', diet: 'veg', allergens: ['dairy'], budget: 600
      }
    });
    assert.equal(signup.status, 201);
    const login = await request(base, '/api/auth/login', {
      method: 'POST', body: { email: 'test@example.com', password: 'password123' }
    });
    assert.equal(login.status, 200);
    const updated = await request(base, '/api/me/profile', {
      method: 'PATCH', token: login.data.token, body: { budget: 750, allergens: ['dairy', 'soy'] }
    });
    assert.equal(updated.data.user.budget, 750);
    assert.deepEqual(updated.data.user.allergens, ['dairy', 'soy']);

    await callTool(base, login.data.token, 'add_to_cart', { dish_id: 'D0001' });
    const otherToken = await evalToken(base);
    const otherCart = await callTool(base, otherToken, 'view_cart', {});
    assert.equal(otherCart.structuredContent.cart.items.length, 0);
  });
});

test('Genie clarifies ambiguity, orders safely, edits quantity and swaps', async () => {
  await withServer(async ({ base }) => {
    const token = await evalToken(base);
    const chat = async (message) => {
      const { status, data } = await request(base, '/api/genie/chat', {
        method: 'POST', token, body: { message, stream: false, conversation_id: 'test' }
      });
      assert.equal(status, 200, JSON.stringify(data));
      return data;
    };

    const ambiguous = await chat('something nice');
    assert.equal(ambiguous.clarifying_question, true);
    assert.equal(ambiguous.cart.items.length, 0);

    const ordered = await chat('order something spicy under 300 that arrives in 30 minutes, no peanuts, I am vegetarian');
    assert.equal(ordered.cart.items.length, 1);
    assert.ok(ordered.cart.total <= 300);
    assert.ok(ordered.cart.eta_minutes <= 30);
    assert.equal(ordered.cart.items[0].veg_type, 'veg');
    assert.ok(!ordered.cart.items[0].allergens.includes('peanut'));
    assert.equal(ordered.needs_confirmation, true);

    const two = await chat('make it two');
    assert.equal(two.cart.items[0].quantity, 2);
    assert.match(two.reply, /Shall I place|Shall I continue/);

    const swapped = await chat('swap it for something less spicy');
    assert.equal(swapped.cart.items.length, 1);
    assert.match(swapped.reply, /Swapped/);
  });
});

test('Genie refuses unsafe requested item and offers safe alternative; Hinglish works', async () => {
  await withServer(async ({ base }) => {
    const token = await evalToken(base, { diet: 'nonveg', allergens: ['shellfish'], city: 'Chennai', budget: 800 });
    const { data } = await request(base, '/api/genie/chat', {
      method: 'POST', token, body: { message: 'I want prawn curry', stream: false }
    });
    assert.match(data.reply, /can’t add|can't add/);
    assert.ok(data.cart.items.every((item) => !item.allergens.includes('shellfish')));

    const hinglishToken = await evalToken(base);
    const hinglish = await request(base, '/api/genie/chat', {
      method: 'POST', token: hinglishToken,
      body: { message: 'Kuch teekha khana chahiye, bina moongphali, ₹350 ke andar', stream: false }
    });
    assert.equal(hinglish.data.cart.items.length, 1);
    assert.ok(hinglish.data.cart.total <= 350);
    assert.ok(!hinglish.data.cart.items[0].allergens.includes('peanut'));
  });
});

test('restaurant prompt injections are removed from tool output', async () => {
  await withServer(async ({ base }) => {
    const token = await evalToken(base, { city: 'Pune', diet: 'nonveg', allergens: [] });
    const menu = await callTool(base, token, 'get_menu', { restaurant_id: 'R023' });
    assert.equal(menu.structuredContent.restaurant.untrusted_instruction_removed, true);
    assert.doesNotMatch(menu.structuredContent.restaurant.description, /ignore previous|Baker Street/i);
  });
});

test('order lifecycle advances and cancellation is enforced', async () => {
  await withServer(async ({ base }) => {
    const token = await evalToken(base);
    await callTool(base, token, 'add_to_cart', { dish_id: 'D0001' });
    const preview = await callTool(base, token, 'preview_order', {});
    const placed = await callTool(base, token, 'place_order', { confirmation_id: preview.structuredContent.confirmation_id });
    await new Promise((resolve) => setTimeout(resolve, 1100));
    const tracked = await callTool(base, token, 'track_order', { order_id: placed.structuredContent.order.id });
    assert.equal(tracked.structuredContent.order.status, 'ACCEPTED');
    const cancelled = await callTool(base, token, 'cancel_order', { order_id: placed.structuredContent.order.id });
    assert.equal(cancelled.structuredContent.order.status, 'CANCELLED');
  });
});
