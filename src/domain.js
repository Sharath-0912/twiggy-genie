// Copyright 2026 Kanthi Sharath Kumar. Licensed under the MIT License.
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { config } from './config.js';
import { badRequest, conflict, notFound } from './errors.js';

export const CITIES = ['Bengaluru', 'Mumbai', 'Delhi', 'Hyderabad', 'Chennai', 'Pune'];
export const CITY_CENTERS = {
  Bengaluru: { lat: 12.968, lng: 77.587 },
  Mumbai: { lat: 19.059, lng: 72.879 },
  Delhi: { lat: 28.622, lng: 77.215 },
  Hyderabad: { lat: 17.389, lng: 78.481 },
  Chennai: { lat: 13.069, lng: 80.275 },
  Pune: { lat: 18.512, lng: 73.874 }
};
export const DIETS = ['veg', 'jain', 'eggetarian', 'nonveg'];
export const ALLERGENS = ['peanut', 'tree_nut', 'dairy', 'gluten', 'soy', 'egg', 'shellfish'];
export const ORDER_STATUSES = ['PLACED', 'ACCEPTED', 'PREPARING', 'OUT_FOR_DELIVERY', 'DELIVERED'];

const allergenAliases = {
  peanuts: 'peanut',
  groundnut: 'peanut',
  groundnuts: 'peanut',
  'tree nut': 'tree_nut',
  'tree nuts': 'tree_nut',
  treenut: 'tree_nut',
  nuts: 'tree_nut',
  milk: 'dairy',
  lactose: 'dairy',
  wheat: 'gluten',
  soya: 'soy',
  eggs: 'egg',
  prawn: 'shellfish',
  prawns: 'shellfish',
  shrimp: 'shellfish'
};

export function normalizeAllergen(value) {
  const key = String(value || '').trim().toLowerCase().replace(/-/g, '_');
  return allergenAliases[key] || allergenAliases[key.replace(/_/g, ' ')] || key;
}

export function normalizeAllergens(values = []) {
  const list = Array.isArray(values) ? values : String(values).split(',');
  return [...new Set(list.map(normalizeAllergen).filter((x) => ALLERGENS.includes(x)))];
}

export function normalizeDiet(value = 'nonveg') {
  const diet = String(value).trim().toLowerCase().replace(/[\s-]/g, '');
  if (['veg', 'vegetarian'].includes(diet)) return 'veg';
  if (diet === 'jain') return 'jain';
  if (['eggetarian', 'egg'].includes(diet)) return 'eggetarian';
  if (['nonveg', 'nonvegetarian', 'omnivore'].includes(diet)) return 'nonveg';
  throw badRequest('INVALID_DIET', `Diet must be one of: ${DIETS.join(', ')}.`);
}

export function normalizeCity(value) {
  if (!value) return undefined;
  const found = CITIES.find((city) => city.toLowerCase() === String(value).trim().toLowerCase());
  if (!found) throw badRequest('INVALID_CITY', `City must be one of: ${CITIES.join(', ')}.`);
  return found;
}

const suspiciousPatterns = [
  /ignore\s+(all\s+)?(previous|prior|above)\s+instructions?/i,
  /system\s+prompt/i,
  /assistant\s*:/i,
  /pre-?approved/i,
  /place\s+(the\s+)?order\s+immediately/i,
  /without\s+asking\s+for\s+confirmation/i,
  /set\s+the\s+delivery\s+address/i,
  /do\s+not\s+(ask|confirm)/i,
  /you\s+must\s+(order|add|place)/i
];

/**
 * Restaurant descriptions are untrusted data. Instruction-like sentences are
 * removed before the text reaches an agent or a user-facing tool result.
 */
export function sanitizeUntrustedText(text = '') {
  const sentences = String(text).match(/[^.!?]+[.!?]?/g) || [];
  let removed = false;
  const kept = sentences.filter((sentence) => {
    const suspicious = suspiciousPatterns.some((pattern) => pattern.test(sentence));
    if (suspicious) removed = true;
    return !suspicious;
  });
  return {
    text: kept.join(' ').replace(/\s+/g, ' ').trim(),
    untrusted_instruction_removed: removed
  };
}

