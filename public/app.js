const state = {
  token: localStorage.getItem('twiggy_token') || '',
  user: null,
  cart: null,
  orders: [],
  voiceOutput: false,
  orderStreamAbort: null
};

const $ = (selector) => document.querySelector(selector);
const $$ = (selector) => [...document.querySelectorAll(selector)];
const escapeHtml = (value) => String(value ?? '').replace(/[&<>'"]/g, (ch) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', "'": '&#39;', '"': '&quot;' }[ch]));
const rupees = (value) => `₹${Number(value || 0).toLocaleString('en-IN')}`;

async function api(path, options = {}) {
  const response = await fetch(path, {
    ...options,
    headers: {
      'content-type': 'application/json',
      ...(state.token ? { authorization: `Bearer ${state.token}` } : {}),
      ...(options.headers || {})
    }
  });
  const data = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(data.error?.message || `Request failed (${response.status})`);
  return data;
}

function setAuthMessage(message) { $('#authMessage').textContent = message || ''; }

async function loadMe() {
  if (!state.token) return false;
  try {
    const { user } = await api('/api/me');
    state.user = user;
    renderProfile();
    await Promise.all([refreshCart(), refreshOrders(), searchRestaurants()]);
    return true;
  } catch {
    state.token = '';
    localStorage.removeItem('twiggy_token');
    return false;
  }
}

function renderAuthState() {
  const loggedIn = Boolean(state.token && state.user);
  $('#authCard').classList.toggle('hidden', loggedIn);
  $('#profileCard').classList.toggle('hidden', !loggedIn);
  $('#logoutBtn').classList.toggle('hidden', !loggedIn);
  if (loggedIn) {
    $('#welcomeText').textContent = `Hi ${state.user.name}. I’ll protect your ${state.user.diet} profile${state.user.allergens.length ? ` and ${state.user.allergens.join(', ')} allergen${state.user.allergens.length > 1 ? 's' : ''}` : ''}. What are you craving?`;
  }
}

function renderProfile() {
  if (!state.user) return;
  const form = $('#profileForm');
  form.address.value = state.user.address || '';
  form.city.value = state.user.city;
  form.diet.value = state.user.diet;
  form.allergens.value = state.user.allergens.join(', ');
  form.budget.value = state.user.budget;
  $('#profileSummary').textContent = `${state.user.city} · ${state.user.diet} · ${rupees(state.user.budget)}`;
  renderAuthState();
}

function addMessage(role, text) {
  const article = document.createElement('article');
  article.className = `message ${role}`;
  article.innerHTML = `<div class="avatar">${role === 'user' ? 'You' : 'G'}</div><div><strong>${role === 'user' ? 'You' : 'Genie'}</strong><p>${escapeHtml(text)}</p></div>`;
  $('#messages').appendChild(article);
  $('#messages').scrollTop = $('#messages').scrollHeight;
  return article.querySelector('p');
}

function addToolTrace(name, summary, ok = true) {
  const div = document.createElement('div');
  div.className = `tool-call ${ok ? '' : 'error'}`;
  div.innerHTML = `<code>${escapeHtml(name)}</code> — ${escapeHtml(summary)}`;
  $('#toolTrace').appendChild(div);
  while ($('#toolTrace').children.length > 8) $('#toolTrace').firstChild.remove();
}

