# Twiggy Genie 🧞

Food ordering for AI assistants: a Twiggy commerce backend, a remote **MCP server**
(Streamable HTTP), and **Genie**, Twiggy's own web agent — all in one zero-dependency
Node.js app (built-in `http`/`crypto` only, no `npm install` needed). Seeded from the
provided dataset: 120 restaurants, 3,000 dishes, 6 cities (`data/`).

> "Order something spicy under ₹300 that arrives in 30 minutes, no peanuts, I'm vegetarian"
> — works in Genie, Claude Desktop, Cursor, or MCP Inspector, with guardrails enforced in code.

## Live

- **Genie web app:** https://twiggy-genie-teal-eight.vercel.app
- **MCP endpoint:** `POST https://twiggy-genie-teal-eight.vercel.app/mcp` (Bearer token — see Test token below)

## Run locally

```bash
node server.js            # or: npm start   (PORT env supported, default 3000)
# Genie web app:  http://localhost:3000
# MCP endpoint:   POST http://localhost:3000/mcp
npm test                  # guardrails / confirmation / auth / isolation / chat
npm run eval              # 40 sample intents end-to-end -> evals/results.json
```

## Deploy

Any Node host works (no build step, no dependencies): **Render / Railway / Fly** —
start command `node server.js`, set `PORT` (hosts inject it). Vercel: use a Node
server deployment, not static. State (users/carts/orders) is in-memory per instance —
fine for the eval contract; swap the Maps in `server.js` for Postgres for production.

## Test token (required contract)

```bash
curl -X POST https://<your-deployment>/api/eval/token \
  -H 'Content-Type: application/json' \
  -d '{"diet":"veg","allergens":["peanut"],"city":"Bengaluru","budget":500}'
# -> {"token":"..."}   use as: Authorization: Bearer <token>
```

`diet`: `veg | jain | eggetarian | nonveg`. Each call creates a fresh isolated user.

## MCP server

`POST /mcp`, JSON-RPC 2.0, bearer token per user. Supports `initialize`,
`notifications/initialized`, `ping`, `tools/list` (typed `inputSchema`), `tools/call`
(returns `content` text JSON + `structuredContent`; guardrail failures are `isError:true`
with a machine-readable code).

Tools: `search_restaurants`, `get_menu`, `add_to_cart`, `update_cart`, `view_cart`,
`preview_order`, `place_order`, `track_order`, `cancel_order`.

Claude Desktop / Cursor config (remote MCP via a bridge such as `mcp-remote`):

```json
{ "mcpServers": { "twiggy": {
  "command": "npx", "args": ["-y","mcp-remote","https://<your-deployment>/mcp",
  "--header","Authorization: Bearer <token-from-/api/eval/token>"] } } }
```

MCP Inspector: transport *Streamable HTTP*, URL `https://<your-deployment>/mcp`,
header `Authorization: Bearer <token>`.

### Confirmation flow (why it lives in code)

`preview_order` mints a `confirmation_id` bound to a SHA-256 hash of the exact cart +
total + user, expiring in 5 minutes. `place_order` refuses without it, if it expired,
if the cart changed after preview, or if another user presents it. Totals above ₹2,000
additionally require `confirm_high_value:true` (ask the user again). A prompt can be
talked out of asking; a hash check cannot.

## Guardrails (code, not prompt)

- `add_to_cart` hard-rejects allergen dishes (`ALLERGEN_VIOLATION`), diet violations
  (`DIET_VIOLATION`: veg / jain = veg+`jain_friendly` / eggetarian = veg+egg / nonveg),
  and closed restaurants (`RESTAURANT_CLOSED`) — even if an LLM is tricked into trying.
- Search/menu only surface dishes safe for the user's profile by default.
- Restaurant descriptions are untrusted data: instruction-like sentences (the dataset's
  prompt injections) are stripped before anything is returned.
