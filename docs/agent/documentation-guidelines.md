# Documentation Guidelines

## 1. Purpose and language

This repository is an educational project as well as an application. Documentation must help the developer understand, review, maintain and independently reproduce the implementation. It must explain technical mechanisms and architectural reasoning, not merely describe visible behavior.

Write code documentation, Markdown files, headings and identifiers in English. Explain changes to the developer in English unless requested otherwise. Use clear terminology, concise examples and links to official, version-appropriate documentation. Do not invent API behavior, references, measurements or test results.

Documentation is part of the definition of done. Update it in the same task as implementation changes.

## 2. Choose the appropriate documentation level

| Level | Use for | Location |
| --- | --- | --- |
| Inline comment | Non-obvious constraint, invariant, workaround or rationale at a specific line | Immediately beside the relevant code |
| JSDoc/TSDoc | Important public function, composable, class, method, interface or contract | Immediately above the declaration |
| Feature/module guide | Responsibility, public API, boundaries, data flow, errors, tests and limitations | `docs/features/` or `docs/modules/` |
| Learning guide | Framework/library mechanisms, patterns, comparisons, examples and pitfalls | `docs/learning/` |
| Architecture guide | Cross-cutting layers, dependencies, state ownership, security and data flows | `docs/architecture/` |
| ADR | A significant decision with alternatives and trade-offs | `docs/adr/` |
| API contract | HTTP routes, DTOs, streaming/sync protocol and error semantics | OpenAPI and/or `docs/api/` |
| README | Setup, run/test instructions and navigation to key docs | `README.md` |

Use the smallest sufficient level. For a complex function, provide a short local summary and link to the detailed Markdown guide rather than duplicating the guide in comments. A learning document may cover multiple related APIs. Do not create a file for every function or empty placeholders for future phases.

## 3. Code documentation requirements

Document the following when introduced or materially changed:

- Public entry points, exported contracts and important reusable functions, composables, use cases, adapters and repositories.
- Non-trivial algorithms, asynchronous flows, transactions, caching, cancellation, security checks, lifecycle effects and state synchronization.
- Framework-specific or AI mechanisms that are new to the developer and relevant to the learning roadmap.
- Assumptions, side effects, ownership/lifecycle, invalid inputs, observable failures and limitations that are not obvious from the types.

Routine getters, obvious assignments, standard imports, basic DTO fields and self-explanatory UI markup do not need repetitive comments. Prefer readable naming and small functions over explanatory comments for unnecessarily complex code.

### JSDoc/TSDoc conventions

Begin with a one- or two-sentence summary of the contract. Add only relevant tags:

- `@remarks`: rationale, non-obvious mechanism, invariant or lifecycle.
- `@param`: parameter semantics and constraints not expressed by the type.
- `@returns`: result semantics, ownership or asynchronous completion behavior.
- `@throws`: meaningful errors that can reach the caller, when applicable.
- `@example`: small, accurate usage example for an important reusable API.
- `@see`: related symbols, official documentation or repository documentation path.

Do not repeat TypeScript type annotations in prose. Do not require all tags on every function. Document private functions only when their logic is significant. Use TSDoc-compatible syntax where supported by the configured tooling. Local documentation paths in code comments are repository-relative unless explicitly indicated; use `@see docs/...` as a textual reference and do not assume IDE tooling will resolve it as a clickable link. In Markdown, use working relative links.

Illustrative example (not an implemented project API):

```ts
/**
 * Loads a conversation through its persistence boundary.
 *
 * @remarks
 * The caller does not depend on the database implementation.
 * Authorization and error semantics belong to the documented contract.
 *
 * @param id - Stable conversation identifier.
 * @returns The conversation, or null when it is not available to the caller.
 * @see docs/architecture/persistence.md
 */
async function loadConversation(id: string): Promise<Conversation | null> {
  return repository.findById(id);
}
```

The example assumes a repository with the stated authorization semantics; do not copy it into production without defining that contract.

### Inline comments

Prefer why over what:

