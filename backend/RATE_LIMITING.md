# Food API rate limits

Provider-backed food endpoints and Agentic AI workflow requests are limited
independently by client address using a thread-safe, in-memory fixed window:

| Endpoint | Default requests | Default window |
| --- | ---: | ---: |
| `POST /api/food/analyze` | 30 | 60 seconds |
| `GET /api/food/search` | 60 | 60 seconds |
| `GET /api/food/photo` | 60 | 60 seconds |
| `GET/POST /api/agentic/*` | 10 | 60 seconds |

The limits include malformed requests and provider errors because each request
can consume application or provider resources. When a client exceeds its
endpoint limit, the API returns HTTP `429` with a sanitized error and a
`Retry-After` header containing the seconds until that client window resets.
Fixed windows are intentionally simple; a client can make requests on both
sides of a window boundary, so short bursts can approach twice the configured
limit.

Set these optional variables in `backend/.env` to tune the defaults:

```env
FOOD_ANALYZE_RATE_LIMIT=30
FOOD_SEARCH_RATE_LIMIT=60
FOOD_PHOTO_RATE_LIMIT=60
NUTRIAI_AGENTIC_RATE_LIMIT=10
FOOD_RATE_LIMIT_WINDOW_SECONDS=60
```

Each value must be a positive integer. The Agentic limit applies to authenticated
recognition, workflow retrieval, confirmation, clarification, retry, and
recommendation requests. The limiter runs before authentication and counts
malformed requests and authorization failures as well. Profile, meal, and
daily-nutrition endpoints are not rate-limited by this middleware.

## Client address and proxy headers

The limiter uses FastAPI's `request.client.host` and does not read
`X-Forwarded-For` itself. When Uvicorn proxy-header support is enabled, Uvicorn
uses forwarded addresses only from peers in its trusted proxy allowlist. Set
`--forwarded-allow-ips` (or `FORWARDED_ALLOW_IPS`) to the exact reverse-proxy
addresses for the deployment. Do not use `*` on an internet-facing service.
Configure the proxy to replace or sanitize incoming forwarding headers and
prevent clients from reaching the application around that proxy. If proxy
trust is not configured, requests are grouped by the immediate peer address.

## Deployment scope

The in-memory limiter is appropriate for local development and a single backend
process. Each worker or replica has its own counters, so limits multiply across
multiple workers/instances and reset on process restart. This project does not
currently configure a shared rate-limit store; Redis would add an operational
dependency without improving the current single-process setup. For a
multi-instance production deployment, enforce limits at a shared API gateway
or add a shared store such as Redis before relying on these per-process values
as a global quota.
