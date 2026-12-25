# PaperScout Authentication Guide (P0-3 — Supabase Auth)

PaperScout uses **Supabase Auth** with **`@supabase/ssr`** cookie-based sessions and **Next.js 16 `proxy.ts`** for server-verified authentication.

---

## 1. Environment Variables

Configure these public variables in `.env.local` (local dev) or your hosting provider's environment settings (never commit real values):

```env
# Public app URL used for auth callback fallbacks
NEXT_PUBLIC_APP_URL=http://localhost:3000

# Supabase Auth project URL
NEXT_PUBLIC_SUPABASE_URL=https://<your-project-ref>.supabase.co

# Configure ONE of the following public client keys (publishable key recommended):
NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY=
NEXT_PUBLIC_SUPABASE_ANON_KEY=
```

Rules:
- Never expose `SUPABASE_SERVICE_ROLE_KEY` in any `NEXT_PUBLIC_*` variable or client bundle.
- `NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY` takes precedence if both public key variables are set.
- `DATABASE_URL` validation remains completely separate and unchanged.
- If Supabase Auth env vars are missing, public pages (e.g. `/`) continue to render, while `/dashboard` and `/profile` **fail closed** (redirecting to `/login?error=auth_unconfigured`) and auth forms show a clear configuration notice.

---

## 2. Supabase Project Configuration

In your Supabase Dashboard (**Authentication**):

1. **Providers → Email**
   - Enable **Email** provider.
   - Enable **Confirm email** (required so unverified users cannot access protected routes).
2. **URL Configuration**
   - **Site URL:** Your production app URL (or `http://localhost:3000` for local development).
   - **Redirect URLs** (add all environments you use):
     - `http://localhost:3000/auth/callback`
     - `http://localhost:3000/auth/callback?next=/profile`
     - `http://localhost:3000/auth/callback?next=/dashboard`
     - `http://localhost:3000/auth/callback?next=/reset-password`
     - `<your-production-url>/auth/callback`
     - `<your-production-url>/auth/callback?next=/profile`
     - `<your-production-url>/auth/callback?next=/dashboard`
     - `<your-production-url>/auth/callback?next=/reset-password`
3. **Email Templates**
   - Ensure the **Confirm signup** and **Reset password** templates redirect through `/auth/callback` (default PKCE `?code=...` or `?token_hash=...&type=...` are both supported by `app/auth/callback/route.ts`).
4. **Google OAuth (Deferred)**
   - The previous non-functional placeholder Google button was removed from `/login` and `/signup`. Re-introduce OAuth only after configuring Google credentials inside Supabase Auth.

---

## 3. Architecture & Authentication Flow

- **Browser client:** `lib/supabase/browser.ts` (`createBrowserClient` from `@supabase/ssr`, PKCE flow, cookie storage — no manual `localStorage` tokens).
- **Server client:** `lib/supabase/server.ts` (`createServerClient` using `next/headers` `cookies()`).
- **Session refresh & optimistic route guard:** `proxy.ts` + `lib/supabase/proxy.ts` (Next.js 16 `proxy` convention replacing `middleware.ts`). Always calls `supabase.auth.getUser()` for server verification and copies refreshed cookies onto redirects.
- **Defense-in-depth Server Component guards:**
  - `app/dashboard/page.tsx` and `app/profile/page.tsx` are dynamic Server Components calling `requireAuthenticatedUser(...)` from `lib/auth/server.ts`.
  - Unverified users (`email_confirmed_at` absent) are redirected to `/verify-email`.
  - Unauthenticated users are redirected to `/login?next=<validated-relative-path>`.
- **Routes:**
  - `/signup` → `supabase.auth.signUp` → email verification link → `/auth/callback` → `/profile`
  - `/login` → `supabase.auth.signInWithPassword` → checks `email_confirmed_at` → safe `next` or `/dashboard`
  - `/verify-email` → resend verification email or sign out
  - `/forgot-password` → `supabase.auth.resetPasswordForEmail` (non-enumerating confirmation)
  - `/reset-password` → verifies recovery session server-side, updates password via `supabase.auth.updateUser`
  - `/auth/callback` (`GET`) → PKCE `exchangeCodeForSession` and OTP `verifyOtp` with open-redirect protection (`sanitizeReturnTo`) and zero token logging
  - `/auth/logout` (`POST`) → clears SSR session cookies via `supabase.auth.signOut()`

---

## 4. Prisma User Compatibility & Deferred Identity Linking

The existing Prisma `User` model uses a UUID `id`, unique `email`, and nullable `passwordHash`, with **no `authUserId` column**.

During P0-3 (with live DB verification deferred):
- **No schema changes or migrations were applied.**
- Existing Prisma `User.id` UUIDs and foreign keys remain untouched.
- Signup and login do **not** create duplicate Prisma `User` records and do **not** automatically link unverified Supabase accounts to existing Prisma users by email.
- **Temporary limitation:** Protected pages verify the Supabase Auth user and pass `userEmail`/`userName` for display/navigation, but persistent 1:1 linking between Supabase Auth `user.id` and Prisma `User.id` is deferred until live DB inspection (P0-2) and an additive `User.authUserId` migration are approved.

---

## 5. API Authorization Deferred to P0-4

`lib/auth/server.ts` provides `requireApiAuth()` ready for P0-4, **but existing API routes under `app/api/**` have NOT yet been locked down**:

- `app/api/profile/route.ts` (`GET`, `POST`)
- `app/api/papers/route.ts`, `app/api/papers/[id]/route.ts`
- `app/api/interests/route.ts`
- `app/api/reports/route.ts`, `app/api/reports/[id]/route.ts`
- `app/api/research/discover/route.ts`, `app/api/research/ranked/route.ts`
- `app/api/ai/compare/route.ts`
- `app/api/email/history/route.ts`, `app/api/email/research-digest/route.ts`, `app/api/email/test/route.ts`

Do not treat these API endpoints as protected until P0-4 enforces `requireApiAuth()`, ownership scoping, and server-side Prisma user resolution.