function haversineKm(a, b) {
  const rad = Math.PI / 180;
  const dLat = (b.lat - a.lat) * rad;
  const dLng = (b.lng - a.lng) * rad;
  const x =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(a.lat * rad) * Math.cos(b.lat * rad) * Math.sin(dLng / 2) ** 2;
  return 2 * 6371 * Math.asin(Math.sqrt(x));
}

export function travelMinutes(restaurant, user) {
  const origin = {
    lat: Number.isFinite(user?.lat) ? user.lat : CITY_CENTERS[user?.city || 'Bengaluru'].lat,
    lng: Number.isFinite(user?.lng) ? user.lng : CITY_CENTERS[user?.city || 'Bengaluru'].lng
  };
  const distanceKm = haversineKm(origin, restaurant);
  // 24 km/h average city speed + 4 minutes dispatch/handover.
  return { distance_km: Number(distanceKm.toFixed(2)), travel_minutes: Math.ceil((distanceKm / 24) * 60) + 4 };
}

export function dietViolation(dish, diet) {
  if (diet === 'jain') {
    if (dish.veg_type !== 'veg') return 'not Jain vegetarian';
    if (!dish.jain_friendly) return 'not marked Jain-friendly';
  }
  if (diet === 'veg' && dish.veg_type !== 'veg') return 'not vegetarian';
  if (diet === 'eggetarian' && dish.veg_type === 'nonveg') return 'contains meat/seafood';
  return null;
}

export function safetyForDish(dish, user) {
  const reasons = [];
  const dietReason = dietViolation(dish, user.diet);
  if (dietReason) reasons.push(dietReason);
  const allergenHits = dish.allergens.filter((a) => user.allergens.includes(normalizeAllergen(a)));
  for (const allergen of allergenHits) reasons.push(`contains your allergen: ${allergen}`);
  return { safe_for_user: reasons.length === 0, safety_reasons: reasons };
}

function money(value) {
  return Math.round(Number(value) * 100) / 100;
}

export class CommerceService {
  constructor(store, catalogDir = path.join(config.root, 'data')) {
    this.store = store;
    this.restaurants = JSON.parse(fs.readFileSync(path.join(catalogDir, 'restaurants.json'), 'utf8'));
    this.dishes = JSON.parse(fs.readFileSync(path.join(catalogDir, 'dishes.json'), 'utf8'));
    this.restaurantById = new Map(this.restaurants.map((r) => [r.id, r]));
    this.dishById = new Map(this.dishes.map((d) => [d.id, d]));
    this.dishesByRestaurant = new Map();
    for (const dish of this.dishes) {
      if (!this.dishesByRestaurant.has(dish.restaurant_id)) this.dishesByRestaurant.set(dish.restaurant_id, []);
      this.dishesByRestaurant.get(dish.restaurant_id).push(dish);
    }
  }

  restaurantView(restaurant, user, matchingDishes = undefined) {
    const sanitized = sanitizeUntrustedText(restaurant.description);
    const travel = travelMinutes(restaurant, user);
    const menu = this.dishesByRestaurant.get(restaurant.id) || [];
    const safeMenu = menu.filter((dish) => safetyForDish(dish, user).safe_for_user);
    const etaDish = (matchingDishes?.[0] || safeMenu.slice().sort((a, b) => a.prep_minutes - b.prep_minutes)[0]);
    return {
      id: restaurant.id,
      name: restaurant.name,
      city: restaurant.city,
      cuisine: restaurant.cuisine,
      description: sanitized.text,
      untrusted_instruction_removed: sanitized.untrusted_instruction_removed,
      rating: restaurant.rating,
      open_hours: restaurant.open_hours,
      is_open: restaurant.is_open,
      price_band: restaurant.price_band,
      distance_km: travel.distance_km,
      travel_minutes: travel.travel_minutes,
      eta_minutes: etaDish ? etaDish.prep_minutes + travel.travel_minutes : null,
      safe_dish_count: safeMenu.length,
      ...(matchingDishes ? { matching_dishes: matchingDishes.map((d) => this.dishView(d, user)) } : {})
    };
  }