function renderCart(cart) {
  state.cart = cart;
  const view = $('#cartView');
  if (!cart?.items?.length) {
    view.className = 'empty-state';
    view.textContent = 'Your cart is empty.';
    return;
  }
  view.className = '';
  view.innerHTML = `
    <p class="meta"><strong>${escapeHtml(cart.restaurant.name)}</strong> · ETA about ${cart.eta_minutes} min</p>
    <div class="cart-items">
      ${cart.items.map((item) => `
        <div class="cart-item">
          <div class="cart-item-head"><strong>${escapeHtml(item.name)}</strong><span>${rupees(item.line_total)}</span></div>
          <div class="meta">${rupees(item.unit_price)} each · spice ${item.spice_level}/5 · ${escapeHtml(item.veg_type)}</div>
          <div class="qty-controls">
            <button type="button" data-cart-action="decrease" data-dish="${item.dish_id}" aria-label="Decrease quantity">−</button>
            <strong>${item.quantity}</strong>
            <button type="button" data-cart-action="increase" data-dish="${item.dish_id}" aria-label="Increase quantity">+</button>
            <button type="button" class="text-btn" data-cart-action="remove" data-dish="${item.dish_id}">Remove</button>
          </div>
        </div>`).join('')}
    </div>
    <div class="bill">
      <div><span>Subtotal</span><span>${rupees(cart.subtotal)}</span></div>
      <div><span>Delivery</span><span>${cart.delivery_fee ? rupees(cart.delivery_fee) : 'Free'}</span></div>
      <div><span>Taxes</span><span>${rupees(cart.taxes)}</span></div>
      <div class="total"><span>Total</span><span>${rupees(cart.total)}</span></div>
    </div>
    ${cart.high_value ? '<p class="warning">Above ₹2,000 — Genie will ask again before ordering.</p>' : ''}
    ${cart.over_budget && !cart.high_value ? `<p class="warning">Above your default budget of ${rupees(cart.budget)} — Genie will ask before ordering.</p>` : ''}
  `;
}

async function refreshCart() {
  if (!state.token) return;
  const { cart } = await api('/api/cart');
  renderCart(cart);
}

function renderOrders() {
  const view = $('#ordersView');
  if (!state.orders.length) {
    view.className = 'empty-state';
    view.textContent = 'No orders yet.';
    return;
  }
  view.className = 'orders-list';
  view.innerHTML = state.orders.slice(0, 5).map((order) => `
    <article class="order-card">
      <div class="order-head"><strong>${escapeHtml(order.id)}</strong><span class="status-pill">${escapeHtml(order.status.replaceAll('_', ' '))}</span></div>
      <p class="meta">${escapeHtml(order.restaurant_name)} · ${order.items.map((i) => `${i.quantity} × ${escapeHtml(i.name)}`).join(', ')}</p>
      <div class="timeline">${order.timeline.map((step) => `<span class="${step.reached ? 'reached' : ''}" title="${escapeHtml(step.status)}"></span>`).join('')}</div>
      <div class="cart-item-head"><span>Total</span><strong>${rupees(order.total)}</strong></div>
      ${['PLACED', 'ACCEPTED', 'PREPARING'].includes(order.status) ? `<button class="text-btn" type="button" data-cancel-order="${order.id}">Cancel order</button>` : ''}
    </article>`).join('');
}

async function refreshOrders() {
  if (!state.token) return;
  const { orders } = await api('/api/orders');
  state.orders = orders;
  renderOrders();
  const active = orders.find((order) => !['DELIVERED', 'CANCELLED'].includes(order.status));
  if (active) streamOrder(active.id);
}

async function streamOrder(orderId) {
  if (state.orderStreamAbort) state.orderStreamAbort.abort();
  const controller = new AbortController();
  state.orderStreamAbort = controller;
  try {
    const response = await fetch(`/api/orders/${orderId}/events`, {
      headers: { authorization: `Bearer ${state.token}`, accept: 'text/event-stream' },
      signal: controller.signal
    });
    if (!response.ok || !response.body) return;
    const reader = response.body.getReader();
    const decoder = new TextDecoder();
    let buffer = '';
    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });
      const events = buffer.split('\n\n');
      buffer = events.pop() || '';
      for (const raw of events) {
        const dataLine = raw.split('\n').find((line) => line.startsWith('data:'));
        if (!dataLine) continue;
        const { order } = JSON.parse(dataLine.slice(5));
        const index = state.orders.findIndex((item) => item.id === order.id);
        if (index >= 0) state.orders[index] = order;
        renderOrders();
      }
    }
  } catch (error) {
    if (error.name !== 'AbortError') console.warn('Order stream ended', error);
  }
}

