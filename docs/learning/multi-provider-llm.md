# Multi-provider text generation

## Learning objective

Trace public model selection to exactly one provider. Explain how Adapter,
Strategy, registry, factory and dependency injection solve different parts of that
flow. This guide describes implemented Phase 3, with documentation and installed
SDK inspection dated **2026-12-07**. No live inference was performed.

## Provider, model, SDK and public alias

A provider operates an inference service and controls access/quotas. A model
identifies the underlying generation behavior. An SDK translates application
calls into provider HTTP requests. A public alias belongs to this application,
allowing the frontend to select a configured strategy without controlling a vendor
model name, URL, key or budget.

| Public alias     | Provider             | Server-approved vendor model | Installed SDK / API                               |
| ---------------- | -------------------- | ---------------------------- | ------------------------------------------------- |
| `groq-default`   | Groq                 | `openai/gpt-oss-20b`         | `openai` 7.65.0, Groq-compatible Chat Completions |
| `gemini-default` | Gemini Developer API | `gemini-3.5-flash-lite`      | `@google/genai` 3.7.0, `models.generateContent`   |

These entries appear only when their provider is configured. `openai/` names the
Groq-hosted weights; no paid OpenAI inference endpoint is used. The Gemini SDK is
the official `@google/genai`, not the legacy Google SDK. Both SDK packages require
Node >=22. Package manifests, declarations and implementation were inspected
locally; SDK parameter types alone do not prove model support.

## Verified models and account checks