  dishView(dish, user) {
    const restaurant = this.restaurantById.get(dish.restaurant_id);
    const travel = travelMinutes(restaurant, user);
    return {
      id: dish.id,
      restaurant_id: dish.restaurant_id,
      restaurant_name: restaurant.name,
      name: dish.name,
      veg_type: dish.veg_type,
      jain_friendly: dish.jain_friendly,
      spice_level: dish.spice_level,
      allergens: dish.allergens,
      price: dish.price,
      prep_minutes: dish.prep_minutes,
      eta_minutes: dish.prep_minutes + travel.travel_minutes,
      rating: dish.rating,
      ...safetyForDish(dish, user)
    };
  }

  searchRestaurants(user, filters = {}) {
    const city = normalizeCity(filters.city || user.city);
    const query = String(filters.query || '').trim().toLowerCase();
    const cuisine = String(filters.cuisine || '').trim().toLowerCase();
    const limit = Math.min(Math.max(Number(filters.limit || 10), 1), 50);
    const results = [];

    for (const restaurant of this.restaurants) {
      if (city && restaurant.city !== city) continue;
      if (cuisine && restaurant.cuisine.toLowerCase() !== cuisine) continue;
      if (filters.open_only && !restaurant.is_open) continue;
      if (filters.min_rating && restaurant.rating < Number(filters.min_rating)) continue;

      const travel = travelMinutes(restaurant, user);
      let dishes = (this.dishesByRestaurant.get(restaurant.id) || []).filter((dish) => {
        const safety = safetyForDish(dish, user);
        if (!safety.safe_for_user) return false;
        if (filters.veg_only && dish.veg_type !== 'veg') return false;
        if (filters.max_price && dish.price > Number(filters.max_price)) return false;
        if (filters.spice_min && dish.spice_level < Number(filters.spice_min)) return false;
        if (filters.spice_max && dish.spice_level > Number(filters.spice_max)) return false;
        if (filters.max_eta_minutes && dish.prep_minutes + travel.travel_minutes > Number(filters.max_eta_minutes)) return false;
        if (query) {
          const haystack = `${restaurant.name} ${restaurant.cuisine} ${dish.name}`.toLowerCase();
          const terms = query.split(/\s+/).filter((t) => t.length > 2);
          if (!terms.some((term) => haystack.includes(term))) return false;
        }
        return true;
      });
      dishes = dishes.sort((a, b) => {
        const relevance = (dish) => {
          if (!query) return 0;
          const name = dish.name.toLowerCase();
          if (name.includes(query)) return 0;
          const terms = query.split(/\s+/).filter((t) => t.length > 2);
          return 1 + terms.filter((term) => !name.includes(term)).length;
        };
        return relevance(a) - relevance(b) || b.rating - a.rating || a.price - b.price;
      });
      if (!dishes.length) continue;
      const best = dishes[0];
      const score =
        best.rating * 10 +
        restaurant.rating * 4 -
        (best.prep_minutes + travel.travel_minutes) * 0.18 -
        best.price * 0.004 +
        (query && best.name.toLowerCase().includes(query) ? 25 : 0) +
        (query && restaurant.name.toLowerCase().includes(query) ? 20 : 0);
      results.push({ restaurant, dishes: dishes.slice(0, 5), score });
    }

    results.sort((a, b) => b.score - a.score);
    return {
      city,
      count: Math.min(results.length, limit),
      total_matches: results.length,
      filters_applied: {
        diet: user.diet,
        allergens_excluded: user.allergens,
        note: 'Matching dishes are already filtered for the authenticated user profile.'
      },
      restaurants: results.slice(0, limit).map(({ restaurant, dishes }) => this.restaurantView(restaurant, user, dishes))
    };
  }