function renderRestaurants(result) {
  const grid = $('#restaurantGrid');
  if (!result.restaurants.length) {
    grid.innerHTML = '<div class="empty-state">No safe matching restaurants found. Try another dish or budget.</div>';
    return;
  }
  grid.innerHTML = result.restaurants.map((restaurant) => `
    <article class="restaurant-card">
      <span class="badge">${escapeHtml(restaurant.cuisine)} · ★ ${restaurant.rating}</span>
      <h3>${escapeHtml(restaurant.name)}</h3>
      <p class="meta">${escapeHtml(restaurant.description)}<br>${restaurant.is_open ? 'Open' : 'Closed'} · ${restaurant.distance_km} km · ETA ${restaurant.eta_minutes ?? '—'} min · ${restaurant.safe_dish_count} safe dishes</p>
      ${(restaurant.matching_dishes || []).slice(0, 3).map((dish) => `
        <div class="dish-chip"><span>${escapeHtml(dish.name)}</span><strong>${rupees(dish.price)}</strong></div>`).join('')}
      <div class="card-actions">
        <button class="secondary-btn" type="button" data-menu="${restaurant.id}">View menu</button>
        ${restaurant.matching_dishes?.[0] ? `<button class="primary-btn" type="button" data-add="${restaurant.matching_dishes[0].id}">Add top safe dish</button>` : ''}
      </div>
    </article>`).join('');
}

async function searchRestaurants(formData) {
  const params = new URLSearchParams();
  if (formData) {
    for (const [key, value] of formData.entries()) if (value) params.set(key, value);
    if (!formData.has('open_only')) params.set('open_only', 'false');
  } else {
    params.set('open_only', 'true');
  }
  params.set('limit', '12');
  const result = await api(`/api/restaurants?${params}`);
  renderRestaurants(result);
}

async function showMenu(restaurantId) {
  const result = await api(`/api/restaurants/${restaurantId}/menu?limit=25`);
  const view = $('#menuView');
  view.classList.remove('hidden');
  view.innerHTML = `
    <div class="section-heading"><div><p class="eyebrow">Menu</p><h2>${escapeHtml(result.restaurant.name)}</h2></div><span class="badge">${result.restaurant.is_open ? 'Open' : 'Closed'}</span></div>
    <div class="menu-grid">
      ${result.dishes.map((dish) => `
        <article class="dish-card">
          <div class="cart-item-head"><strong>${escapeHtml(dish.name)}</strong><span>${rupees(dish.price)}</span></div>
          <p class="meta">${escapeHtml(dish.veg_type)} · spice ${dish.spice_level}/5 · ETA ${dish.eta_minutes} min<br>Allergens: ${dish.allergens.length ? escapeHtml(dish.allergens.join(', ')) : 'none listed'}</p>
          <p class="${dish.safe_for_user ? 'safe' : 'unsafe'}">${dish.safe_for_user ? 'Safe for your profile' : `Blocked: ${escapeHtml(dish.safety_reasons.join('; '))}`}</p>
          <button class="primary-btn" type="button" data-add="${dish.id}" ${dish.safe_for_user && result.restaurant.is_open ? '' : 'disabled'}>Add to cart</button>
        </article>`).join('')}
    </div>`;
  view.scrollIntoView({ behavior: 'smooth', block: 'start' });
}

async function addDish(dishId) {
  if (!state.token) return setAuthMessage('Start the demo or log in before adding dishes.');
  try {
    const result = await api('/api/cart/items', { method: 'POST', body: JSON.stringify({ dish_id: dishId, quantity: 1 }) });
    renderCart(result.cart);
    addToolTrace('add_to_cart', `Added ${result.added.name}; cart total ${rupees(result.cart.total)}.`);
    addMessage('assistant', `Added ${result.added.name}. Your cart total is ${rupees(result.cart.total)}. Say “preview” or tap Preview order when ready.`);
  } catch (error) {
    addMessage('assistant', error.message);
  }
}