Groq's [model catalog](https://console.groq.com/docs/models) and
[GPT-OSS 20B page](https://console.groq.com/docs/model/openai/gpt-oss-20b) still list
the configured model, including a 131,072-token context and 65,536-token maximum
completion. Its [reasoning guide](https://console.groq.com/docs/reasoning) documents
`reasoning_effort: low` and `include_reasoning: false` for GPT-OSS. Existing request
semantics are preserved. Organization permissions and
[account limits](https://console.groq.com/settings/limits) must be checked separately.

Gemini's [catalog](https://ai.google.dev/gemini-api/docs/models) and
[Flash-Lite model page](https://aistudio.google.com/docs/models/gemini-3.5-flash-lite)
list `gemini-3.5-flash-lite` with text output, a 1,048,576-token input limit and
65,536-token output limit. The
[model migration guide](https://aistudio.google.com/docs/whats-new-gemini-3.6#api-changes-and-parameter-updates)
describes legacy `generateContent` constraints: no prefilled model turn, no
sampling parameters, and no `candidate_count` for this generation. The adapter
therefore omits temperature/top-p/top-k and candidate count, even though the SDK
accepts those fields for other models. The [thinking guide](https://ai.google.dev/gemini-api/docs/thinking)
lists minimal thinking for Flash-Lite; the adapter sets it explicitly.

The [pricing page](https://ai.google.dev/gemini-api/docs/pricing) lists free-tier
text input/output for this model. That is not an entitlement for every account or
unlimited use. [Rate limits](https://ai.google.dev/gemini-api/docs/rate-limits)
are project/model/tier-dependent; inspect active limits in AI Studio. The existing
Groq setup remains usable with Gemini completely absent. The developer decides
whether the approved model is available within their account's free tier before
enabling it. No billing changes were made.

Manual model discovery is separate from this app's alias catalog. Groq documents
`GET https://api.groq.com/openai/v1/models`. Gemini documents the
[Models API](https://ai.google.dev/api/models); inspect the chosen model and its
`supportedGenerationMethods`, including `generateContent`, with your account.
These authenticated provider requests are never performed by startup, health or
`GET /api/chat/models`. A model listing does not prove remaining quota. If the
approved model is unavailable, leave that provider disabled; do not substitute
an arbitrary ID or silently route content to another provider.

## How the request maps

The shared [port](../../src/modules/chat/application/ports/text-generation.port.ts)
contains only `{ systemPrompt, userMessage }`. The unchanged
[server prompt v1](../../src/modules/chat/application/prompts/health-beauty.prompt.ts)
is never interpolated with user input or exposed through the catalog.

| Concern                 | Groq adapter                                                  | Gemini adapter                                                         |
| ----------------------- | ------------------------------------------------------------- | ---------------------------------------------------------------------- |
| Call                    | `client.chat.completions.create`                              | `client.models.generateContent`                                        |
| Privileged instructions | `messages` entry with `role: system`                          | `config.systemInstruction`                                             |
| Untrusted current input | `messages` entry with `role: user`                            | `contents: [{ role: user, parts: [{ text }] }]`                        |
| Configured budget       | `max_completion_tokens`                                       | `config.maxOutputTokens`                                               |
| Thinking                | `reasoning_effort: low`, `include_reasoning: false`           | `thinkingLevel: MINIMAL`, `includeThoughts: false`                     |
| Completed response      | One assistant choice, `finish_reason: stop`, nonempty content | One model candidate, `finishReason: STOP`, nonempty visible text parts |
| Truncation              | `length` → invalid response                                   | `MAX_TOKENS` → invalid response                                        |
| Explicit block          | `content_filter`                                              | Recognized prompt/candidate policy enums                               |

See [GroqAdapter](../../src/modules/llm/adapters/groq.adapter.ts) and
[GeminiAdapter](../../src/modules/llm/adapters/gemini.adapter.ts). Gemini uses the
[generateContent API](https://aistudio.google.com/api-reference/generate-content/generate-content)
with an explicit Developer API endpoint/version, API key and `vertexai: false`.
This prevents ambient cloud/base-URL settings from selecting a different service.
No tools, grounding, search, code execution, files or embeddings are requested.
Current introductory docs also describe Interactions; that API is outside this
phase's requested stateless `generateContent` integration.

Adapters return completed text or `{ blocked: true }`, never SDK responses. The
use case converts a block into a fixed server-owned safe answer. Gemini thought
parts and signatures are excluded; mixed/non-text/tool parts fail validation.
The SDK convenience `response.text` getter is avoided because it can warn on
mixed parts and hide response-shape distinctions. Exact block/error mappings and
frontend examples live in [the API contract](../api/chat.md).

Identical prompts do not imply identical answers: models differ in training,
tokenization, safety filters, inference settings and sampling. Shared instructions
support consistent intent, not deterministic or medically validated behavior.

## Registry, Strategy, Adapter, factory and DI

[SendMessageUseCase](../../src/modules/chat/application/use-cases/send-message.use-case.ts)
asks an application-owned resolver for an enabled alias, then calls the returned
`TextGenerationPort`. It has no `if (provider === ...)` branch and imports no SDK.
An omitted alias resolves the default; an explicit disabled/invalid alias fails.

- **Adapter:** translates a vendor request, response and error into the port.
- **Strategy:** an interchangeable generation implementation selected per request.
- **Registry:** stores already-built strategies and safe metadata keyed by aliases.
- **Factory:** constructs adapters/registry from validated settings at startup.
- **DI:** supplies that registry to both message and catalog use cases.

The [registry](../../src/modules/llm/configured-model-registry.ts) uses a small Map.
The [Nest factories](../../src/modules/chat/chat.module.ts) bind it to
`MODEL_REGISTRY`, a runtime symbol because interfaces are erased. Both use cases
consume that one instance, so advertised and resolvable aliases share one source
of truth. Registry lookup performs neither construction nor network I/O. This is
not a global service locator: consumers receive a narrow explicit dependency.

Phase 2 needed only one fixed adapter binding. Two selectable providers now justify
a registry, but not abstract base classes, dynamic plugins or another framework.
Dependencies point inward: adapters implement contracts owned by Chat; use cases
do not know their concrete classes. See [architecture](../architecture/overview.md)
and [Nest custom providers](https://docs.nestjs.com/fundamentals/custom-providers).

## Deadlines, retries and token budgets

Installed `@google/genai` 3.7.0 declares `httpOptions.timeout` in milliseconds,
`httpOptions.retryOptions.attempts` including the first attempt, and
`GenerateContentConfig.abortSignal`. Its `apiCall` implementation passes
`attempts - 1` to retry handling, so **attempts: 1 means no retries**. It creates a
fetch abort signal per attempt and propagates caller abort. The adapter also races
the entire call against a deadline and clears its own timer in `finally`; this
bounds local waiting even if the SDK promise fails to settle. Abort is local,
not a service-side cancellation guarantee.

Groq retains `timeout`, `maxRetries: 0` and `logLevel: off` in OpenAI SDK 7.65.0;
its timeout uses abort and normalized connection/timeout errors. HTTP disconnects
are not wired to either SDK here. A lost response can still have consumed quota.
Manual resend is a new generation; there is no retry, fallback or exactly-once
promise. All errors are reconstructed without sensitive provider details.

Verify installed declarations in `node_modules/@google/genai/dist/genai.d.ts`,
implementation in `dist/node/index.cjs`, and the
[official SDK repository](https://github.com/googleapis/js-genai). For Groq's
client see the [versioned source](https://github.com/openai/openai-node/blob/v7.65.0/src/client.ts).

Tokens are model-specific units, not character counts. The 2000-character message
limit is not a token estimate; server instructions also occupy context. This app
limits output to 1..2048 tokens, default 512, below the published model maxima.
Groq low reasoning still uses completion budget. Gemini minimal thinking is not
disabled thinking; it may leave fewer visible answer tokens. Exhaustion returns
an invalid-response error instead of presenting a partial answer as complete.
The Gemini [token guide](https://ai.google.dev/gemini-api/docs/tokens) distinguishes
prompt, candidate and thought usage metadata; Groq reports its own usage fields.
This phase exposes, logs and estimates none of them. Do not compare provider
budgets as if they guaranteed equal answer lengths.

## Safety and privacy

Both providers get the same off-topic refusal, uncertainty, no diagnosis/
prescription/dosage and urgent-care instructions. User text remains untrusted.
The fixed block answer retains conditional urgent-care guidance. These mechanisms
are not a topic classifier, semantic output check or safety evaluation; prompt
injection and unsafe answers remain possible. Keep the prototype local and use
synthetic fixtures. No raw prompts, user content, credentials or SDK errors are
logged, and no backend conversation is persisted.

Reviewed [Gemini terms](https://ai.google.dev/gemini-api/terms) state that unpaid
service inputs/outputs may be used for improvement and reviewed by humans; they
instruct users not to submit sensitive, confidential or personal information.
Regional and paid-service provisions differ. The terms also restrict clinical/
medical-advice use. This prototype provides general educational information and
makes no medical or compliance claim. Review the applicable terms and data
handling before any real personal health data or broader deployment.

[Groq's data policy](https://console.groq.com/docs/your-data) distinguishes retained
usage metadata from customer content, with content-retention exceptions for
reliability/abuse and opt-in features/settings. Backend statelessness therefore
does not mean zero retention by either provider. No account privacy setting was
inspected or changed.

## Self-check: replace Gemini with a fake

This example uses the actual application contracts and registry. In a test,
import the linked classes and supply synthetic configuration before `AppModule`
is imported, as [setup-env.ts](../../test/setup-env.ts) does:

```ts
const fakeGemini: TextGenerationPort = {
  generate: () => Promise.resolve({ text: 'Synthetic fake Gemini answer.' }),
};
const registry = new ConfiguredModelRegistry([
  {
    metadata: { id: 'gemini-default', provider: 'gemini', label: 'Gemini' },
    generator: fakeGemini,
  },
]);
const module = await Test.createTestingModule({ imports: [AppModule] })
  .overrideProvider(MODEL_REGISTRY)
  .useValue(registry)
  .compile();
```

Create/init the app with shared `configureApp`, then POST
`{ "message": "What is a moisturizer?", "modelId": "gemini-default" }`.
Expect HTTP 200 and `{"answer":"Synthetic fake Gemini answer."}` with no SDK call.
Try `groq-default`: expect 400 and no fake call because it is disabled. Explain why
`SendMessageUseCase` stays unchanged: it consumes the registry/generation contracts,
and DI supplies another strategy without changing orchestration. The
[HTTP suite](../../test/chat.e2e-spec.ts) uses this replacement mechanism.
