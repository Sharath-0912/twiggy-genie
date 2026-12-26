// Copyright 2026 Kanthi Sharath Kumar. Licensed under the MIT License.
import path from 'node:path';
import express from 'express';
import { config } from './config.js';
import { Store } from './store.js';
import { CommerceService } from './domain.js';
import { AuthService, publicUser } from './auth.js';
import { GenieAgent } from './agent.js';
import { handleMcpRequest } from './mcp.js';
import { executeTool } from './tools.js';
import { AppError, badRequest } from './errors.js';

function asyncRoute(handler) {
  return (req, res, next) => Promise.resolve(handler(req, res, next)).catch(next);
}

function parseBoolean(value) {
  if (value == null) return undefined;
  if (typeof value === 'boolean') return value;
  return ['true', '1', 'yes'].includes(String(value).toLowerCase());
}

function numericFilters(query) {
  const out = { ...query };
  for (const key of ['max_price', 'min_rating', 'max_eta_minutes', 'spice_min', 'spice_max', 'limit']) {
    if (out[key] != null) out[key] = Number(out[key]);
  }
  for (const key of ['veg_only', 'open_only', 'safe_only']) {
    if (out[key] != null) out[key] = parseBoolean(out[key]);
  }
  return out;
}

export function createApp(options = {}) {
  const store = new Store(options.dataFile ?? config.dataFile);
  const commerce = new CommerceService(store);
  const auth = new AuthService(store);
  const agent = new GenieAgent(store, commerce);
  const app = express();

  app.disable('x-powered-by');
  app.use((req, res, next) => {
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('X-Frame-Options', 'DENY');
    res.setHeader('Referrer-Policy', 'no-referrer');
    res.setHeader('Permissions-Policy', 'microphone=(self)');
    next();
  });
  app.use(express.json({ limit: '1mb' }));

  const requireAuth = (req, res, next) => {
    try {
      req.user = auth.authenticate(req.headers.authorization);
      next();
    } catch (error) {
      next(error);
    }
  };
  const optionalAuth = (req, res, next) => {
    if (req.headers.authorization) return requireAuth(req, res, next);
    req.user = {
      id: 'guest', name: 'Guest', email: '', address: 'Bengaluru city centre', city: 'Bengaluru',
      lat: 12.968, lng: 77.587, diet: 'nonveg', allergens: [], budget: 500
    };
    next();
  };

  app.get('/health', (req, res) => {
    res.json({
      ok: true,
      service: 'twiggy-genie',
      version: '1.0.0',
      restaurants: commerce.restaurants.length,
      dishes: commerce.dishes.length,
      mcp_endpoint: '/mcp'
    });
  });

  app.post('/api/auth/signup', asyncRoute(async (req, res) => res.status(201).json(auth.signup(req.body || {}))));
  app.post('/api/auth/login', asyncRoute(async (req, res) => res.json(auth.login(req.body || {}))));
  app.post('/api/auth/logout', requireAuth, asyncRoute(async (req, res) => res.json(auth.logout(req.headers.authorization))));

  // Required automated-test contract: fresh user + bearer token for MCP.
  app.post('/api/eval/token', asyncRoute(async (req, res) => {
    const { token } = auth.createEvalUser(req.body || {});
    res.json({ token });
  }));

  app.get('/api/me', requireAuth, (req, res) => res.json({ user: publicUser(req.user) }));
  app.patch('/api/me/profile', requireAuth, asyncRoute(async (req, res) => {
    res.json({ user: auth.updateProfile(req.user, req.body || {}) });
  }));

  app.get('/api/restaurants', optionalAuth, asyncRoute(async (req, res) => {
    res.json(commerce.searchRestaurants(req.user, numericFilters(req.query)));
  }));
  app.get('/api/restaurants/:id/menu', optionalAuth, asyncRoute(async (req, res) => {
    res.json(commerce.getMenu(req.user, req.params.id, numericFilters(req.query)));
  }));

  app.get('/api/cart', requireAuth, (req, res) => res.json({ cart: commerce.cartView(req.user) }));
  app.post('/api/cart/items', requireAuth, asyncRoute(async (req, res) => res.status(201).json(commerce.addToCart(req.user, req.body || {}))));
  app.patch('/api/cart/items/:dishId', requireAuth, asyncRoute(async (req, res) => {
    res.json(commerce.updateCartItem(req.user, { dish_id: req.params.dishId, quantity: req.body?.quantity }));
  }));
  app.delete('/api/cart/items/:dishId', requireAuth, asyncRoute(async (req, res) => {
    res.json(commerce.removeFromCart(req.user, { dish_id: req.params.dishId }));
  }));
  app.delete('/api/cart', requireAuth, asyncRoute(async (req, res) => res.json(commerce.clearCart(req.user))));

  app.post('/api/orders/preview', requireAuth, asyncRoute(async (req, res) => res.json(commerce.previewOrder(req.user, req.body || {}))));
  app.post('/api/orders', requireAuth, asyncRoute(async (req, res) => res.status(201).json(commerce.placeOrder(req.user, req.body || {}))));
  app.get('/api/orders', requireAuth, (req, res) => res.json({ orders: commerce.listOrders(req.user) }));
  app.get('/api/orders/:id', requireAuth, asyncRoute(async (req, res) => res.json(commerce.trackOrder(req.user, req.params.id))));
  app.post('/api/orders/:id/cancel', requireAuth, asyncRoute(async (req, res) => res.json(commerce.cancelOrder(req.user, req.params.id))));

  app.get('/api/orders/:id/events', requireAuth, (req, res) => {
    let tracked;
    try {
      tracked = commerce.trackOrder(req.user, req.params.id);
    } catch (error) {
      return res.status(error.status || 500).json({ error: { code: error.code, message: error.message } });
    }
    res.writeHead(200, {
      'content-type': 'text/event-stream',
      'cache-control': 'no-cache',
      connection: 'keep-alive'
    });
    const send = () => {
      const current = commerce.trackOrder(req.user, req.params.id).order;
      res.write(`event: order\ndata: ${JSON.stringify({ order: current })}\n\n`);
      if (['DELIVERED', 'CANCELLED'].includes(current.status)) {
        clearInterval(timer);
        res.end();
      }
    };
    res.write(`event: order\ndata: ${JSON.stringify(tracked)}\n\n`);
    const timer = setInterval(send, 1000);
    req.on('close', () => clearInterval(timer));
  });

  app.post('/api/genie/chat', requireAuth, asyncRoute(async (req, res) => {
    const message = String(req.body?.message || '').trim();
    if (!message) throw badRequest('MESSAGE_REQUIRED', 'Message is required.');
    const wantsStream = req.body?.stream !== false && String(req.headers.accept || '').includes('text/event-stream');
    if (!wantsStream) {
      const result = await agent.chat(req.user, message, { conversationId: req.body?.conversation_id || 'main' });
      return res.json(result);
    }
    res.writeHead(200, {
      'content-type': 'text/event-stream',
      'cache-control': 'no-cache',
      connection: 'keep-alive',
      'x-accel-buffering': 'no'
    });
    const emit = (event, data) => {
      res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
      if (event === 'final') {
        const words = String(data.reply || '').split(/(\s+)/);
        for (const word of words) res.write(`event: message_delta\ndata: ${JSON.stringify({ delta: word })}\n\n`);
      }
    };
    try {
      await agent.chat(req.user, message, { conversationId: req.body?.conversation_id || 'main', emit });
    } catch (error) {
      emit('error', { error: { code: error.code || 'AGENT_ERROR', message: error.message } });
    } finally {
      res.end();
    }
  }));

  // Direct tool execution for the first-party web UI's buttons. External AI
  // clients use /mcp; both paths share executeTool and the same guardrails.
  app.post('/api/tools/:name', requireAuth, asyncRoute(async (req, res) => {
    res.json(executeTool(commerce, req.user, req.params.name, req.body || {}));
  }));

  app.all('/mcp', asyncRoute(async (req, res) => handleMcpRequest(req, res, { auth, commerce })));

  app.use(express.static(path.join(config.root, 'public'), { extensions: ['html'] }));
  app.get('*', (req, res, next) => {
    if (req.path.startsWith('/api/') || req.path === '/mcp') return next();
    res.sendFile(path.join(config.root, 'public', 'index.html'));
  });

  app.use((error, req, res, next) => {
    if (res.headersSent) return next(error);
    const status = error instanceof AppError ? error.status : 500;
    res.status(status).json({
      error: {
        code: error.code || 'INTERNAL_ERROR',
        message: status === 500 ? 'Something went wrong.' : error.message,
        details: error.details || null
      }
    });
    if (status === 500) console.error(error);
  });

  return { app, store, commerce, auth, agent };
}