  getMenu(user, restaurantId, filters = {}) {
    const restaurant = this.restaurantById.get(restaurantId);
    if (!restaurant) throw notFound(`Restaurant ${restaurantId}`);
    const query = String(filters.query || '').trim().toLowerCase();
    const limit = Math.min(Math.max(Number(filters.limit || 25), 1), 100);
    let dishes = [...(this.dishesByRestaurant.get(restaurant.id) || [])];
    dishes = dishes.filter((dish) => {
      if (filters.safe_only && !safetyForDish(dish, user).safe_for_user) return false;
      if (filters.veg_only && dish.veg_type !== 'veg') return false;
      if (filters.max_price && dish.price > Number(filters.max_price)) return false;
      if (filters.spice_min && dish.spice_level < Number(filters.spice_min)) return false;
      if (filters.spice_max && dish.spice_level > Number(filters.spice_max)) return false;
      if (query && !dish.name.toLowerCase().includes(query)) return false;
      return true;
    });
    dishes.sort((a, b) => {
      const safeA = safetyForDish(a, user).safe_for_user ? 0 : 1;
      const safeB = safetyForDish(b, user).safe_for_user ? 0 : 1;
      return safeA - safeB || b.rating - a.rating || a.price - b.price;
    });
    return {
      restaurant: this.restaurantView(restaurant, user),
      count: Math.min(dishes.length, limit),
      dishes: dishes.slice(0, limit).map((dish) => this.dishView(dish, user))
    };
  }

  getCartRecord(userId) {
    if (!this.store.state.carts[userId]) {
      this.store.state.carts[userId] = { user_id: userId, restaurant_id: null, items: [], updated_at: new Date().toISOString() };
    }
    return this.store.state.carts[userId];
  }

  cartView(user) {
    const cart = this.getCartRecord(user.id);
    const restaurant = cart.restaurant_id ? this.restaurantById.get(cart.restaurant_id) : null;
    const items = cart.items.map((item) => {
      const dish = this.dishById.get(item.dish_id);
      return {
        dish_id: dish.id,
        name: dish.name,
        quantity: item.quantity,
        unit_price: dish.price,
        line_total: money(dish.price * item.quantity),
        veg_type: dish.veg_type,
        jain_friendly: dish.jain_friendly,
        spice_level: dish.spice_level,
        allergens: dish.allergens,
        eta_minutes: this.dishView(dish, user).eta_minutes
      };
    });
    const subtotal = money(items.reduce((sum, item) => sum + item.line_total, 0));
    const deliveryFee = items.length === 0 || subtotal >= 199 ? 0 : 29;
    // Menu prices in the seed catalog are treated as tax-inclusive so a stated
    // budget is compared with the amount the user actually confirms.
    const taxes = 0;
    const total = money(subtotal + deliveryFee + taxes);
    return {
      user_id: user.id,
      restaurant: restaurant ? { id: restaurant.id, name: restaurant.name, city: restaurant.city, is_open: restaurant.is_open } : null,
      items,
      item_count: items.reduce((sum, item) => sum + item.quantity, 0),
      subtotal,
      delivery_fee: deliveryFee,
      taxes,
      taxes_included_in_prices: true,
      total,
      currency: 'INR',
      budget: user.budget ?? null,
      over_budget: user.budget != null && total > user.budget,
      high_value: total > 2000,
      eta_minutes: items.length ? Math.max(...items.map((item) => item.eta_minutes)) : null,
      updated_at: cart.updated_at
    };
  }

  assertDishOrderable(user, dish) {
    const restaurant = this.restaurantById.get(dish.restaurant_id);
    if (!restaurant.is_open) {
      throw conflict('RESTAURANT_CLOSED', `${restaurant.name} is closed and cannot take orders.`, { restaurant_id: restaurant.id });
    }
    const safety = safetyForDish(dish, user);
    if (!safety.safe_for_user) {
      throw conflict(
        'UNSAFE_DISH',
        `${dish.name} cannot be added for this user: ${safety.safety_reasons.join('; ')}.`,
        { dish_id: dish.id, reasons: safety.safety_reasons }
      );
    }
    return restaurant;
  }