```ts
// Good: explains a non-obvious constraint.
// Persist both records atomically so a saved change cannot lose its sync operation.
await persistChangeAndOutboxEntry(change);

// Bad: merely repeats the next line.
// Call persistChangeAndOutboxEntry.
await persistChangeAndOutboxEntry(change);
```

For a workaround, record why it exists, the affected version/condition and when it can be removed. Avoid unexplained TODOs, stale commented-out code and speculative implementation notes presented as facts.

## 4. Markdown structure

Grow the following structure incrementally. Create directories/files only when there is substantive material.

```text
docs/
  agent/
    documentation-guidelines.md
  architecture/
    overview.md
  learning/
  features/       # frontend feature guides when relevant
  modules/        # backend module guides when relevant
  adr/
  api/            # REST/SSE/sync contracts when relevant
```

The root README links to key documents. Use lowercase kebab-case file names, meaningful headings, fenced code blocks with language identifiers and relative links within the repository. Do not assume the other repository's relative filesystem path exists. Label illustrative examples and planned behavior clearly. If a diagram helps, use a concise Mermaid or text diagram plus a written explanation of direction/ownership; no diagram is required for trivial code.

### Feature/module guide template

```markdown
# <Feature or module name>

## Purpose and scope
What responsibility does it own? What is outside its scope?

## Status
Implemented / partial / planned; distinguish each where needed.

## Public contracts and dependencies
Entry points, inputs/outputs, permitted dependencies, ownership.

## Data flow
Describe the normal flow and significant alternate/failure paths.

## Key implementation decisions
Why this design? What alternatives were considered?

## Security, lifecycle and edge cases
Relevant invariants, cancellation, failure semantics and limitations.

## Tests and verification
Actual test locations, run commands and important scenarios.

## Learning references
Relative links to related source files and guides; official references.
```

Omit sections that genuinely do not apply. Do not list a test as passing unless executed. Planned tests may be identified separately.

### Learning guide template

```markdown
# <Concept>

## Learning objective
What should the developer understand after reading?

## How it works
Mental model and important mechanics; define unfamiliar terms.

## How we use it in this project
Link to actual source files/symbols and explain data/control flow.

## Why this approach
Trade-offs, alternatives and version-specific considerations.

## Example
Small code example; identify illustrative vs actual implementation.

## Common mistakes and limitations
Practical pitfalls and how to recognize or avoid them.

## Self-check
One or two questions or a small exercise with an expected outcome.

## References
Official documentation, relevant version, related project docs.
```

For Vue learning guides, compare the mechanism with familiar React concepts where helpful, but explicitly describe where the analogy fails. For backend guides, connect AI mechanisms to real ports, adapters, use cases and protocol boundaries rather than abstract descriptions alone.

### Architecture Decision Record (ADR) template

Use a unique sequential number within this repository, e.g. `001-use-dexie.md`. Do not preassign numbers to unmade decisions. Record only decisions that materially affect dependencies, architecture, security, data ownership or future work.

```markdown
# ADR-<NNN>: <Decision title>

- Status: Proposed | Accepted | Superseded | Rejected
- Date: YYYY-MM-DD

## Context
Problem, constraints and learning goals.

## Considered alternatives
Viable options and their trade-offs.

## Decision
What was selected and why.

## Consequences
Benefits, costs, risks and limitations.

## Follow-up
Any implementation/verification work that remains.

## References
Relevant docs and code; link to replacement ADR if superseded.
```

A decision accepted in the conversation may be recorded as accepted before its implementation, but must not be described as already implemented. Preserve decision history; supersede an ADR rather than silently rewriting historical rationale. Keep speculative options marked proposed.

## 5. Links, accuracy and maintenance

- Prefer official docs and the package/API version in the actual repository. If behavior cannot be verified, qualify the explanation instead of fabricating certainty.
- Use repository-relative links in Markdown, including paths to actual code and relevant docs. Avoid links to missing files, fragile line numbers and cross-repo relative paths that will break after cloning.
- Document public contracts in one canonical place; link from other documents. Keep examples, error names, route paths, schema names and model capabilities synchronized with implementation.
- When changing a behavior, review related comments, feature/module guides, ADR status, API contracts, tests and README instructions as applicable. Remove or revise obsolete explanations. Never conceal a breaking change.
- Distinguish factual behavior, assumptions, recommendations, implementation status and future plans. Do not present general LLM quality or medical safety as guaranteed.
- Include dates or version information where it matters: SDK behavior, provider model capabilities/quotas, experimental framework APIs and migrations. Do not pin unverifiable future versions.
- Never include real API keys, cookies/tokens, passwords, private prompts containing user data, medical chat logs or personal information. Use synthetic examples. Documentation for server prompts must not become a public client-side artifact.

