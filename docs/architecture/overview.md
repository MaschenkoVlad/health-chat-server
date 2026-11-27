# Architecture overview

## Implemented: Phase 1

This repository runs one NestJS process using the standard Express HTTP adapter.
It is the foundation of a modular monolith: responsibilities are grouped into
modules within one application, with one root `AppModule`. The Vue frontend is a
separate project and shares only an HTTP contract with this backend.

| File                                                                  | Responsibility                                                                                               |
| --------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------ |
| [main.ts](../../src/main.ts)                                          | Creates the application, applies shared HTTP settings and listens on the validated port.                     |
| [app.module.ts](../../src/app.module.ts)                              | Composition root importing configured `ConfigModule` and `HealthModule`.                                     |
| [environment.ts](../../src/config/environment.ts)                     | Converts and validates the two supported environment settings; rejects invalid configuration before startup. |
| [configure-app.ts](../../src/configure-app.ts)                        | Sets `/api` and the optional exact-origin CORS policy. Shared with E2E tests.                                |
| [health.module.ts](../../src/modules/health/health.module.ts)         | Registers the health controller; exports no providers.                                                       |
| [health.controller.ts](../../src/modules/health/health.controller.ts) | Returns the static liveness response without external calls or storage.                                      |

Startup follows `main.ts → NestFactory.create(AppModule) → configuration
validation/module composition → configureApp → listen`. The actual request flow
is `HTTP adapter → /api prefix + health route → HealthController.getHealth → JSON
response`. See the [canonical endpoint contract](../api/health.md).

`ConfigService` belongs to the imported `ConfigModule`; bootstrap obtains it from
Nest's container through `app.get`. `skipProcessEnv: true` prevents lookups from
falling back to unvalidated environment values after startup. It does not prevent
process environment values from participating in initial validation.

## Decisions and boundaries

Health has no business orchestration, so its controller needs no service, use
case, port, repository or domain object. Configuration validation uses a small
plain TypeScript function via `ConfigModule.forRoot({ validate })`; two settings
do not justify another validation package. Global request DTO validation and
OpenAPI generation will be introduced when actual request DTOs need them. The
health contract is documented in Markdown now.

The CLI's compiler, build and Jest configuration is retained. Full TypeScript
`strict` mode and stricter lint rules enforce the repository's typing policy.
Node type declarations match runtime major 22. See the
[toolchain ADR](../adr/001-foundation-toolchain.md).

CORS grants browser access only to the configured origin, without credentials.
It is not authentication or an HTTP firewall: curl and other non-browser clients
can still call this public endpoint. There is no user identity, conversation
storage or custom request-body logging in Phase 1. The endpoint does not accept
chat messages or provide medical advice.

## Planned: pragmatic Ports & Adapters

The following boundaries describe future work; their modules and contracts are
not implemented:

| Boundary           | Future responsibility and dependency rule                                                                                                                                               |
| ------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Presentation       | Parse/validate HTTP DTOs and map application results/errors to HTTP.                                                                                                                    |
| Chat application   | Own a plain TypeScript `SendMessage` use case and its minimal outbound LLM contract. No provider SDK, Prisma, HTTP request/response types or Nest HTTP exceptions.                      |
| LLM infrastructure | Implement the application-owned contract using Gemini (`@google/genai`) or Groq (`openai` with the Groq base URL), one integration at a time. Keep SDK types/errors inside the adapter. |
| Domain, if needed  | Framework-independent policies and invariants when real behavior justifies them.                                                                                                        |
| Nest modules       | Wire adapters to application ports using runtime tokens and factory/class providers. Core logic must not import composition modules.                                                    |
| Persistence, later | PostgreSQL and Prisma behind application-owned repository contracts; Prisma types stay inside infrastructure.                                                                           |

The planned runtime call flow is `controller → SendMessage → LLM port → selected
adapter → provider SDK`. Source dependencies point inward: both the use case and
adapter depend on the application-owned port; the use case never imports the
adapter. The composition root makes the concrete choice.

A TypeScript interface disappears at runtime. When the first port exists, define
one exported `Symbol` alongside its contract, register the adapter under that
token, and inject it into a use-case factory. Unit tests can then pass a mock port
directly to the plain TypeScript use case. There are no such tokens or empty
architecture layers yet.

## Verification and limits

[Configuration unit tests](../../src/config/environment.spec.ts) exercise valid
boundaries and malformed settings. [HTTP tests](../../test/health.e2e-spec.ts)
exercise the real module graph with controlled configuration lookups and the same
HTTP setup function as production. They verify routing, JSON and browser access
headers; they do not prove readiness for a future database or provider.

The [README](../../README.md#checks) lists reproducible checks. The
[learning guide](../learning/nestjs-foundation.md) explains Nest's mechanisms and
the next small integration task.