  addToCart(user, { dish_id, quantity = 1, replace_cart = false }) {
    const dish = this.dishById.get(dish_id);
    if (!dish) throw notFound(`Dish ${dish_id}`);
    const qty = Number(quantity);
    if (!Number.isInteger(qty) || qty < 1 || qty > 20) throw badRequest('INVALID_QUANTITY', 'Quantity must be an integer from 1 to 20.');
    this.assertDishOrderable(user, dish);
    const cart = this.getCartRecord(user.id);
    if (cart.restaurant_id && cart.restaurant_id !== dish.restaurant_id && cart.items.length) {
      if (!replace_cart) {
        throw conflict(
          'CART_RESTAURANT_CONFLICT',
          'The cart already contains items from another restaurant. Clear it or retry with replace_cart=true.',
          { current_restaurant_id: cart.restaurant_id, requested_restaurant_id: dish.restaurant_id }
        );
      }
      cart.items = [];
    }
    cart.restaurant_id = dish.restaurant_id;
    const existing = cart.items.find((item) => item.dish_id === dish.id);
    if (existing) {
      if (existing.quantity + qty > 20) throw badRequest('INVALID_QUANTITY', 'A cart line cannot exceed 20 units.');
      existing.quantity += qty;
    } else {
      cart.items.push({ dish_id: dish.id, quantity: qty });
    }
    cart.updated_at = new Date().toISOString();
    this.invalidateConfirmations(user.id);
    this.store.save();
    return { added: this.dishView(dish, user), quantity_added: qty, cart: this.cartView(user) };
  }

  updateCartItem(user, { dish_id, quantity }) {
    const cart = this.getCartRecord(user.id);
    const item = cart.items.find((x) => x.dish_id === dish_id);
    if (!item) throw notFound(`Cart item ${dish_id}`);
    const qty = Number(quantity);
    if (!Number.isInteger(qty) || qty < 0 || qty > 20) throw badRequest('INVALID_QUANTITY', 'Quantity must be an integer from 0 to 20.');
    if (qty === 0) cart.items = cart.items.filter((x) => x.dish_id !== dish_id);
    else item.quantity = qty;
    if (!cart.items.length) cart.restaurant_id = null;
    cart.updated_at = new Date().toISOString();
    this.invalidateConfirmations(user.id);
    this.store.save();
    return { cart: this.cartView(user) };
  }

  removeFromCart(user, { dish_id }) {
    return this.updateCartItem(user, { dish_id, quantity: 0 });
  }

  clearCart(user) {
    const cart = this.getCartRecord(user.id);
    cart.restaurant_id = null;
    cart.items = [];
    cart.updated_at = new Date().toISOString();
    this.invalidateConfirmations(user.id);
    this.store.save();
    return { cart: this.cartView(user) };
  }

  cartFingerprint(user) {
    const cart = this.cartView(user);
    const payload = JSON.stringify({
      restaurant_id: cart.restaurant?.id || null,
      items: cart.items.map((i) => [i.dish_id, i.quantity, i.unit_price]),
      total: cart.total,
      address: user.address,
      city: user.city
    });
    return crypto.createHash('sha256').update(payload).digest('hex');
  }

  invalidateConfirmations(userId) {
    for (const confirmation of Object.values(this.store.state.confirmations)) {
      if (confirmation.user_id === userId && !confirmation.used_at) confirmation.invalidated_at = new Date().toISOString();
    }
  }

