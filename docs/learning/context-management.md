# Context management

## Learning objective

Explain why a visible chat transcript is not server memory, how history reaches a
stateless model, and why character limits, input estimates and output budgets are
different quantities.

## Statelessness and roles

[SendMessageUseCase](../../src/modules/chat/application/use-cases/send-message.use-case.ts)
retains dependencies only. Every turn carries a separate current message and zero
to four prior pairs. The backend validates all entries before trimming; invalid
old entries cannot disappear to evade validation. Even an assistant entry is
client-editable and has no policy, identity or clinical authority.

[DialogueTurn](../../src/modules/chat/application/context/dialogue.ts) is an
application type. Groq maps it to native `user`/`assistant` messages; Gemini maps
`assistant` to `model`. Both append the current user once after history. System
policy stays in Groq's system message or Gemini's `systemInstruction`. Gemini's
request ends in user, avoiding the disallowed prefilled model turn. Classification
and review instead receive JSON-serialized dialogue in a single untrusted user
message. The same selected pairs are used for all three operations.

Switching a public alias sends the selected context to that provider. Without
history the next request has no earlier context. There is no session, summary,
provider chat object, verified memory or database. Backend non-persistence does
not establish external provider non-retention.

## Limits and budget calculation

| Quantity               | Meaning here                                                                         |
| ---------------------- | ------------------------------------------------------------------------------------ |
| UTF-16 units           | Public payload limits, using `string.length`; emoji often occupy two units           |
| UTF-8 bytes            | Input-budget heuristic; Cyrillic/emoji often occupy more bytes than ASCII            |
| Estimated input tokens | One byte per estimated token plus framing/schema headroom; not a tokenizer guarantee |
| Output allowance       | Server maximum per call; may include hidden reasoning/thinking                       |
| Model context          | Provider's published model capacity; separate from our smaller budget                |
| Reported usage         | Actual provider metadata; not exposed, accumulated or fabricated here                |

[estimateCalls/selectContext](../../src/modules/chat/application/context/context-policy.ts)
compute three independent per-call estimates:

The local `bytes` helper is exactly `new TextEncoder().encode(text).length`:
encode a string as UTF-8, then count the resulting bytes. It does not call a
provider or tokenize with a model vocabulary.

| String | JavaScript `.length` (UTF-16 units) | `bytes(string)` (UTF-8 bytes) |
| ------ | ----------------------------------- | ----------------------------- |
| `a`    | 1                                   | 1                             |
| `я`    | 1                                   | 2                             |
| `🧴`   | 2                                   | 4                             |

The code often measures **serialized JSON**, so quotes, field names and escape
sequences also count. For example, `JSON.stringify('a')` contains three ASCII
bytes: two quotes and one letter. The estimator treats one byte as one estimated
input-token unit. That deliberately overestimates many ordinary inputs, while
still not being a guaranteed count for every model/tokenizer.

The three calculations are:

```text
classification = UTF8(JSON(system policy)) + UTF8(JSON(history/current))
                 + 1024 framing + 1024 schema + classification output tokens

generation     = UTF8(JSON(system policy)) + UTF8(JSON(history + current user))
                 + 1024 framing + configured generation output tokens

review         = UTF8(JSON(system policy)) + UTF8(JSON(history/current/empty candidate))
                 + 48000 candidate reservation + 1024 framing + 1024 schema
                 + review output tokens
```

The review reservation is `6 × 8000`: any accepted UTF-16 unit may require six
bytes in JSON escaping. It is deliberately conservative, even if a typical
candidate is much shorter. Schemas are adapter-owned; a test verifies their
serialized size stays below the application reservation. Framing allows for
roles, wrappers and native provider differences. This is a budgeting heuristic,
not proof that every tokenizer or future wire format fits the estimate. No extra
`countTokens` network call is made; there is no compatible local tokenizer in
the installed SDKs for both models.

