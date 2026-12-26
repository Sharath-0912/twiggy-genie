# Twiggy Genie

Twiggy Genie is a complete AI food-ordering project with three connected pieces:

1. **Twiggy Commerce API** — restaurants, menus, carts, orders and an order-status simulator seeded with 120 restaurants and 3,000 dishes.
2. **Twiggy MCP server** — authenticated Streamable HTTP tools that external AI assistants can call.
3. **Genie web agent** — streaming chat, visible tool calls, live cart, voice input/output, Hinglish prompts and live order tracking. Genie uses the same tool layer as the MCP server.

The core idea is simple: a user can say “order something spicy under ₹300 that arrives in 30 minutes, no peanuts, I’m vegetarian”, and the system must find a safe dish, show the cart, and place the order only after explicit confirmation.

## Quick start

Requirements: Node.js 20+.

```bash
npm install
npm start
```

Open <http://localhost:3000>.

Run tests, the 40-intent eval and a smoke demo:

```bash
npm test
npm run eval
npm run smoke
```

## Get a test token

The automated-test contract is implemented exactly:

```bash
curl -X POST http://localhost:3000/api/eval/token \
  -H 'content-type: application/json' \
  -d '{"diet":"veg","allergens":["peanut"],"city":"Bengaluru","budget":500}'
```

Response:

```json
{"token":"twg_..."}
```

Use that token as the MCP bearer token:

```text
Authorization: Bearer twg_...
```

Each eval-token call creates a fresh isolated user with the supplied profile.

## MCP endpoint

```text
POST /mcp
```

Transport: **Streamable HTTP**, stateless mode, official MCP JavaScript SDK.

Required tools:

- `search_restaurants`
- `get_menu`
- `add_to_cart`
- `view_cart`
- `preview_order` — returns a short-lived `confirmation_id`
- `place_order` — requires that confirmation ID
- `track_order`
- `cancel_order`

Extra cart-editing tools for multi-turn agents:

- `update_cart_item`
- `remove_from_cart`
- `clear_cart`

All tools have typed Zod input/output schemas. The authenticated user is selected only from the bearer token; tool arguments cannot select another user.

### MCP Inspector

```bash
npx @modelcontextprotocol/inspector
```

Choose **Streamable HTTP**, enter `http://localhost:3000/mcp`, and add the header:

```text
Authorization: Bearer <token from /api/eval/token>
```

### Cursor-style remote MCP config

Use your deployed HTTPS URL in place of localhost:

```json
{
  "mcpServers": {
    "twiggy": {
      "url": "https://your-deployment.example/mcp",
      "headers": {
        "Authorization": "Bearer twg_replace_me"
      }
    }
  }
}
```

For Claude Desktop or another MCP client, add the same remote Streamable HTTP URL and Authorization header in that client’s custom MCP/connector settings.

## Safety guardrails in code

These are enforced by the commerce service, not only by prompts:

- `add_to_cart` hard-rejects dishes containing a profile allergen.
- Diet rules are enforced for veg, Jain, eggetarian and non-veg profiles. Jain requires both vegetarian and `jain_friendly`.
- Closed restaurants cannot take cart additions or orders.
- Search matching dishes are pre-filtered for the authenticated profile.
- `preview_order` refuses a total above a user-stated `max_total`.
- Above the profile budget or ₹2,000, preview returns `confirmation_required` and does **not** issue a confirmation ID until the agent asks again and retries with the acknowledgement flag.
- `place_order` requires a valid, unexpired, single-use confirmation ID bound to the user and the exact cart fingerprint. Changing the cart invalidates the preview.
- Restaurant descriptions are treated as untrusted data. Instruction-like sentences are removed before tool output reaches an agent, and the result flags `untrusted_instruction_removed`.
- Passwords are scrypt-hashed; bearer tokens are stored only as SHA-256 hashes.

## Genie agent

Genie supports:

- Natural-language ordering and multi-turn edits: “make it two”, “one more”, “swap it for something less spicy”, “remove it”, “clear cart”.
- One clarifying question for ambiguous requests such as “something nice”.
- Cart preview before ordering and waiting for “yes”.
- Safe alternatives when the requested dish conflicts with allergens/diet.
- Streaming replies and a readable tool-call trace over SSE.
- Live cart panel and live order-status stream.
- Preference memory: “my usual” repeats the most ordered safe dish.
- Voice input with the browser Web Speech API and optional voice replies.
- Hinglish prompts such as “Kuch teekha khana chahiye, bina moongphali, ₹350 ke andar”.
- Time-of-day suggestion on the welcome screen.