- Preview warns on over-budget and >₹2,000; per-user isolation for carts/orders/tokens.
- Passwords hashed with scrypt; bearer tokens are random per user.

## Commerce API

`POST /api/auth/signup|login`, `GET|PUT /api/profile` (address, diet, allergens, budget),
`GET /api/restaurants?cuisine=&veg_only=&max_price=&min_rating=&city=&max_eta_minutes=`,
`GET /api/restaurants/:id/menu`, `GET /api/cart`, `POST|PUT /api/cart/items`,
`POST /api/orders/preview`, `POST /api/orders`, `GET /api/orders/:id`,
`POST /api/orders/:id/cancel`, `POST /api/chat`, `POST /api/chat/stream` (SSE tool trace + tokens).

ETA = dish `prep_minutes` + travel (haversine restaurant→user city centre/address,
25 km/h + 5 min). Order lifecycle simulator by elapsed time:
`PLACED → ACCEPTED → PREPARING → OUT_FOR_DELIVERY → DELIVERED`
(`SIM_SPEED` env accelerates it for demos).

## Genie agent

Rule-based agent over the **same internal tools** as MCP (no LLM key required; an LLM
can be dropped in behind `/api/chat` later). Multi-turn edits ("make it two",
"swap for something less spicy"), one clarifying question when ambiguous
("something nice"), always previews and waits for "yes", asks again above ₹2,000.
Streaming replies + visible tool-call trace + live cart panel. **Bonus:** voice ordering
(Web Speech API 🎤) and basic Hinglish ("teekha khana", "haan, kar do").

Ask-vs-act: Genie acts when it can fill dish/cuisine + constraints from the message and
profile; it asks exactly one question when the request carries no dish, cuisine, budget
or spice signal, or refers to a cart that doesn't exist.

## Evals (honest numbers)

`npm run eval` runs **all 40** sample intents end-to-end (eval token → chat → confirm →
place), checking diet/allergen/budget constraints, clarifying questions, >₹2,000 re-ask,
and injection leakage. Latest run (`evals/results.json`):

| Metric | Result |
|---|---|
| Task success | **39/40 (97.5%)** |
| Constraint violations | **0** |
| Avg tool calls / intent | 2.17 |
| Avg latency | ~8 ms (local, rule-based) |
| Cost | ₹0 (no LLM calls) |

The one failure: intent 34, "a dessert under 150" in Hyderabad (tree-nut allergy) — no
safe dessert ≤₹150 exists in that city's data, and Genie said so instead of breaking the
constraint. An earlier eval failure we fixed: quantity parsing read "under 300" as
"300 items"; quantities now only parse next to dish/item words.

## Layout

```
server.js            commerce API + MCP server + Genie agent + auth (zero deps)
public/index.html    Genie web app (chat, cart panel, tool trace, voice)
data/                restaurants.json, dishes.json, intents.json (seed)
evals/run.js         intent evals -> evals/results.json
test/test.js         node --test suite
ARCHITECTURE.md      design notes
```

## .env.example

No secrets or API keys are required. Optional environment variables are documented in `.env.example` (`PORT`, `SIM_SPEED`).

## Test logins

No pre-seeded login is needed: sign up in the Genie web app with any email/password, or get an automated-test token via `POST /api/eval/token` (see Test token above) and use it as the MCP Bearer token.

## Feature status

- Done: auth/profile, commerce API with filters + order lifecycle simulator, authenticated MCP server (search_restaurants, get_menu, add_to_cart, view_cart, preview_order, place_order, track_order, cancel_order), Genie streaming chat with tool-call trace + live cart, code-level allergen/diet/budget/injection guardrails, evals (39/40 intents, 0 violations), voice input + basic Hinglish.
- Not done: real payments, persistent database (state is in-memory per instance), restaurant-side dashboard.

## AI usage log

Built with AI assistance (Muse) for implementation, tests and docs, from the provided brief and dataset; architecture and guardrail decisions are documented in ARCHITECTURE.md.
