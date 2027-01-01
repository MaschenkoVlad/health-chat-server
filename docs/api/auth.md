# Browser accounts and sessions — Phase 6B

This is the canonical first-party email/password contract. No OAuth authorization
server is implemented. All responses, including failures, use `Cache-Control: no-store`.

## Browser boundary

Use the existing same-origin `/api` proxy from **http://localhost:5173** in local
development. Configure `FRONTEND_ORIGIN=http://localhost:5173` and explicitly set
`AUTH_COOKIE_SECURE=false` for this loopback HTTP setup. The server rejects this
exception with a non-loopback/non-HTTP origin. HTTPS uses the default `true`.
Do not mix `localhost` and `127.0.0.1` in the browser.

Every auth POST requires all of:

- `credentials: 'include'` in Fetch;
- `Content-Type: application/json` and a JSON object body;
- `X-Requested-With: HealthBeautyAI`;
- exact configured `Origin` (set by the browser, not frontend JavaScript).

Missing/foreign Origin or missing/wrong custom header returns 403. Unsupported
content type returns 415. Credentialed CORS permits only the configured origin,
GET/POST/PATCH/DELETE/OPTIONS, and Content-Type/Authorization/X-Requested-With/Accept.
Other origins get no CORS access. A request with no Origin is not a browser auth
request and is rejected even when using a same-origin proxy. CORS alone is not CSRF
protection. The proxy must preserve the incoming Origin; the inspected frontend
Vite proxy changes Host via `changeOrigin`, which must not be extended to rewrite
Origin. Browser/proxy end-to-end operation has not been exercised here.

## Endpoints

| Method/path               | Body/auth          | Success                                          |
| ------------------------- | ------------------ | ------------------------------------------------ |
| POST `/api/auth/register` | `{email,password}` | 201, session JSON + refresh cookie; signed in    |
| POST `/api/auth/login`    | `{email,password}` | 200, session JSON + refresh cookie               |
| POST `/api/auth/refresh`  | `{}` + cookie      | 200, session JSON + replacement cookie           |
| POST `/api/auth/logout`   | `{}` + cookie      | 204, revoke family and expire cookie; repeatable |
| GET `/api/auth/me`        | Bearer token       | 200, `{user:{id,email}}`                         |

Session JSON (synthetic):

```json
{
  "user": {
    "id": "8b99446f-80fe-48b7-a924-82769022d3c8",
    "email": "demo@example.test"
  },
  "accessToken": "<redacted>",
  "expiresIn": 900
}
```

The browser stores the access token **in memory**, sends it only to its configured
backend on protected routes, and uses the actual `expiresIn` from the server.
Do not persist tokens in IndexedDB/localStorage. Refresh secrets never appear in
JSON. `GET /me` and conversations require bearer auth; the refresh cookie alone
cannot authorize them. A failed login is not a signal to refresh. Coordinate one
refresh at a time across concurrent callers/tabs; automatic generation retry is
never part of restoring authentication.

