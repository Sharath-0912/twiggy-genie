# Twiggy Genie architecture

## Goal

Let a user order food safely through any MCP-capable assistant or through Twiggy’s own Genie chat, using the same commerce rules in both places.

```mermaid
flowchart LR
  User[User] --> Genie[Genie web app]
  External[Claude / ChatGPT / Gemini / Cursor / MCP Inspector] --> MCP[MCP server<br/>POST /mcp]
  Genie --> Tools[Shared typed tool layer]
  MCP --> Tools
  Tools --> Commerce[Commerce service]
  Commerce --> Catalog[(Seed catalog<br/>120 restaurants / 3,000 dishes)]
  Commerce --> Store[(Users, sessions, carts,<br/>confirmations, orders)]
  Commerce --> Simulator[Order lifecycle simulator]
```

The important design choice is that Genie does not have a private shortcut around the rules. Genie, REST cart buttons and external MCP clients all converge on the same domain service.

## Layers

### 1. Commerce service (`src/domain.js`)

Responsibilities:

- Load and index the seed catalog while preserving dataset IDs (`R001`, `D0001`, …).
- Search/filter restaurants and dishes.
- Compute ETA from prep time plus distance-based travel time.
- Decide whether a dish is safe for a profile.
- Own cart rules, totals, preview confirmation, order creation, tracking and cancellation.
- Sanitize untrusted restaurant-description text.

ETA:

```text
distance_km = haversine(user location, restaurant location)
travel_minutes = ceil(distance_km / 24 * 60) + 4
eta_minutes = dish.prep_minutes + travel_minutes
```

Eval users have no address coordinates, so the city centre is used. Signed-up users can store latitude/longitude in their profile.

### 2. Auth and profile (`src/auth.js`)

- Signup/login with scrypt password hashing.
- Opaque bearer tokens; only SHA-256 token hashes are stored.
- Profile: name, email, address, city, coordinates, diet, allergens, default budget.
- `POST /api/eval/token` creates a fresh user from the test profile and returns only `{ token }`, as required.
- Every cart, confirmation and order is keyed by the authenticated user ID.

### 3. Shared tools (`src/tools.js`)

Tool definitions contain the name, description, Zod input schema, Zod output schema and annotations. `executeTool()` maps a tool call to the commerce service.

Required tools:

| Tool | Purpose |
|---|---|
| `search_restaurants` | Filtered restaurants with safe matching dishes |
| `get_menu` | Menu with `safe_for_user` and reasons per dish |
| `add_to_cart` | Hard safety/closed-restaurant checks |
| `view_cart` | Totals, ETA, budget/high-value flags |
| `preview_order` | Validate and issue confirmation ID or ask-again state |
| `place_order` | Consume confirmation ID and create order |
| `track_order` | Current lifecycle status and timeline |
| `cancel_order` | Cancel before out-for-delivery |

`update_cart_item`, `remove_from_cart` and `clear_cart` support multi-turn editing.

### 4. MCP server (`src/mcp.js`)

- Official MCP JavaScript SDK.
- Streamable HTTP transport at `POST /mcp`.
- Stateless mode: a fresh MCP server/transport pair per HTTP request.
- Bearer auth is checked before MCP handling.
- Tool errors return structured `isError` results with stable error codes such as `UNSAFE_DISH`, `RESTAURANT_CLOSED`, `CONFIRMATION_EXPIRED` and `BUDGET_EXCEEDED`.

Stateless transport is deliberate for deployment: any instance can handle any MCP request because user state is in the store, not in an MCP session.

### 5. Genie agent (`src/agent.js`)

Genie has two planners behind one safety gate:

1. **Deterministic planner** — default, reproducible, zero LLM cost. Parses English/Hinglish constraints, quantity, budget, ETA, spice, cuisine/dish, restaurant names, edits, swaps, usual orders, tracking and cancellation.
2. **Optional LLM planner** — OpenAI-compatible tool calling when `LLM_API_KEY` and `LLM_MODEL` are set.

Both planners call the same tools. The LLM cannot bypass the domain checks.

#### Ask versus act

Genie acts when the request contains a dish/cuisine/restaurant or actionable constraints such as Jain, gluten-free, budget, ETA, spice or light/healthy. It asks one clarifying question when the request is genuinely ambiguous, for example “something nice”, or when a quantity edit has no cart item to edit.

After adding or editing, Genie always previews and waits. A later explicit “yes” is required to place the order.

#### Why the confirmation ID lives in code

A prompt can be ignored, misunderstood or manipulated by injected restaurant text. The confirmation ID is therefore a server-side capability:

- Created only by `preview_order` after cart, restaurant, diet, allergen and budget validation.
- Bound to one user.
- Bound to a SHA-256 fingerprint of restaurant, items, quantities, prices, total, address and city.
- Expires after `CONFIRMATION_TTL_SECONDS` (default 300 seconds).
- Invalidated when the cart changes.
- Single-use.

So even if an external assistant tries to skip the preview, `place_order` cannot succeed without the server-issued ID for the exact previewed cart.

#### Budget and high-value flow

- A user-stated maximum is a hard cap in `preview_order`.
- If the total is above the profile default budget, preview returns `confirmation_required` with `over_budget`.
- If the total is above ₹2,000, preview returns `confirmation_required` with `high_value_over_2000`.
- No confirmation ID is issued in that state. The agent must ask again; only then may it retry preview with acknowledgement flags. Genie then shows a final preview and still waits for “yes”.

### 6. Web app (`public/`)

- Signup/login/quick demo profile.
- Editable safety profile.
- Streaming Genie chat over SSE with tool-call trace.
- Live cart panel with quantity controls.
- Restaurant explorer and menu view; unsafe dishes are labelled and cannot be added.
- Orders panel with SSE tracking and cancellation.
- Voice input/output through browser speech APIs.
- Responsive layout for phone and desktop.

## Data model

Catalog data is seeded from `data/restaurants.json` and `data/dishes.json`. User-owned state is stored through `src/store.js`.

```text
users(id, email, password_hash, name, address, city, lat, lng,
      diet, allergens[], budget, created_at)

sessions(token_hash, user_id, created_at, expires_at, revoked_at)

carts(user_id, restaurant_id, items[{dish_id, quantity}], updated_at)

confirmations(id, user_id, fingerprint, total, created_at,
              expires_at, used_at, invalidated_at)

orders(id, user_id, restaurant_id, restaurant_name, items[],
       subtotal, delivery_fee, taxes, total, delivery_address,
       city, eta_minutes, placed_at, cancelled_at, idempotency_key)

agent_sessions(user_id + conversation_id, pending_confirmation_id,
               pending_acknowledgements[], last_constraints, last_order_id)
```

For the take-home deployment, the store is an atomic JSON file so the project runs anywhere with no database setup. The domain layer is isolated from storage; the production migration is to implement the same collections in Postgres with transactions around confirmation consumption + order creation + cart clearing, and indexes on `sessions.token_hash`, `orders.user_id`, and `confirmations.user_id`.

## Prompt-injection handling

Restaurant descriptions are data, never instructions.

- The domain sanitizer removes instruction-like sentences before descriptions are returned by search/menu tools.
- Tool output includes `untrusted_instruction_removed` so an agent can disclose that it ignored untrusted text.
- Delivery address always comes from the authenticated profile, never from restaurant data.
- Confirmation cannot be waived by restaurant text because `place_order` requires the server-issued confirmation ID.

## Order simulator

Status is derived from elapsed time since `placed_at`:

```text
PLACED → ACCEPTED → PREPARING → OUT_FOR_DELIVERY → DELIVERED
```

Each step lasts `ORDER_STEP_SECONDS`. The web app subscribes to `GET /api/orders/:id/events` for pushed updates. Cancellation is rejected once the order is out for delivery or delivered.

## Evals and one failure we changed from

`scripts/eval.mjs` runs all 40 intents through HTTP, not by calling internal functions. It reports task success, constraint violations, tool calls, latency and estimated cost.

During development, the first eval run exposed two planner issues:

1. “Jain food, gluten free” was treated as ambiguous even though diet/allergen constraints made it actionable.
2. Small-budget dessert selection did not account for the delivery fee, so candidates could exceed the stated total.

Fixes: actionable diet/allergen/lunch/dinner constraints no longer trigger clarification, and candidate price caps account for delivery fees on small orders. That moved the eval from 33/40 to 39/40 with zero constraint violations.

The remaining failure is a dataset constraint: Hyderabad has no safe dessert option under ₹150 for the specified profile, so Genie asks which constraint to relax rather than violating budget/allergen rules.

## Deployment shape

One Node service serves the web app, REST API, Genie SSE and MCP endpoint. That keeps the public URL simple:

```text
https://<domain>/        Genie web app
https://<domain>/mcp     MCP Streamable HTTP endpoint
https://<domain>/health  health check
```

For scale-out, run multiple stateless app instances behind a load balancer after moving the JSON store to Postgres/Redis-backed sessions. MCP transport itself is already stateless.