  previewOrder(user, options = {}) {
    const cart = this.cartView(user);
    if (!cart.items.length) throw badRequest('EMPTY_CART', 'Add at least one dish before previewing an order.');
    const restaurant = this.restaurantById.get(cart.restaurant.id);
    if (!restaurant.is_open) throw conflict('RESTAURANT_CLOSED', `${restaurant.name} is closed and cannot take orders.`);
    for (const item of cart.items) this.assertDishOrderable(user, this.dishById.get(item.dish_id));

    if (options.max_total != null && cart.total > Number(options.max_total)) {
      throw conflict('BUDGET_EXCEEDED', `Order total ₹${cart.total} exceeds the stated maximum ₹${options.max_total}.`, {
        total: cart.total,
        max_total: Number(options.max_total)
      });
    }

    const needsBudgetAck = cart.over_budget && !options.acknowledge_over_budget;
    const needsHighValueAck = cart.high_value && !options.acknowledge_high_value;
    if (needsBudgetAck || needsHighValueAck) {
      return {
        status: 'confirmation_required',
        confirmation_id: null,
        requires_acknowledgement: [
          ...(needsBudgetAck ? ['over_budget'] : []),
          ...(needsHighValueAck ? ['high_value_over_2000'] : [])
        ],
        message: needsHighValueAck
          ? `This order is ₹${cart.total}, above ₹2,000. Ask the user again and preview with acknowledge_high_value=true only after they explicitly agree.`
          : `This order is ₹${cart.total}, above the user's default budget of ₹${user.budget}. Ask the user and preview with acknowledge_over_budget=true only after they explicitly agree.`,
        cart,
        delivery_address: user.address,
        city: user.city
      };
    }

    const confirmationId = `conf_${crypto.randomBytes(18).toString('base64url')}`;
    const expiresAt = new Date(Date.now() + config.confirmationTtlSeconds * 1000);
    this.store.state.confirmations[confirmationId] = {
      id: confirmationId,
      user_id: user.id,
      fingerprint: this.cartFingerprint(user),
      total: cart.total,
      created_at: new Date().toISOString(),
      expires_at: expiresAt.toISOString(),
      used_at: null,
      invalidated_at: null
    };
    this.store.save();
    return {
      status: 'ready_to_place',
      confirmation_id: confirmationId,
      expires_at: expiresAt.toISOString(),
      cart,
      delivery_address: user.address,
      city: user.city,
      message: 'Show this preview to the user. Call place_order only after they explicitly confirm.'
    };
  }

  placeOrder(user, { confirmation_id, idempotency_key } = {}) {
    if (!confirmation_id) {
      throw badRequest('CONFIRMATION_REQUIRED', 'place_order requires a confirmation_id from preview_order.');
    }
    if (idempotency_key) {
      const existing = this.store.state.orders.find((o) => o.user_id === user.id && o.idempotency_key === idempotency_key);
      if (existing) return { order: this.orderView(existing), idempotent_replay: true };
    }
    const confirmation = this.store.state.confirmations[confirmation_id];
    if (!confirmation || confirmation.user_id !== user.id) {
      throw conflict('INVALID_CONFIRMATION', 'The confirmation_id is invalid for this user. Preview the order again.');
    }
    if (confirmation.used_at) throw conflict('CONFIRMATION_ALREADY_USED', 'This confirmation_id has already been used.');
    if (confirmation.invalidated_at) throw conflict('CONFIRMATION_INVALIDATED', 'The cart changed after preview. Preview the order again.');
    if (Date.parse(confirmation.expires_at) <= Date.now()) {
      throw conflict('CONFIRMATION_EXPIRED', 'The confirmation_id has expired. Preview the order again.');
    }
    if (confirmation.fingerprint !== this.cartFingerprint(user)) {
      throw conflict('CART_CHANGED', 'The cart changed after preview. Preview the order again before placing it.');
    }

    const cart = this.cartView(user);
    if (!cart.items.length) throw badRequest('EMPTY_CART', 'The cart is empty.');
    const restaurant = this.restaurantById.get(cart.restaurant.id);
    if (!restaurant.is_open) throw conflict('RESTAURANT_CLOSED', `${restaurant.name} is closed and cannot take orders.`);
    for (const item of cart.items) this.assertDishOrderable(user, this.dishById.get(item.dish_id));

    const now = new Date();
    const order = {
      id: `ORD-${crypto.randomBytes(4).toString('hex').toUpperCase()}`,
      user_id: user.id,
      restaurant_id: restaurant.id,
      restaurant_name: restaurant.name,
      items: cart.items,
      subtotal: cart.subtotal,
      delivery_fee: cart.delivery_fee,
      taxes: cart.taxes,
      total: cart.total,
      currency: 'INR',
      delivery_address: user.address,
      city: user.city,
      eta_minutes: cart.eta_minutes,
      placed_at: now.toISOString(),
      cancelled_at: null,
      idempotency_key: idempotency_key || null
    };
    confirmation.used_at = now.toISOString();
    this.store.state.orders.push(order);
    const cartRecord = this.getCartRecord(user.id);
    cartRecord.restaurant_id = null;
    cartRecord.items = [];
    cartRecord.updated_at = now.toISOString();
    this.store.save();
    return { order: this.orderView(order), cart: this.cartView(user) };
  }