The `Authorization` scheme is case-insensitive: `Bearer`, `bearer`, `BEARER` and
mixed-case spellings are accepted, as required by
[RFC 9110 §11.1](https://www.rfc-editor.org/rfc/rfc9110.html#section-11.1).
The access token itself is preserved exactly; its case must not be changed.
Scheme matching does not bypass JWT validation or the active-session check.
The [guard tests](../../src/modules/auth/presentation/bearer.guard.spec.ts) cover
parsing and exact token forwarding; [HTTP regressions](../../test/accounts.e2e-spec.ts)
exercise identity and conversation routes with real synthetic JWTs and mocked storage.

Email is trimmed, lowercased, validated and capped at 254 characters. Passwords
are 15–128 Unicode code points (including spaces), preserved exactly: no trimming,
normalization or truncation. Extra keys, nulls and invalid shapes return 400.
The same credential DTO applies to login. Duplicate registration returns generic
409 wording, including a concurrent unique-email race. Login failure is generic
401 whether the email exists or not; unknown users still perform Argon2 verification.

## Lifetime, cookies and errors

JWTs use fixed HS256, issuer `health-beauty-api`, audience `health-beauty-browser`,
`sub`, `sid`, `iat`, `exp` and `purpose=access`. Lifetime is 900 seconds. The key is
independent, server-provided 32-byte random material encoded as 64 hex characters;
there is no fallback. Valid syntax cannot establish that an operator used enough
entropy. The guard verifies the token and checks the matching active database
session on every private request. Logout/replay therefore invalidate existing
access tokens on future private requests, not just future refreshes.

`hb_refresh` is a host-only HttpOnly cookie with `Path=/api/auth`, `SameSite=Lax`,
Secure by default, and expiry equal to the seven-day absolute session expiry.
Deletion uses the same path/security attributes and omits Domain. Every refresh
rotates 32 random bytes encoded as base64url; only SHA-256 digests are persisted.
The family expiry never moves. Consumed digests remain for replay detection.
Definitive refresh rejection clears the cookie; infrastructure failure does not
pretend the session is invalid. Logout clears the cookie only after the store
successfully completes revocation (or reports an absent/stale credential).
An infrastructure failure returns 500 `INTERNAL_ERROR` without expiring the
cookie, so the browser can explicitly retry with the same credential. Missing
cookies still produce an idempotent 204. A failed logout does not confirm session
revocation; the client must not treat it as a successful server-side logout.

The default [account HTTP regression](../../test/accounts.e2e-spec.ts) uses a
cookie jar and a failing identity-store port to verify failure, successful retry
and cookie deletion without a live database.

Safe application errors use `{statusCode,code,message}`:

| Status/code                 | Meaning                                                 |
| --------------------------- | ------------------------------------------------------- |
| 400 `INVALID_REQUEST`       | Invalid body or query                                   |
| 401 `UNAUTHENTICATED`       | Invalid credentials/session; generic copy               |
| 409 `REGISTRATION_CONFLICT` | Registration could not be completed                     |
| 429 `AUTH_RATE_LIMITED`     | Wait before another auth POST                           |
| 500 `INTERNAL_ERROR`        | Sanitized unexpected failure; no SQL/credential details |

Origin/header failures use 403 `CSRF_REJECTED`; content-type failures use 415 `UNSUPPORTED_MEDIA_TYPE`, with the same safe envelope.
All four POSTs share a 20-per-minute fixed window per direct peer IP, per process;
at most 10,000 active buckets are retained. This is a local abuse bound, not a
distributed limiter. Express proxy trust stays disabled. Behind the Vite proxy,
clients can share a bucket. Do not enable arbitrary forwarded-IP trust when
deploying; deployment is outside this phase.

## Reproducible synthetic curl flow

Set up the local database and `.env` using the [database guide](../learning/accounts-persistence.md).
This example creates only synthetic account data and makes no model calls. Curl
supplies Origin explicitly because it is not a browser. Use an unused synthetic
email on repeat runs. The cookie jar is private local session material; do not commit it.

```sh
umask 077
curl -i -c /tmp/health-chat-demo.cookies http://127.0.0.1:3000/api/auth/register \
  -H 'Origin: http://localhost:5173' -H 'X-Requested-With: HealthBeautyAI' \
  -H 'Content-Type: application/json' \
  -d '{"email":"demo@example.test","password":"Synthetic demo password 42"}'

curl -i http://127.0.0.1:3000/api/auth/me \
  -H 'Authorization: Bearer <accessToken from the session JSON>'

curl -i -b /tmp/health-chat-demo.cookies -c /tmp/health-chat-demo.cookies \
  http://127.0.0.1:3000/api/auth/refresh \
  -H 'Origin: http://localhost:5173' -H 'X-Requested-With: HealthBeautyAI' \
  -H 'Content-Type: application/json' -d '{}'

curl -i -b /tmp/health-chat-demo.cookies -c /tmp/health-chat-demo.cookies \
  http://127.0.0.1:3000/api/auth/logout \
  -H 'Origin: http://localhost:5173' -H 'X-Requested-With: HealthBeautyAI' \
  -H 'Content-Type: application/json' -d '{}'
```

The examples above are manual instructions, not evidence of a running frontend.
The cookie-aware automated equivalent is in [Phase 6 tests](../../test/phase6.database.e2e-spec.ts).

## Concurrent refresh example

1. A and B submit the same live cookie R1. Both identify session S.
2. A locks S, consumes R1 and inserts R2; A commits, then returns R2 in Set-Cookie.
3. B acquires S's lock and re-reads R1. It is consumed, so B marks S revoked.
4. B **commits that revocation**, then the application returns 401 and clears its cookie.
5. R2 and any access token for S are now unusable. A new login is necessary.

A thrown exception inside step 3 would roll revocation back. Exercise: change the
adapter to throw there in a disposable test branch. Which database assertion in
the replay test must fail, and why is returning a rejection value necessary?

References: [Nest authentication](https://docs.nestjs.com/security/authentication),
[OWASP password storage](https://cheatsheetseries.owasp.org/cheatsheets/Password_Storage_Cheat_Sheet.html),
[OWASP CSRF prevention](https://cheatsheetseries.owasp.org/cheatsheets/Cross-Site_Request_Forgery_Prevention_Cheat_Sheet.html),
[JWT best practices, RFC 8725](https://www.rfc-editor.org/rfc/rfc8725.html),
[refresh rotation pattern, RFC 9700 §4.14](https://www.rfc-editor.org/rfc/rfc9700.html#section-4.14).
The last reference informs family rotation; it does not turn this application into OAuth.