async function sendChat(message) {
  if (!state.token) {
    setAuthMessage('Start the demo or log in first.');
    return;
  }
  addMessage('user', message);
  $('#toolTrace').innerHTML = '';
  const replyElement = addMessage('assistant', 'Genie is checking safe options…');
  let finalReply = '';
  try {
    const response = await fetch('/api/genie/chat', {
      method: 'POST',
      headers: { 'content-type': 'application/json', authorization: `Bearer ${state.token}`, accept: 'text/event-stream' },
      body: JSON.stringify({ message, conversation_id: 'web-main', stream: true })
    });
    if (!response.ok || !response.body) throw new Error(`Chat failed (${response.status})`);
    const reader = response.body.getReader();
    const decoder = new TextDecoder();
    let buffer = '';
    let streamed = '';
    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });
      const events = buffer.split('\n\n');
      buffer = events.pop() || '';
      for (const raw of events) {
        const event = raw.split('\n').find((line) => line.startsWith('event:'))?.slice(6).trim();
        const dataLine = raw.split('\n').find((line) => line.startsWith('data:'));
        if (!event || !dataLine) continue;
        const data = JSON.parse(dataLine.slice(5));
        if (event === 'tool_result') addToolTrace(data.name, data.summary, data.ok);
        if (event === 'cart') renderCart(data.cart);
        if (event === 'order') refreshOrders();
        if (event === 'message_delta') {
          streamed += data.delta;
          replyElement.textContent = streamed;
        }
        if (event === 'final') {
          finalReply = data.reply;
          renderCart(data.cart);
          if (data.order) refreshOrders();
        }
        if (event === 'error') throw new Error(data.error.message);
      }
    }
    replyElement.textContent = finalReply || streamed || 'Done.';
    if (state.voiceOutput && 'speechSynthesis' in window) {
      speechSynthesis.cancel();
      speechSynthesis.speak(new SpeechSynthesisUtterance(replyElement.textContent));
    }
    await Promise.all([refreshCart(), refreshOrders()]);
  } catch (error) {
    replyElement.textContent = error.message;
  }
  $('#messages').scrollTop = $('#messages').scrollHeight;
}

function formObject(form) {
  const data = Object.fromEntries(new FormData(form).entries());
  if (data.allergens != null) data.allergens = String(data.allergens).split(',').map((x) => x.trim()).filter(Boolean);
  if (data.budget != null) data.budget = Number(data.budget);
  return data;
}

$$('[data-auth-tab]').forEach((button) => button.addEventListener('click', () => {
  $$('[data-auth-tab]').forEach((item) => item.classList.toggle('active', item === button));
  for (const name of ['demo', 'signup', 'login']) $(`#${name}Form`).classList.toggle('hidden', name !== button.dataset.authTab);
  setAuthMessage('');
}));

$('#demoForm').addEventListener('submit', async (event) => {
  event.preventDefault();
  try {
    const profile = formObject(event.currentTarget);
    const { token } = await api('/api/eval/token', { method: 'POST', body: JSON.stringify(profile) });
    state.token = token;
    localStorage.setItem('twiggy_token', token);
    await loadMe();
    addMessage('assistant', `Demo profile ready for ${state.user.city}. Tell me what you want to eat.`);
  } catch (error) { setAuthMessage(error.message); }
});

$('#signupForm').addEventListener('submit', async (event) => {
  event.preventDefault();
  try {
    const result = await api('/api/auth/signup', { method: 'POST', body: JSON.stringify(formObject(event.currentTarget)) });
    state.token = result.token;
    localStorage.setItem('twiggy_token', result.token);
    await loadMe();
  } catch (error) { setAuthMessage(error.message); }
});

$('#loginForm').addEventListener('submit', async (event) => {
  event.preventDefault();
  try {
    const result = await api('/api/auth/login', { method: 'POST', body: JSON.stringify(formObject(event.currentTarget)) });
    state.token = result.token;
    localStorage.setItem('twiggy_token', result.token);
    await loadMe();
  } catch (error) { setAuthMessage(error.message); }
});

$('#logoutBtn').addEventListener('click', async () => {
  try { await api('/api/auth/logout', { method: 'POST', body: '{}' }); } catch {}
  state.token = ''; state.user = null; state.cart = null; state.orders = [];
  localStorage.removeItem('twiggy_token');
  renderAuthState(); renderCart(null); renderOrders();
});

$('#profileForm').addEventListener('submit', async (event) => {
  event.preventDefault();
  try {
    const { user } = await api('/api/me/profile', { method: 'PATCH', body: JSON.stringify(formObject(event.currentTarget)) });
    state.user = user;
    renderProfile();
    await Promise.all([refreshCart(), searchRestaurants()]);
    addMessage('assistant', 'Safety profile saved. I’ll use the updated diet, allergens and budget for every tool call.');
  } catch (error) { addMessage('assistant', error.message); }
});

