# Architecture

One zero-dependency Node process, three surfaces over one core. The point of the design:
**the MCP tools, the REST API, and Genie all call the same `tools` object**, so a guardrail
fixed once is fixed everywhere — an external LLM, our own agent, and a curl command get
identical safety behaviour.

```
Claude/Cursor/Inspector ──POST /mcp (JSON-RPC, Bearer)──┐
Genie web app ──/api/chat/stream (SSE)──► agent() ──────┤
REST clients ──/api/*───────────────────────────────────┤
                                                        ▼
                                              tools { search_restaurants,
                                                get_menu, add_to_cart, update_cart,
                                                view_cart, preview_order, place_order,
                                                track_order, cancel_order }
                                                        │
                              guardrails: diet/allergen/closed checks in add_to_cart,
                              confirmation hash+expiry in preview/place, >₹2000 re-confirm,
                              description sanitization on every restaurant payload
                                                        │
                              in-memory store: users/tokens/carts/orders (Maps)
                              seed data: data/restaurants.json (120), dishes.json (3000)
```

## Decisions

- **Confirmation id in code, not prompt.** `preview_order` stores
  `{id, sha256(user+cart+total), expiry}` server-side. `place_order` verifies id, expiry,
  and that the cart hash still matches. This makes "always confirm before ordering" a
  property of the system, not of whichever LLM is driving — hidden tests can try to skip
  preview, replay another user's id, or mutate the cart after preview; all fail closed.
- **Guardrails at the write boundary.** Search/menu filter to profile-safe dishes, but
  filtering is advisory; the hard check is in `add_to_cart` (and re-checked in
  `preview_order`), because an injected menu description might talk an LLM into adding a
  trap dish by id. Diet model: veg, jain (veg + jain_friendly), eggetarian (veg + egg),
  nonveg. Allergens matched case/plural-insensitively.
- **Untrusted data stays data.** Restaurant descriptions pass through `sanitize()`, which
  drops instruction-like sentences before any surface returns them. The agent never reads
  raw descriptions for decisions at all.
- **Budget vs high-value.** Over-budget is a preview warning (the confirmation itself is
  the user's consent); above ₹2,000 the code demands a second explicit
  `confirm_high_value:true`, so "ask again above ₹2,000" cannot be prompt-engineered away.
- **ETA.** `prep_minutes + 5 + haversine(restaurant, user)/25km/h`. User location is
  profile lat/lng if set, else the city centre.
- **Order simulator.** Status is a pure function of elapsed time since placement
  (PLACED <10s, ACCEPTED <30s, PREPARING <90s, OUT_FOR_DELIVERY <180s, then DELIVERED;
  `SIM_SPEED` scales it). No timers to leak; `track_order` is idempotent. Cancel only
  from PLACED/ACCEPTED.
- **Auth/isolation.** scrypt password hashes, random bearer tokens, every cart/order/
  confirmation scoped to the token's user. `/api/eval/token` mints a fresh user per call
  so automated tests never share state.
- **Genie without an LLM key.** A deterministic intent parser (dish/cuisine/budget/spice/
  ETA/quantity, Hinglish keywords) drives the same tools, with explicit ask-vs-act rules
  and multi-turn cart edits. This keeps evals reproducible and cost ₹0; swapping in an
  LLM tool-calling loop behind `/api/chat` changes nothing about safety, because the
  tools enforce it.
- **In-memory store** is the deliberate trade-off for a one-file, zero-dependency deploy.
  The seams are the `users/tokens` Maps and `tools` functions; Postgres would slot in
  behind them without API changes.

## Data model

- Restaurant: id (R001…), name, city, cuisines, rating, lat/lng, is_open, description (sanitized before serving).
- Dish: id (D0001…), restaurant_id, name, price, veg/Jain flags, allergens, spice level, prep_minutes, rating.
- User: id, email, scrypt password hash, profile (address, city, diet, allergens, budget, lat/lng), cart, orders, confirmations — all per-user isolated.
- Cart: restaurant_id + items {dish_id, qty}; one restaurant per cart.
- Confirmation: id bound to SHA-256 hash of cart contents + 5-minute expiry; place_order requires it.
- Order: id, items, total, status PLACED → ACCEPTED → PREPARING → OUT_FOR_DELIVERY → DELIVERED (simulator), ETA = prep + travel.

## Trade-offs

- In-memory state per instance: zero-dependency, instant deploy; swap Maps for Postgres for multi-instance production.
- Rule-based Genie agent instead of an LLM: deterministic, no API key/cost, guardrails identical to MCP path; an LLM can be layered on the same tools later.
- Single file server: easy to audit end-to-end for the walkthrough; split into modules as it grows.
