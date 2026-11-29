# NutriAI — Intelligent Nutrition

NutriAI helps users explore meal nutrition, track daily intake, and build healthier routines.

## Run locally

```sh
npm install
npm run dev
```

Use `npm run build` to create a production build and `npm run lint` to run the project linter.

The backend's public food-provider API limits and trusted-proxy guidance are documented in [backend/RATE_LIMITING.md](./backend/RATE_LIMITING.md).

The authenticated Agentic AI image-to-nutrition flow reuses private GridFS
uploads and the existing USDA service. It is disabled by default and requires a
local Ollama vision/text model plus the backend's USDA key when enabled. See
[Agentic AI backend setup and API flow](./backend/AGENTIC_AI.md).

## Authentication setup

NutriAI uses Supabase Auth for email/password signup, login, session persistence, password reset requests, and logout. The browser uses `VITE_SUPABASE_URL` and `VITE_SUPABASE_PUBLISHABLE_KEY`. Use the Supabase publishable key (or legacy anon public key) only; never put a database password, `service_role`, or secret key in a `VITE_` variable. Remote Supabase project URLs must use HTTPS. HTTP is allowed only for Supabase running on `localhost`, `127.0.0.1`, or `::1` during local development.

1. Create a Supabase project.
2. In **Project Settings → API**, copy the Project URL and the publishable key (or legacy anon public key).
3. Copy `.env.example` to `.env.local` and fill in:

   ```env
   VITE_SUPABASE_URL=https://YOUR_PROJECT_REF.supabase.co
   VITE_SUPABASE_PUBLISHABLE_KEY=YOUR_SUPABASE_PUBLISHABLE_KEY
   ```

4. Configure the API separately in `backend/.env` with `SUPABASE_URL` and `SUPABASE_PUBLISHABLE_KEY`. The backend also accepts the two `VITE_` names as compatibility aliases, but the backend-specific names are preferred. See [backend authentication setup](./backend/AUTHENTICATION.md). Keep backend configuration out of the frontend bundle.

5. In the Supabase SQL Editor, run [`supabase/migrations/20261029000000_create_profiles.sql`](./supabase/migrations/20261029000000_create_profiles.sql). It creates `public.profiles`, enables RLS, restricts profile reads/updates to the signed-in owner, and adds a database trigger that copies `full_name` from signup metadata. The browser client cannot insert profiles directly.
6. In **Authentication → Providers**, enable Email and keep email confirmation enabled. The backend requires a confirmed email before granting access to personal-data endpoints.
7. In **Authentication → URL Configuration**, set the Site URL to your app origin and add local/deployed origins to the allowed redirect URLs (for example `http://localhost:5173/**` and `http://127.0.0.1:5173/**` for local development).
8. Restart the Vite server after setting environment variables: `npm run dev`.

The Supabase client persists and refreshes its auth session; passwords are sent to Supabase Auth and are never saved by this app. Signup stores the full name in Supabase Auth user metadata and the database trigger creates the corresponding profile row. Demo mode is development-only; production routes require a real Supabase session. Keep `.env.local` private; it is ignored by git.
