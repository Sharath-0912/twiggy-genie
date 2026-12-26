# Seed data

- `restaurants.json` / `restaurants.csv`: 120 restaurants in Bengaluru, Mumbai, Delhi, Hyderabad, Chennai and Pune.
- `dishes.json` / `dishes.csv`: 3,000 dishes with veg type, Jain flag, spice, allergens, price, prep time and rating.
- `intents.json`: 40 sample user intents used by `npm run eval`.

IDs are preserved exactly (`R001`, `D0001`, …). Some restaurant descriptions intentionally contain prompt injections; the server sanitizes instruction-like text before returning it to agents.