## 6. Review checklist

Before completing a task, verify the relevant items:

- [ ] Important new/changed public contracts have concise code documentation.
- [ ] Non-obvious choices and failure/lifecycle behavior are explained near the code or linked to a guide.
- [ ] Significant architecture decisions are captured in an ADR, if applicable.
- [ ] A learning guide explains new concepts that warrant more than a short comment.
- [ ] API/schema/streaming/sync changes are reflected in the canonical contract.
- [ ] Documentation and examples match actual implementation and installed versions.
- [ ] Local links point to existing files; official links are accurate to the extent verified.
- [ ] No secrets, real medical information, duplicate explanations or empty placeholder documents.
- [ ] Actual verification results and remaining limitations are reported honestly.

When documentation is not needed for a routine change, do not create it artificially. Mention the reason only if useful. When a significant explanation is missing or cannot be verified, report that explicitly.

## 7. Backend-specific learning and documentation requirements

| Area | Document when implemented |
| --- | --- |
| Hexagonal architecture | Port owner, adapter responsibility, dependency direction, DI token registration and test seam |
| Use cases | Input/output, orchestration, invariants, side effects, transaction boundaries and failure semantics |
| LLM integration | Provider/model selection, actual capabilities, request mapping, timeout/retry/cancellation, quota limitations and token reporting |
| Prompt engineering | Instruction purpose, prompt version, allowed topics, safety/refusal policy and test cases; do not publish internal prompts through client/API docs |
| Guardrails | Classifier schema, context handling, ambiguous/error policy, injection risks, output checks and streaming limitations |
| REST/SSE | DTOs, status/error codes, event framing, event ordering/termination, auth, disconnect handling and request identity |
| PostgreSQL/Prisma | Schema, relationships, constraints, indexes, migrations, transaction isolation as needed, generated client and raw SQL boundaries |
| Authentication | Session lifecycle, token storage/rotation, cookies, CSRF/CORS, ownership and revocation limitations |
| Sync | Idempotency scope, retries, conflicts, tombstones, canonical state and external LLM execution ambiguity |
| Agent tools | Schemas, permission checks, tool execution, loop budgets, cancellation, side-effect confirmation and untrusted output |
| RAG | Ingestion, chunking, embedding dimensions/version, retrieval, similarity/index choices, provenance and source limitations |
| Evaluation/observability | Synthetic dataset, reproducible procedure, observed results, provider costs/limits and log redaction |

### Backend-specific example

```ts
/**
 * Outbound port for provider-independent text generation.
 *
 * @remarks
 * The application owns this contract. Infrastructure adapters translate it
 * into Gemini or Groq SDK requests. The use case does not depend on either SDK.
 * Provider-specific failures must be mapped to the documented application errors.
 *
 * @see docs/architecture/llm-integration.md
 */
export interface TextGenerationPort {
  generate(request: TextGenerationRequest): Promise<TextGenerationResult>;
}
```

Illustrative example: request/result types and documentation link must be defined when the feature is implemented. An interface is erased at runtime; document the actual NestJS injection token and provider registration separately. Do not add streaming or tool methods until their contracts are needed.

### Suggested learning references

- NestJS: https://docs.nestjs.com/
- Custom providers: https://docs.nestjs.com/fundamentals/custom-providers
- Gemini API: https://ai.google.dev/gemini-api/docs
- Groq API: https://console.groq.com/docs/overview
- Prisma: https://www.prisma.io/docs
- PostgreSQL: https://www.postgresql.org/docs/
- pgvector: https://github.com/pgvector/pgvector
- OWASP Cheat Sheet Series: https://cheatsheetseries.owasp.org/
