# ADR-002: Configured model registry for explicit provider selection

- Status: Accepted
- Date: 2026-12-07

## Context

Phase 2 bound one Groq adapter to a generation token. Phase 3 requires Gemini,
public alias selection and a safe catalog without exposing vendor configuration
or introducing fallback. The existing API must continue to accept `{ message }`.

## Considered alternatives

- Provider branching in the controller/use case couples core orchestration to
  provider configuration and duplicates selection/catalog logic.
- A factory per request unnecessarily reconstructs clients and confuses lookup
  with object creation.
- A configured registry shares metadata and lookup with two singleton strategies,
  while keeping SDK/configuration details at the composition boundary.

## Decision

Use an application-owned `ModelRegistryPort` and `MODEL_REGISTRY` symbol. A Nest
factory constructs enabled adapters and a Map-backed registry. Both message and
catalog use cases consume that registry. Public aliases remain `groq-default` and
`gemini-default`, with one entry per provider. Groq is preferred as default;
explicit invalid aliases fail without fallback.

Keep one minimal text-generation contract. Extend its result with an explicit
policy-block variant so application-owned safe wording is shared across providers.
Only fully configured providers are enabled. Startup requires at least one,
preserving the absence of a health-only mode. No provider probes run at startup.

## Consequences

The old single generation DI token is replaced. HTTP tests override the registry
with fake generators. Vendor model changes stay behind aliases but still require
allowlist/adapter review. A catalog entry means configured, not reachable or within
quota. The new SDK is pinned; no dynamic plugins, tools or automatic fallback exist.

## Follow-up

Account-specific model access and live behavior remain unverified. The original
context/guardrail follow-up is implemented by
[ADR-003](003-stateless-guardrail-pipeline.md) in Phase 4, extending each registry
entry with a structured-decision capability and server budgets. The catalog and
selection rules in this ADR remain in effect.

## References

- [Architecture](../architecture/overview.md)
- [API contract](../api/chat.md)
- [Composition](../../src/modules/chat/chat.module.ts)
- [Registry](../../src/modules/llm/configured-model-registry.ts)
- [Learning guide](../learning/multi-provider-llm.md)
