# Twiggy Genie sample run

This sample was captured from a real local run of the project, not typed as mock data.

![Twiggy Genie sample run](demo-sample.png)

## Profile used

```json
{
  "diet": "veg",
  "allergens": ["peanut"],
  "city": "Bengaluru",
  "budget": 500
}
```

The token was created with:

```bash
curl -X POST http://localhost:3000/api/eval/token \
  -H 'content-type: application/json' \
  -d '{"diet":"veg","allergens":["peanut"],"city":"Bengaluru","budget":500}'
```

## Conversation

**User**

> Order something spicy under ₹300 that arrives in 30 minutes, no peanuts, I’m vegetarian.

**Tool calls Genie made**

```text
search_restaurants → get_menu → add_to_cart → preview_order
```

**Genie**

> I found Mysore Masala Dosa (Regular) at Sweet Corner 85. 1 × Mysore Masala Dosa (Regular) — ₹272 from Sweet Corner 85. Subtotal ₹272, delivery ₹0, taxes ₹0, total ₹272. ETA about 22 minutes. Shall I place this order?

Why this dish is correct:

- Vegetarian: yes
- Peanut allergen: not present
- Spice level: 4/5
- Total: ₹272, under ₹300
- ETA: 22 minutes, under 30 minutes
- Restaurant: open
- Order placed before confirmation: no

**User**

> yes

**Genie**

> Order placed successfully. Order ID ORD-2D456AFA, total ₹272, status PLACED. I’ll keep tracking it here.

The order then moves through:

```text
PLACED → ACCEPTED → PREPARING → OUT_FOR_DELIVERY → DELIVERED
```

## Try the same flow

```bash
npm install
npm start
```

Open <http://localhost:3000>, choose **Quick demo**, keep Bengaluru / Vegetarian / peanut / ₹500, and send the same message. You will see the streaming reply, tool trace, live cart and order tracking.

Or run the terminal smoke demo:

```bash
npm run smoke
```

## External MCP client sample

After getting a token, connect an MCP client to:

```text
http://localhost:3000/mcp
```

with:

```text
Authorization: Bearer <token>
```

Then call:

```json
{
  "jsonrpc": "2.0",
  "id": 1,
  "method": "tools/call",
  "params": {
    "name": "search_restaurants",
    "arguments": {
      "query": "dosa",
      "open_only": true,
      "max_price": 300,
      "max_eta_minutes": 30,
      "spice_min": 4
    }
  }
}
```

The matching dishes returned are already filtered for the token user’s diet and allergens.
