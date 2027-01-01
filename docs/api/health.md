# Health API contract

## Status and request

Implemented in Phase 1 and preserved through Phase 4 by
[HealthController](../../src/modules/health/health.controller.ts).

```http
GET /api/health HTTP/1.1
Host: localhost:3000
```

This public endpoint requires no authentication, body, query parameters or
special request headers. The global `/api` prefix is configured by
[configureApp](../../src/configure-app.ts).

## Response

```http
HTTP/1.1 200 OK
Content-Type: application/json; charset=utf-8

{"status":"ok"}
```

`status` is the literal string `ok`. The controller performs no external calls,
writes no state and returns no environment values, credentials or diagnostics.
It is a **liveness** check: the process can serve this request. **Readiness** would
check whether the application can perform its intended work, including required
dependencies. No readiness endpoint or dependency probes are implemented.

## CORS

Without `FRONTEND_ORIGIN`, CORS is disabled and no CORS access headers are added.
With an exact origin configured, matching browser requests receive
`Access-Control-Allow-Origin` for that origin. Other origins receive no allow-origin
header. Matching requests receive `Access-Control-Allow-Credentials: true`; other origins receive no credential permission. Auth POSTs additionally enforce the [browser session checks](auth.md).

A disallowed origin does not turn the response into a 403: the HTTP response is
still 200, but browser JavaScript cannot read it under CORS rules. Non-browser
clients remain able to access the route. Configure the frontend's actual origin
according to the [environment rules](../../README.md#environment-configuration).
The backend does not modify or configure the separate frontend repository.

## Errors and lifecycle

`/`, `/api` and `/health` return the standard Nest 404 response. No scaffold demo
route remains. For example, `GET /health` returns:

```json
{
  "message": "Cannot GET /health",
  "error": "Not Found",
  "statusCode": 404
}
```

Invalid startup configuration prevents listening; it does not yield an HTTP
validation response. A stopped process or failed port binding produces a
connection failure rather than a health status. The controller has no
dependency-related 503 path and does not claim that Groq, Gemini or future database
operations are available.

Phase 4 requires at least one fully configured provider for startup and binds to
`127.0.0.1`. There is no health-only mode.
Client construction and this endpoint make no provider calls; invalid account
credentials or exhausted quota do not change a running health response.
See [runtime configuration](../../README.md#environment-configuration).

## Verification

[health.e2e-spec.ts](../../test/health.e2e-spec.ts) checks the JSON/status/content
type, missing demo/unprefixed routes and CORS behavior through a real Nest HTTP
server. It closes each application after testing.

```sh
npm run test:e2e -- --runInBand
curl -i http://localhost:3000/api/health
```

The curl command requires a running server. The test suite starts its own local
HTTP server and does not use a database or provider.