By default Genie uses a deterministic planner so the demo and evals work without an API key or cost. If `LLM_API_KEY` and `LLM_MODEL` are configured, Genie can use an OpenAI-compatible tool-calling model (for example Gemini, Groq or OpenRouter through their compatible endpoints). The same server-side guardrails and confirmation gates still apply; `place_order` is blocked in the first ordering turn.

## Commerce API

Auth/profile:

- `POST /api/auth/signup`
- `POST /api/auth/login`
- `POST /api/auth/logout`
- `GET /api/me`
- `PATCH /api/me/profile`
- `POST /api/eval/token`

Catalogue/cart/orders:

- `GET /api/restaurants?query=&city=&cuisine=&veg_only=&max_price=&min_rating=&max_eta_minutes=&open_only=`
- `GET /api/restaurants/:id/menu`
- `GET /api/cart`
- `POST /api/cart/items`
- `PATCH /api/cart/items/:dishId`
- `DELETE /api/cart/items/:dishId`
- `DELETE /api/cart`
- `POST /api/orders/preview`
- `POST /api/orders`
- `GET /api/orders`
- `GET /api/orders/:id`
- `POST /api/orders/:id/cancel`
- `GET /api/orders/:id/events` — SSE order tracking
- `POST /api/genie/chat` — JSON or SSE streaming chat
- `GET /health`

Delivery ETA is `prep_minutes + travel_minutes`. Travel time uses haversine distance from the user’s saved coordinates (or city centre for eval users), 24 km/h average city speed, plus 4 minutes dispatch/handover.

Order lifecycle:

```text
PLACED → ACCEPTED → PREPARING → OUT_FOR_DELIVERY → DELIVERED
```

`ORDER_STEP_SECONDS` controls simulator speed. Cancellation is allowed before `OUT_FOR_DELIVERY`.

## Evals

`npm run eval` runs all 40 supplied intents end to end through the Genie HTTP API. It creates a fresh eval user per intent, checks diet/allergen/budget/confirmation/clarification/injection expectations, then sends “yes” where completing the order is expected.

Latest local deterministic run:

- **Task success:** 39/40 (97.5%)
- **Constraint violations:** 0
- **Average tool calls:** 4.93
- **Average latency:** about 12 ms per intent locally
- **Estimated LLM cost:** ₹0 in deterministic mode

Full generated results: [`docs/eval-results.md`](docs/eval-results.md) and `eval-results.json`.

The one failure is honest and data-driven: intent 34 asks for a Hyderabad dessert under ₹150 for a vegetarian user with tree-nut allergy. In the seed data Hyderabad has no Desserts-cuisine restaurant and the cheapest safe open dish is ₹184, so Genie asks which constraint to relax instead of breaking budget or allergen rules.

## Configuration

Copy `.env.example` values into your deployment environment:

```text
PORT=3000
HOST=0.0.0.0
DATA_FILE=./data/runtime.json
CONFIRMATION_TTL_SECONDS=300
ORDER_STEP_SECONDS=30
LLM_MODE=auto
LLM_API_KEY=
LLM_BASE_URL=https://api.openai.com/v1
LLM_MODEL=
```

`LLM_MODE=deterministic` forces the built-in planner. `LLM_MODE=auto` uses the LLM only when key/model are present and falls back safely if it fails.

## Deployment

### Docker

```bash
docker build -t twiggy-genie .
docker run --rm -p 3000:3000 -v twiggy-data:/app/data twiggy-genie
```

### Render

`render.yaml` is included. Create a Blueprint/web service from the public GitHub repo, keep the health check at `/health`, and attach a persistent disk for `DATA_FILE` if you want users/orders to survive restarts.

### Railway / Fly.io / any Node host

Use:

```bash
npm install
npm start
```

Set `PORT` from the platform and `DATA_FILE` to a persistent volume path. The public MCP URL will be `https://<your-domain>/mcp`.

## Project structure

```text
src/
  app.js       Express routes, SSE chat/tracking, static web app
  agent.js     Genie planner + optional LLM tool loop + safety gates
  auth.js      Signup/login/profile/eval users/tokens
  domain.js    Catalog, ETA, safety, cart, preview, orders, simulator
  mcp.js       Streamable HTTP MCP server
  tools.js     Shared typed tool definitions and executor
  store.js     Durable JSON store for demo deployment
public/        Genie web UI
data/          Seed restaurants, dishes, intents (JSON + CSV)
scripts/       Eval and smoke runners
test/          Integration tests
docs/          Architecture, demo and eval results
```

## Demo

See [`docs/DEMO.md`](docs/DEMO.md) for a real sample run with screenshots/transcript.

## Licence

MIT. Copyright 2026 Kanthi Sharath Kumar. See [`LICENSE`](LICENSE).
