# NestJS foundation

## Learning objective

Trace startup and one HTTP request, explain how Nest wires modules and providers,
and identify how the LLM use case fits into the application. This guide describes NestJS
11 and `@nestjs/config` 4; source and exact versions are linked from the
[README](../../README.md).

## Bootstrap and modules

[main.ts](../../src/main.ts) is the process entry point. `NestFactory.create`
builds the application from [AppModule](../../src/app.module.ts), resolves its
dependencies and prepares the Express adapter. `configureApp` applies HTTP
options before `listen` initializes routes and opens the validated port. A
startup validation error prevents the listener from being opened.

A module is a class decorated with `@Module` metadata. `imports` brings in other
modules, `controllers` registers HTTP handlers, `providers` registers injectable
objects and `exports` declares which providers other modules may use.
`AppModule` is the single composition root; `HealthModule` groups one actual
responsibility. A module boundary does not create a separate process or service.

## Dependency injection and configuration

Dependency injection means Nest creates and resolves registered objects instead
of each consumer constructing its dependencies. A provider token is the runtime
key used for lookup. Class constructors can be tokens; here `app.get(ConfigService)`
retrieves the configuration provider exported by the imported `ConfigModule`.
Classes managed by Nest can use constructor injection when they need dependencies.
The health controller needs none, so there is no artificial service to inject.

`ConfigModule.forRoot` registers configuration once. It combines the optional
`.env` file with process environment values, preferring the latter, then invokes
[validateEnvironment](../../src/config/environment.ts). Environment variables
arrive as strings: TypeScript types alone do not turn `"3000"` into a number or
reject an invalid port. The validator does that at runtime and throws a safe,
setting-specific error for invalid input. `skipProcessEnv` makes later service
lookups use configured/validated values rather than raw environment fallback.

## Controllers and the HTTP flow

The current request travels through these steps:

1. Express receives `GET /api/health`; optional CORS middleware applies browser
   access headers.
2. The global `api` prefix and `@Controller('health')` select the controller.
3. `@Get()` selects `HealthController.getHealth`.
4. The method returns `{ status: 'ok' }`; Nest serializes it as JSON with HTTP 200.

Returning a plain object keeps the controller independent of Express response
objects. The [health contract](../api/health.md) is the canonical description of
the public response and errors.

Liveness asks whether this process can respond. Readiness asks whether it can
serve the application's intended workload, possibly requiring dependencies.
Our route proves only liveness; adding a provider later does not automatically
turn it into a provider availability check.

## Tests and compiler settings

[Unit tests](../../src/config/environment.spec.ts) call the validator directly,
without a Nest container, to check meaningful configuration boundaries. The
[HTTP suite](../../test/health.e2e-spec.ts) uses `Test.createTestingModule` with
the real `AppModule`, supplies controlled `ConfigService` lookups for each CORS
scenario, creates a Nest application and sends requests through Supertest.

`createNestApplication` does not execute `main.ts`. Calling the shared
[configureApp](../../src/configure-app.ts) prevents the tests from accidentally
testing an unprefixed route or a different CORS policy. Each application is
closed during teardown. These tests need no external services.

The Nest 11 CLI configuration retains decorators, emitted dependency metadata,
the `nodenext` module settings, `ts-jest` transforms and separate unit/E2E suites.
With no `"type": "module"` in the package, the current source emits CommonJS.
Full `strict` mode adds compiler checks; it does not replace runtime validation.
Node type declarations use major 22 to match the runtime.

For a setting-by-setting explanation with examples, see
[TypeScript configuration](typescript-configuration.md).

## Implemented extension: an application-owned LLM port

Phase 4 uses plain TypeScript message/catalog use cases, `ModelRegistryPort`,
`TextGenerationPort`, `StructuredDecisionPort` and Groq/Gemini adapters. Use cases depend on application contracts, not SDKs or adapters.
A single runtime symbol and module factories wire them together. The
[architecture guide](../architecture/overview.md#di-binding) explains interface
erasure and DIP; the [multi-provider guide](multi-provider-llm.md) includes a DI exercise.

HTTP tests set synthetic provider settings before importing `AppModule` and
override the registry token. Shared HTTP setup applies a bounded JSON parser, nested DTO validation and sanitized errors. The current chat flow is documented in [guardrails](guardrails.md). Startup requires at least one provider, but constructing clients and
querying health make no external calls.

## Common mistakes and self-check

- Changing only E2E bootstrap can make tests pass for behavior missing in the real
  app. Keep HTTP settings in the shared helper.
- CORS controls browser access to responses; it is not authorization and does not
  stop curl. Credentialed authentication is a later design task.
- A valid `PORT` may still be occupied. Configuration validity does not guarantee
  that the operating system will let the server bind it.

After the [provider setup](../../README.md#install-configure-and-run), try
`PORT=4000 npm run start:dev`, then request `/api/health` on port 4000. Expect
the same JSON. Try `PORT=0 npm run start`; expect startup to fail. Explain why
`GET /health` returns 404 and why a successful liveness check says nothing about a
provider quota.

## Official references

- [NestJS 11 first steps](https://docs.nestjs.com/v11/first-steps)
- [NestJS 11 modules](https://docs.nestjs.com/v11/modules)
- [NestJS 11 controllers](https://docs.nestjs.com/v11/controllers)
- [NestJS 11 custom providers and runtime tokens](https://docs.nestjs.com/v11/fundamentals/custom-providers)
- [NestJS 11 configuration](https://docs.nestjs.com/v11/techniques/configuration)
- [ConfigModule 4.0.4 source: validation, precedence and lookup options](https://github.com/nestjs/config/blob/4.0.4/lib/config.module.ts)
- [NestJS 11 testing](https://docs.nestjs.com/v11/fundamentals/testing)
- [NestJS 11 CORS](https://docs.nestjs.com/v11/security/cors)