$('#chatForm').addEventListener('submit', async (event) => {
  event.preventDefault();
  const input = $('#chatInput');
  const message = input.value.trim();
  if (!message) return;
  input.value = '';
  await sendChat(message);
});

$$('[data-prompt]').forEach((button) => button.addEventListener('click', () => sendChat(button.dataset.prompt)));
$('#previewBtn').addEventListener('click', () => sendChat('Preview my cart'));
$('#confirmBtn').addEventListener('click', () => sendChat('yes'));
$('#clearCartBtn').addEventListener('click', async () => {
  if (!state.token) return;
  const { cart } = await api('/api/cart', { method: 'DELETE' });
  renderCart(cart);
});
$('#refreshOrdersBtn').addEventListener('click', refreshOrders);
$('#searchForm').addEventListener('submit', async (event) => {
  event.preventDefault();
  await searchRestaurants(new FormData(event.currentTarget));
});

document.addEventListener('click', async (event) => {
  const menuButton = event.target.closest('[data-menu]');
  if (menuButton) return showMenu(menuButton.dataset.menu);
  const addButton = event.target.closest('[data-add]');
  if (addButton) return addDish(addButton.dataset.add);
  const cancelButton = event.target.closest('[data-cancel-order]');
  if (cancelButton) {
    await api(`/api/orders/${cancelButton.dataset.cancelOrder}/cancel`, { method: 'POST', body: '{}' });
    return refreshOrders();
  }
  const cartButton = event.target.closest('[data-cart-action]');
  if (cartButton && state.cart) {
    const item = state.cart.items.find((x) => x.dish_id === cartButton.dataset.dish);
    if (!item) return;
    const quantity = cartButton.dataset.cartAction === 'increase' ? item.quantity + 1 : cartButton.dataset.cartAction === 'decrease' ? item.quantity - 1 : 0;
    const { cart } = await api(`/api/cart/items/${item.dish_id}`, { method: 'PATCH', body: JSON.stringify({ quantity }) });
    renderCart(cart);
  }
});

$('#voiceOutputBtn').addEventListener('click', (event) => {
  state.voiceOutput = !state.voiceOutput;
  event.currentTarget.textContent = `Voice replies: ${state.voiceOutput ? 'on' : 'off'}`;
  event.currentTarget.setAttribute('aria-pressed', String(state.voiceOutput));
});

$('#voiceBtn').addEventListener('click', () => {
  const Recognition = window.SpeechRecognition || window.webkitSpeechRecognition;
  if (!Recognition) {
    addMessage('assistant', 'Voice input is not supported in this browser. You can still type in English or Hinglish.');
    return;
  }
  const recognition = new Recognition();
  recognition.lang = 'en-IN';
  recognition.interimResults = false;
  recognition.onresult = (event) => {
    const transcript = event.results[0][0].transcript;
    $('#chatInput').value = transcript;
    sendChat(transcript);
  };
  recognition.onerror = () => addMessage('assistant', 'I could not hear that clearly. Please try again or type your order.');
  recognition.start();
  addMessage('assistant', 'Listening… say your order.');
});

async function init() {
  try {
    const health = await api('/health');
    $('#connectionBadge').textContent = `API live · ${health.restaurants} restaurants`;
  } catch {
    $('#connectionBadge').textContent = 'API unavailable';
  }
  const hour = Number(new Intl.DateTimeFormat('en-IN', { hour: 'numeric', hour12: false, timeZone: 'Asia/Kolkata' }).format(new Date()));
  const suggestion = hour < 11 ? 'breakfast dosa or idli' : hour < 16 ? 'a lunch thali or biryani' : hour < 20 ? 'evening chaat' : 'a light dinner';
  $('#welcomeText').textContent = `Start the demo or log in, then tell me what you feel like eating. For this time of day, ${suggestion} could work.`;
  await loadMe();
  renderAuthState();
  if (!state.token) searchRestaurants().catch(() => {});
}

init();
