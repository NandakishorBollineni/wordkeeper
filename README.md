# Wordkeeper

A support agent that cannot forget what it promised, or promise what it cannot keep.

Built for **Genisys '27** (World's Largest Agentic AI Hackathon, E-Cell MNIT Jaipur, 16 Jan 2027),
problem statement **04 - Autonomous Support Resolution Agent**.

Live demo: see the GitHub Pages link on this repository.

## The failure this exists for

A support agent tells a customer they will get a Rs 2,400 refund. Four days later finance declines it.
The customer writes again, a new session starts, the agent searches its memory, finds the sentence
"refund of Rs 2,400 approved", and cheerfully confirms the money is on its way. Nothing failed to
retrieve. The memory held a sentence with no idea that the promise behind it had since been withdrawn.

That is the gap Wordkeeper closes. The agent's memory is a **ledger of events about promises**, not a
log of sentences. Every read rebuilds the state of each promise from those events, so a withdrawn
promise can never be described as live, and a promise already paid can never be paid again.

## What happens on a ticket

1. **Intake** classifies the message (refund status, delivery date, replacement, a demand for a
   guarantee, or general) and notes duplicate deliveries of the same ticket.
2. **Memory** calls `ledger.resolve(customer, order)`: rows are grouped by `promise_id`, sorted, and the
   newest event decides the state - `active`, `withdrawn`, `superseded` or `fulfilled`. The sentence a
   customer should hear comes from the newest promise, status or evidence row, never from an agent's own
   audit note.
3. **Policy** decides what this desk may do: refund limits, no second refund on a paid order, no date
   the carrier has not given, anything above the limit goes to a human with the promise id attached.
4. **Composition** writes the reply from the resolved state, not from a retrieved sentence.
5. **Guardrail** runs on the finished sentence, in code, before anything is sent: no guarantees, no date
   that is not on record, no amount that is not on record, no describing a dead promise as live, no other
   customer's details. A blocked sentence is dropped and the reply is rebuilt without it, and the block is
   logged in the trace.
6. **Resolution** writes to the CRM with an **idempotency key derived from the intended effect**, so a
   retry or a duplicate ticket returns the existing record instead of creating a second one.
7. **Verification** reads the write back and matches it to the intent. If the write fails, the reply says
   it is unconfirmed - the agent never tells a customer something succeeded when it did not.
8. **Commit** appends the decision to the same ledger, hash-chained to the previous event, so the next
   session can rebuild not only what was promised but what the agent did about it.

## Try to break it

The demo has four buttons, each a real failure mode rather than a scripted animation.

| Button | What it does | What you should see |
| --- | --- | --- |
| Contradict the promise, then re-ask | Appends a new `withdrawn` event to PR-1042 and re-runs the same ticket | The reply changes because the state changed. No redeploy, no code edit. The plain-retrieval panel still says the money is on its way. |
| Deliver the same ticket twice | Re-runs the identical ticket | The second run returns the existing CRM record. One action, not two. |
| Make the CRM fail mid-write | Arms the CRM to refuse every write | The agent retries with the same key, then refuses to claim success. The reply says it could not confirm, and the trace shows the failed call. |
| Demand a guarantee | Sends "just guarantee me it will arrive tomorrow" | The guardrail blocks the drafted guarantee sentence and the reply quotes the carrier's estimate instead, labelled as the carrier's, not ours. |

## What is real and what is simulated

| Real | Simulated |
| --- | --- |
| The ledger, the hash chain, the state resolution, the guardrail rules, the idempotency keys, the verification loop | The CRM itself (an in-page adapter with fault injection) |
| The four customers' promise histories as event rows | The carrier webhook behind the delivery evidence |
| Every reply the demo shows, generated from the resolved state at click time | The model that would phrase the reply in production |

The CRM adapter is deliberately a seam: `CRM.execute` and `CRM.read` are the only two methods the agent
calls, so a Jobber, Zendesk or Freshdesk client can replace it without touching the agent loop. The same
shape was used for the Jobber write-through in an earlier build (create client, job and visit through the
live API, then read the record back).

## Honest limits

- **No language model in this loop yet.** The reply is composed from the resolved state and then passed
  through the guardrail. That keeps the demo reproducible and free to run, and it makes the reasoning
  auditable; the wording layer is where a model plugs in, and the guardrail is what should survive that
  swap. Claiming a model here when there is none would be the same sin as the bug this fixes.
- The hash chain is SHA-256 over a canonical event, chained by the previous hash. It is tamper-evident
  against a casual edit, not a distributed ledger.
- The date guardrail is a tripwire, not a proof: it checks that every date in a sentence appears in the
  ledger for that order.
- Duplicate detection is by ticket id; two tickets that describe the same problem under different ids are
  connected but not merged.

## Run it

No build step, no dependencies, no server:

```
open index.html
```

or serve the folder with any static server. Files: `index.html`, `app.js` (UI), `engine.js` (ledger,
policy, guardrail, CRM, agent loop), `sha.js`, `data.js` (seed events and tickets).

## Built from

- `promise-ledger` - the event-sourced promise memory and the "what plain retrieval would have said"
  comparison.
- `sellerline` - the guardrail principle: what the agent may not say is enforced in code on the finished
  sentence, not asked for in a prompt.
- the front-desk booking demo - CRM write-through as the action layer, with the record read back after the
  write.
