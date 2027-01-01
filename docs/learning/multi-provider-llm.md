# Multi-provider LLM integration

## Learning objective

Trace a public alias to one configured provider and distinguish Adapter, Strategy,
registry, factory and dependency injection. Phase 4 extends the Phase 3 registry
with structured decisions; it does not introduce another provider resolver.

## Verified configuration and capabilities

| Alias            | Provider model          | Installed SDK                                          |
| ---------------- | ----------------------- | ------------------------------------------------------ |
| `groq-default`   | `openai/gpt-oss-20b`    | `openai` 7.65.0, Groq-compatible Chat Completions      |
| `gemini-default` | `gemini-3.5-flash-lite` | `@google/genai` 3.7.0, Developer API `generateContent` |

Documentation, package manifest/lockfile and installed declarations were checked
on **2026-12-15**. Both exact models support text and native structured output;
see [schema modes and version details](structured-outputs.md#verified-provider-mapping).
Model IDs remain server-configured and allowlisted. Unknown models fail startup;
there is no silently substituted structured model. Public aliases expose no key,
vendor URL, system prompt or internal budget. A configured catalog is not a live
quota, permission or health check.

The Groq adapter uses the OpenAI package solely for protocol compatibility with
`https://api.groq.com/openai/v1`, never OpenAI inference. Gemini explicitly uses
the Developer API endpoint/version, `vertexai: false`, and an API key. No ambient
cloud/base-URL setting selects another service. No tools, grounding, files or
embeddings are requested.

The current Gemini introductory guides emphasize Interactions. This project keeps
the installed SDK's supported stateless `generateContent` surface. Its request
ends in user, omits deprecated sampling/candidate-count options, and uses minimal
thinking with thoughts excluded. Groq keeps low reasoning and excludes the
reasoning field. Exact roles, budgets and finish handling are documented in
[context management](context-management.md) and [the API contract](../api/chat.md).

## Registry, Strategy, Adapter, factory and DI

[ChatModule](../../src/modules/chat/chat.module.ts) constructs one adapter per enabled
provider at startup. A [ConfiguredModelRegistry](../../src/modules/llm/configured-model-registry.ts)
stores it as both text generator and structured decision provider, with safe
metadata and server time/output settings. `MODEL_REGISTRY` is the runtime Symbol
for the application-owned interface. The catalog and message use cases share it.

- **Factory:** constructs configured clients once, without network I/O.
- **Registry:** resolves an enabled alias; only omission uses the default.
- **Adapter:** translates requests, schemas, roles, results and errors.
- **Strategy:** the selected interchangeable implementation of each capability.
- **DI:** supplies the registry and policy settings to plain TypeScript use cases.

Source dependencies point inward. The use case imports neither SDK nor concrete
adapter and contains no provider branch. The registry does not execute both
providers. No cross-provider fallback, repair, retry or automatic regeneration
occurs after any failure. [ADR-002](../adr/002-configured-model-registry.md) records
the original registry choice; [ADR-003](../adr/003-stateless-guardrail-pipeline.md)
records its Phase 4 extension.

## Cancellation and installed SDK behavior

OpenAI SDK 7.65.0 accepts request timeout/signal and disables retry with
`maxRetries: 0`; `logLevel: 'off'` prevents raw SDK logs. Google GenAI 3.7.0 declares
`GenerateContentConfig.abortSignal`, `httpOptions.timeout` and
`retryOptions.attempts`, where attempts includes the initial request. The adapters
set one attempt and wrap the whole SDK call in a local deadline. Both also receive
the remaining [turn deadline](guardrails.md#deadlines-and-attempts).

[Wire tests](../../src/modules/llm/adapters/provider-wire.spec.ts) use actual installed
SDK serialization and an in-memory fetch response. They verify schema fields and
one attempt on 429 without external traffic. These tests establish local SDK
behavior, not real API acceptance. Abort may not stop provider work or charges;
response disconnect now aborts local work in both JSON and SSE. Phase 5 adds
actual provider iterators and disables Gemini automatic continuation; see the
[streaming guide](llm-streaming.md) for mapping and lifecycle details.

## Safety and privacy

The two providers receive the same application policy and selected context, but
need not produce identical answers. Classification/review are probabilistic and
may share blind spots. Synthetic mocks test software contracts, not medical
quality. Keep this educational prototype local and use synthetic data only.

[Gemini terms](https://ai.google.dev/gemini-api/terms) distinguish service tiers and
regions, restrict clinical use and describe data use for unpaid services. Review
the applicable terms before any broader use; do not submit personal/confidential
health information. [Groq data handling](https://console.groq.com/docs/your-data)
describes content/metadata retention and exceptions/settings. Backend
non-persistence therefore does not mean zero provider retention. No account
privacy or billing setting was inspected or changed.

Model availability, free-tier eligibility and quota depend on the account. Check
[Groq account limits](https://console.groq.com/settings/limits),
[Gemini rate limits](https://ai.google.dev/gemini-api/docs/rate-limits) and applicable
[pricing](https://ai.google.dev/gemini-api/docs/pricing). There is no promise of
free/unlimited use and no startup probe. Live access and behavior remain unverified.

## Self-check: replace Gemini with a fake

The existing [fakeModel fixture](../../test/fixtures/fake-model.ts) provides a
`ConfiguredModel` with a generator, decision port, timeout and output allowance.
The [HTTP suite](../../test/chat.e2e-spec.ts) supplies those entries through:

```ts
const registry = new ConfiguredModelRegistry([fakeModel('gemini').entry]);
const module = await Test.createTestingModule({ imports: [AppModule] })
  .overrideProvider(MODEL_REGISTRY)
  .useValue(registry)
  .compile();
```

This test snippet requires the imports shown in the linked suite and synthetic
startup settings from [setup-env.ts](../../test/setup-env.ts). POST a message with
`gemini-default`: expect `{ "answer": "Synthetic answer.", "outcome": "answer" }`,
two decision calls and one generation call. Try `groq-default`: expect 400 and no
calls. Explain why neither controller nor use case needs a provider-specific branch.

## References

- [Groq text chat](https://console.groq.com/docs/text-chat), [model catalog](https://console.groq.com/docs/models), [reasoning options](https://console.groq.com/docs/reasoning).
- [Gemini model](https://aistudio.google.com/docs/models/gemini-3.5-flash-lite), [generateContent](https://aistudio.google.com/api-reference/generate-content/generate-content), [parameter migration](https://aistudio.google.com/docs/whats-new-gemini-3.6#api-changes-and-parameter-updates).
- [Nest custom providers](https://docs.nestjs.com/fundamentals/custom-providers), [architecture](../architecture/overview.md).
