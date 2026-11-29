# Agentic AI backend integration

## What is integrated

The runtime package is a selective copy of the production Python modules from
`origin/agentic-ai`. It includes food extraction, image recognition contracts
and preprocessing, the local Ollama clients, USDA normalization, portion math,
clarification/retry orchestration, deterministic recommendations, and the
vision confirmation handoff. The standalone demos, generated validation
reports, snapshots, and offline sample data were not copied into the runtime
package. The small recommendation rule catalog is runtime logic and is kept at
`agentic_ai/data/recommendation_rules.json`.

The standalone source branch did not contain app endpoints or durable session
storage. Its orchestration and image-workflow stores were process-local, and its
validation ledger says restart recovery and shared multi-worker state were not
implemented. The FastAPI adapter in `backend/app/services/agentic.py` therefore
uses MongoDB-backed owner-scoped workflow records and revision-checked session
records. MongoDB TTL indexes expire both. A short distributed lease prevents
two workers from running the same session revision at once.

## Request flow

1. The browser uploads the image once using the existing `POST /api/photos`
   flow. FastAPI verifies the Supabase user, validates and re-encodes the image,
   strips metadata, and stores it in the existing private GridFS bucket.
2. `POST /api/agentic/recognitions` accepts that existing `photo_id`. The
   backend checks ownership, reads the GridFS object, applies bounded JPEG/PNG
   preprocessing, and sends only processed pixels to the configured numeric
   loopback Ollama service. Existing stored WEBP files are converted to PNG
   after the existing upload validation. Temporary files are deleted after
   recognition; image bytes and local paths are not saved in Agentic state.
3. The response contains unverified food hypotheses. The user must confirm or
   correct each group and provide a meal description with quantities before
   `POST /api/agentic/workflows/{workflow_id}/confirm` can start nutrition work.
   The API builds and validates the full image confirmation contract from the
   server-owned recognition result; client-submitted nutrition or provenance is
   never accepted.
4. The food agent extracts text evidence. The nutrition agent searches and
   loads records through the existing `backend.app.services.usda` service and
   normalizes its validated `FoodAnalysisResponse` with
   `agentic_ai.adapters.backend_nutrition`. The API always selects the live
   backend USDA source. It does not fall back to sample presets or the branch's
   offline catalog. Portion calculations use stated quantities or explicit
   user clarifications; missing values remain unknown.
5. The caller can retrieve the latest state, answer a clarification, request a
   bounded retry, or ask for deterministic evidence-linked recommendations.
   The recommendation endpoint reads the current owner-scoped session and the
   caller's stored profile. Profile goals and dietary preferences are passed as
   context. Daily profile targets are not treated as meal targets. The current
   recommendation rules acknowledge context but do not produce personalized
   diet plans or medical advice.

## Endpoints

Every endpoint below requires the existing verified Supabase bearer token and
uses its verified `sub` as the owner. An unowned or foreign image/workflow is
returned as not found.

| Method and path | Purpose |
| --- | --- |
| `POST /api/agentic/recognitions` | Start recognition from `{ "photo_id": "..." }` for an existing owned GridFS image. |
| `GET /api/agentic/workflows/{workflow_id}` | Retrieve the owner's current recognition, session, and optional recommendation. |
| `POST /api/agentic/workflows/{workflow_id}/confirm` | Submit explicit identity decisions, acknowledgements, and a user-written meal description. |
| `POST /api/agentic/workflows/{workflow_id}/clarifications` | Answer one revisioned M3 nutrition clarification. |
| `POST /api/agentic/workflows/{workflow_id}/retry` | Retry unresolved analysis within the session budget. |
| `POST /api/agentic/workflows/{workflow_id}/recommendations` | Request recommendations for an expected session revision. |

All requests and responses use Pydantic contracts. Requests are bounded, stale
revision and replay attempts are rejected, provider timeouts return `504`,
missing configuration returns a sanitized `503`, and configured rate limits
return `429` with `Retry-After`. Error responses do not include model output,
credentials, exception text, or database details.

## Data source labels

- **AI recognition** is an unverified identity hypothesis until the user
  confirms it. Vision output cannot include a quantity, USDA ID, or nutrient.
- **USDA FoodData Central** records come through the existing backend service.
  The M2 adapter preserves backend attribution and FDC IDs. A USDA reference
  record does not verify a homemade recipe or the pictured portion.
- **Estimated nutrition** is not generated by the AI. Unsupported portions,
  recipes, and missing nutrients remain unknown; known subtotals are separate
  from complete totals.
- **User-entered information** includes the confirmed meal description and any
  amount or preparation supplied during clarification.
- Existing manually entered foods, sample presets, meal logging, custom foods,
  and favorites keep their current endpoints and contracts. Agentic multi-item
  results are not silently converted into the legacy single-food meal schema.

## Configuration and local setup

Copy only placeholder values from the repository `.env.example` into the
backend's local environment (normally `backend/.env`). Do not put these
server-only values in a `VITE_` variable. The service still starts when the
feature is disabled or no model is installed.

```env
NUTRIAI_AGENTIC_ENABLED=true
OLLAMA_BASE_URL=http://127.0.0.1:11434
OLLAMA_MODEL=qwen3:4b-instruct
OLLAMA_TIMEOUT_SECONDS=120
USDA_API_KEY=YOUR_USDA_API_KEY
```

Install the backend requirements from `backend/`. They include an editable
install of the repository-root `agentic_ai` package (`-e ..`), so the package is
importable when FastAPI runs with `backend/` as its working directory. This
package import does not start Ollama or require an API key; the existing
`NUTRIAI_AGENTIC_ENABLED=false` default keeps AI requests disabled until enabled.

```sh
python -m pip install -r requirements.txt
uvicorn app.main:app --reload
```

Install Ollama separately and make these local model tags available before
requesting recognition or text extraction:

- `qwen3-vl:2b` for image recognition
- `qwen3:4b-instruct` (or the configured `OLLAMA_MODEL`) for text extraction

The server checks the local vision runtime and does not download models. The
vision client allows numeric loopback HTTP only. `NUTRIAI_AGENTIC_ENABLED`
defaults to `false`; when disabled the AI endpoints return a clear `503` while
the rest of the backend remains available. If the local Ollama service/model or
the existing `USDA_API_KEY` is missing, only the requested AI feature fails.

The backend already depends on Pillow for the existing upload pipeline; no
additional cloud SDK or Ollama SDK is introduced. `pydantic>=2.10,<3` is added
explicitly because the integrated contracts use Pydantic 2. The source branch's
optional vision requirements pin Pillow 13, while this backend currently caps
Pillow below 13; the integrated image path uses the backend's existing Pillow
installation and its compatible decode/orientation/resize APIs, without
changing that existing dependency range.

The orchestration bounds can be tuned with the `NUTRIAI_ORCH_*` variables
listed in `.env.example`. Image input remains limited to 10 MiB, 20 megapixels,
and a 1024-pixel maximum edge by the Agentic preprocessor, even if the existing
upload service is configured with a higher cap.

## Testing

Backend tests use mocks for Ollama and USDA, so they make no paid or live model
calls. Run from the repository root:

```sh
PYTHONPATH=. python -m pytest backend/tests -q
```

The frontend suite, lint, and production build run from the repository root:

```sh
npm test
npm run lint
npm run build
```

Live vision recognition has not been validated on this machine. The source
branch's own final validation ledger records the model and memory checks as
postponed; mocked integration tests validate contracts, ownership, recovery,
source attribution, and failure handling without presenting those as live model
accuracy results.