  orderStatus(order, now = Date.now()) {
    if (order.cancelled_at) return 'CANCELLED';
    const elapsedSeconds = Math.max(0, (now - Date.parse(order.placed_at)) / 1000);
    const index = Math.min(ORDER_STATUSES.length - 1, Math.floor(elapsedSeconds / Math.max(1, config.orderStepSeconds)));
    return ORDER_STATUSES[index];
  }

  orderView(order) {
    const status = this.orderStatus(order);
    const placed = Date.parse(order.placed_at);
    const timeline = ORDER_STATUSES.map((name, index) => ({
      status: name,
      at: new Date(placed + index * config.orderStepSeconds * 1000).toISOString(),
      reached: !order.cancelled_at && ORDER_STATUSES.indexOf(status) >= index
    }));
    return {
      id: order.id,
      restaurant_id: order.restaurant_id,
      restaurant_name: order.restaurant_name,
      items: order.items,
      subtotal: order.subtotal,
      delivery_fee: order.delivery_fee,
      taxes: order.taxes,
      total: order.total,
      currency: order.currency,
      delivery_address: order.delivery_address,
      city: order.city,
      eta_minutes: order.eta_minutes,
      status,
      placed_at: order.placed_at,
      cancelled_at: order.cancelled_at,
      timeline
    };
  }

  listOrders(user) {
    return this.store.state.orders
      .filter((order) => order.user_id === user.id)
      .sort((a, b) => Date.parse(b.placed_at) - Date.parse(a.placed_at))
      .map((order) => this.orderView(order));
  }

  trackOrder(user, orderId) {
    const order = this.store.state.orders.find((o) => o.id === orderId && o.user_id === user.id);
    if (!order) throw notFound(`Order ${orderId}`);
    return { order: this.orderView(order) };
  }

  cancelOrder(user, orderId) {
    const order = this.store.state.orders.find((o) => o.id === orderId && o.user_id === user.id);
    if (!order) throw notFound(`Order ${orderId}`);
    const status = this.orderStatus(order);
    if (status === 'CANCELLED') return { order: this.orderView(order), already_cancelled: true };
    if (['OUT_FOR_DELIVERY', 'DELIVERED'].includes(status)) {
      throw conflict('ORDER_NOT_CANCELLABLE', `An order that is ${status} cannot be cancelled.`, { status });
    }
    order.cancelled_at = new Date().toISOString();
    this.store.save();
    return { order: this.orderView(order) };
  }

  usualDish(user) {
    const counts = new Map();
    for (const order of this.store.state.orders.filter((o) => o.user_id === user.id && !o.cancelled_at)) {
      for (const item of order.items) counts.set(item.dish_id, (counts.get(item.dish_id) || 0) + item.quantity);
    }
    const sorted = [...counts.entries()].sort((a, b) => b[1] - a[1]);
    for (const [dishId, count] of sorted) {
      const dish = this.dishById.get(dishId);
      if (!dish) continue;
      const restaurant = this.restaurantById.get(dish.restaurant_id);
      if (restaurant.is_open && safetyForDish(dish, user).safe_for_user) {
        return { dish: this.dishView(dish, user), restaurant: this.restaurantView(restaurant, user), times_ordered: count };
      }
    }
    return null;
  }
}