All estimates must fit `CHAT_CONTEXT_BUDGET`, default 65536, maximum 98304. It
includes each call's output allowance, even though Gemini publishes a separate
input limit. This stays below the smaller configured model context (Groq 131072;
Gemini input 1048576), with output caps below their 65536 maxima. The
[configuration](../../README.md#environment-configuration) also validates that
fixed instructions and output-review reservations fit at startup. An in-range
budget may still be too small for a particular current message: that request
returns the documented 400 before any upstream call.

The selector tries all pairs, then removes the oldest pair, and repeats at most
five times. It returns fresh entry copies and does not mutate the request. It
never splits a pair or truncates policy/current text. There is no LLM summary.

## Selection flow

Everything in this diagram is local computation **before the first provider
request**. A retry of this selection loop is not an LLM retry. The selector starts
with all validated pairs and returns as soon as all three estimates fit.

```mermaid
flowchart TD
  Input["Validated current message and complete history pairs"] --> Start["Start with all supplied pairs"]
  Start --> Estimate["estimateCalls: three separate calculations"]
  Estimate --> Classify["Classifier estimate: prompt + JSON data + framing + schema + output"]
  Estimate --> Generate["Generation estimate: prompt + native turns + framing + output"]
  Estimate --> Review["Review estimate: prompt + JSON data + 48000 candidate reserve + framing + schema + output"]
  Classify --> Fits{"Is EACH estimate at most contextBudget?"}
  Generate --> Fits
  Review --> Fits
  Fits -->|Yes| Return["Return copies of selected pairs to all three stages"]
  Fits -->|No| Remaining{"Are any history pairs left?"}
  Remaining -->|Yes| Drop["Drop the oldest whole user/assistant pair"]
  Drop --> Estimate
  Remaining -->|No| Reject["ContextBudgetError: HTTP 400; no provider call"]
```

`CHAT_CONTEXT_BUDGET = 65536` is compared with **each call**, not their sum.
It is not a 65536-token wallet progressively spent across the turn. The sum is
relevant to overall usage/cost, but it is not what `selectContext` checks. The
configured limit also reserves output space; it is not purely an input limit.

The 1024 framing and 1024 schema constants are conservative engineering
allowances, not measurements reported by a provider. Output allowances are added
because input and possible output must both have room. The unknown future answer
is reserved before generation so the review can inspect every accepted candidate.
The 48000-unit reserve is **not text sent to the model** and is not billed usage.
During review, `decisionData(message, context, candidate)` sends the actual answer.

## Worked calculation with the current prompts

The following values were computed by the real `estimateCalls` on 2026-12-19,
without provider calls. They depend on the current prompt text, serializer and
budgets; they should change if those inputs change. Example input:

```json
{
  "message": "How often is it typically used?",
  "history": [
    { "role": "user", "content": "What is niacinamide?" },
    {
      "role": "assistant",
      "content": "It is a form of vitamin B3 used in skincare."
    }
  ]
}
```

With generation output 512, classification/review output 2048 each, and context
budget 65536:

| Component                                    | Classification | Generation |    Review |
| -------------------------------------------- | -------------: | ---------: | --------: |
| UTF-8 bytes of JSON-serialized system prompt |           1813 |       1653 |      1270 |
| UTF-8 bytes of serialized data/turns         |            191 |        188 |       212 |
| Framing reservation                          |           1024 |       1024 |      1024 |
| Schema reservation                           |           1024 |          0 |      1024 |
| Future candidate reservation                 |              0 |          0 |     48000 |
| Output token allowance                       |           2048 |        512 |      2048 |
| **Estimated total compared to 65536**        |       **6100** |   **3377** | **53578** |

All three fit, so the pair remains. Review's data count includes an empty
`candidateAnswer` string solely for calculating fixed serialization overhead.
The estimate reserves its possible contents separately.

For a deliberately large synthetic example, use current message
`Synthetic question.` and four pairs, each with `'u'.repeat(2000)` as user content
and `'a'.repeat(4000)` as assistant content. This satisfies the 24000-unit inbound
history limit. The current estimator produces:

| Candidate history | Classifier | Generation | Review | Selection        |
| ----------------- | ---------: | ---------: | -----: | ---------------- |
| 4 pairs           |      30213 |      27490 |  77691 | Drop oldest pair |
| 3 newest pairs    |      24150 |      21427 |  71628 | Drop oldest pair |
| 2 newest pairs    |      18087 |      15364 |  65565 | Drop oldest pair |
| 1 newest pair     |      12024 |       9301 |  59502 | Keep this pair   |

The two-pair review estimate exceeds the limit by only 29, but splitting/truncating
a pair is prohibited, so another whole pair is removed. This illustrates the
trade-off of the deliberately coarse review reservation: it can drop considerably
more context than an exact tokenizer and the actual eventual answer would need.

## Example and pitfalls

For `[old user, old assistant, recent user, recent assistant]`, a budget that fits
only the recent pair returns exactly the last two entries. If no pairs fit, `[]`
may still be valid. If the fixed current turn does not fit, the selector throws
`ContextBudgetError`. [Tests](../../src/modules/chat/application/context/context-policy.spec.ts)
cover each case, Unicode, escaping, no mutation and schema reservations.

Dropping history can remove a referent or an earlier safety signal. The classifier
must ask for clarification when context is inadequate; neither trimming nor a
system prompt guarantees safe interpretation. A client can forge an earlier
assistant answer, so the model must not repeat it as verified clinical truth.
Do not treat `2000 characters / 4` as a safe multilingual token count, or label
estimates as reported usage. Never trim invalid history before validating it.

## Self-check

Use `estimateCalls` in a unit test to choose a budget that fits only the newest
pair. Verify that all three calls see those two entries and the complete current
message. Then reduce the budget below the no-history estimate: expect 400/no I/O.

## References

- [Gemini tokens](https://ai.google.dev/gemini-api/docs/tokens): counting requires an API call; usage is distinct from estimates.
- [Gemini generateContent roles](https://aistudio.google.com/api-reference/generate-content/generate-content) and [model limits](https://aistudio.google.com/docs/models/gemini-3.5-flash-lite).
- [Groq model context/output limits](https://console.groq.com/docs/models) and [text messages](https://console.groq.com/docs/text-chat).
- [Prompt hierarchy](prompt-engineering.md), [API limits](../api/chat.md). Provider references checked 2026-12-15.
