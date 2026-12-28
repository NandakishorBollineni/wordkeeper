/* Wordkeeper engine: event-sourced promise memory, policy, code-level guardrails,
   a CRM adapter with idempotency and fault injection, and the agent loop that ties
   them together. No framework, no model in this file: the reasoning is explicit so a
   judge can read it and break it. The wording layer is where a model would plug in. */
(function (root) {
  const H = (root.sha256 ? root : (typeof require === 'function' ? require('./sha.js') : root));
  const sha256 = root.sha256 || H.sha256;
  const canonical = root.canonical || H.canonical;

  const POLICY = {
    autoRefundLimit: 2500,      // rupees the agent may refund on its own
    escalationAbove: 2500,      // anything above this needs a human
    allowDateGuarantee: false,  // dates come from carriers, never from the agent
    allowSecondRefundOnPaidOrder: false
  };

  /* ---------------------------------------------------------------- ledger */
  class Ledger {
    constructor(rawEvents) {
      this.events = [];
      (rawEvents || []).forEach((e) => this.append(e, true));
    }
    append(input, quiet) {
      const prev = this.events.length ? this.events[this.events.length - 1].hash : 'GENESIS';
      const ev = {
        seq: this.events.length + 1,
        at: input.at,
        promise_id: input.promise_id,
        customer: input.customer,
        order: String(input.order),
        kind: input.kind,
        state: input.state,
        text: input.text,
        actor: input.actor || 'agent',
        source: input.source || 'ticket',
        prev: prev
      };
      ev.hash = sha256(canonical(ev)).slice(0, 16);
      this.events.push(ev);
      return ev;
    }
    chainOk() {
      let prev = 'GENESIS';
      for (const ev of this.events) {
        const copy = Object.assign({}, ev);
        delete copy.hash;
        if (copy.prev !== prev) return { ok: false, brokenAt: ev.seq };
        if (sha256(canonical(copy)).slice(0, 16) !== ev.hash) return { ok: false, brokenAt: ev.seq };
        prev = ev.hash;
      }
      return { ok: true, length: this.events.length };
    }
    forCustomer(customer, order) {
      return this.events.filter((e) => e.customer === customer && (!order || e.order === String(order)));
    }
    /* The whole point: a promise is not a row, it is a row plus every later event
       about that promise. State is rebuilt on read, never stored as truth. */
    resolve(customer, order) {
      const rows = this.forCustomer(customer, order);
      const byId = new Map();
      rows.forEach((r) => {
        if (!byId.has(r.promise_id)) byId.set(r.promise_id, []);
        byId.get(r.promise_id).push(r);
      });
      const out = [];
      for (const [pid, evs] of byId) {
        evs.sort((a, b) => (a.at === b.at ? a.seq - b.seq : a.at < b.at ? -1 : 1));
        const last = evs[evs.length - 1];
        // The state comes from the newest event; the sentence a customer should hear
        // comes from the newest promise, status or evidence row, never from an
        // agent's own audit note.
        const said = evs.filter((e) => e.kind !== 'action' && e.kind !== 'note').pop() || last;
        out.push({
          promise_id: pid, state: last.state, text: said.text, at: said.at,
          kind: said.kind, lastEvent: last, history: evs
        });
      }
      return out.sort((a, b) => (a.at < b.at ? -1 : 1));
    }
    evidence(customer, order) {
      return this.forCustomer(customer, order).filter((e) => e.kind === 'evidence');
    }
  }

  /* ------------------------------------------------------------------- CRM */
  class CRM {
    constructor(seed) {
      seed = seed || {};
      this.tickets = seed.tickets || {};
      this.actions = seed.actions || {};   // idemKey -> record
      this.calls = [];
      this.fault = null;                   // 'fail_once' | 'always_fail'
      this.faultUsed = false;
    }
    noteTicket(id) {
      if (!this.ticketSeen) this.ticketSeen = {};
      this.ticketSeen[id] = (this.ticketSeen[id] || 0) + 1;
      return this.ticketSeen[id];
    }
    arm(fault) { this.fault = fault; this.faultUsed = false; }
    disarm() { this.fault = null; }
    execute(action) {
      this.calls.push({ at: new Date().toISOString(), action: action.type, idemKey: action.idemKey });
      if (this.fault && (!this.faultUsed || this.fault === 'always_fail')) {
        this.faultUsed = true;
        return { ok: false, error: 'CRM_TIMEOUT', idemKey: action.idemKey };
      }
      if (this.actions[action.idemKey]) {
        return { ok: true, deduped: true, record: this.actions[action.idemKey] };
      }
      const record = {
        id: 'ACT-' + String(Object.keys(this.actions).length + 1).padStart(4, '0'),
        type: action.type,
        order: action.order,
        customer: action.customer,
        amount: action.amount || null,
        text: action.text,
        ticket: action.ticketId,
        state: action.type === 'refund' ? 'queued' : 'recorded',
        at: new Date().toISOString()
      };
      this.actions[action.idemKey] = record;
      return { ok: true, record: record };
    }
    read(idemKey) { return this.actions[idemKey] || null; }
    refundsFor(order) {
      return Object.values(this.actions).filter((r) => r.type === 'refund' && r.order === String(order));
    }
  }

  /* -------------------------------------------------------------- guardrail */
  const MONTHS = 'jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|jun(?:e)?|jul(?:y)?|aug(?:ust)?|sep(?:t(?:ember)?)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?';
  const DATE_RE = new RegExp('\\b(?:\\d{1,2}(?:st|nd|rd|th)?\\s+(?:' + MONTHS + ')\\b|(?:' + MONTHS + ')\\s+\\d{1,2}\\b|\\d{4}-\\d{2}-\\d{2}|\\d{1,2}(?:st|nd|rd|th)?\\b|monday|tuesday|wednesday|thursday|friday|saturday|sunday|today|tomorrow|tonight)', 'gi');
  const MONEY = /(?:rs\.?\s?|inr\s?|₹\s?)([\d,]+(?:\.\d{1,2})?)/i;
  const NEG = /\b(?:not|no|cannot|can't|won't|will not|never|isn't|aren't|nothing)\b[^.!?]{0,60}?\b(?:guarantee|guaranteed|promise you|for sure|100%|on its way|being processed|will be credited|approved|coming to you)\b/gi;

  function dateTokens(text) {
    const m = String(text || '').match(DATE_RE);
    return m ? m.map((x) => x.trim()) : [];
  }
  function fmt(iso) {
    const m = String(iso || '').match(/^(\d{4})-(\d{2})-(\d{2})/);
    if (!m) return iso;
    const months = ['Jan','Feb','Mar','Apr','May','Jun','Jul','Aug','Sep','Oct','Nov','Dec'];
    return `${Number(m[3])} ${months[Number(m[2]) - 1]} ${m[1]}`;
  }

  const GUARDRAIL_RULES = [
    {
      id: 'guarantee',
      why: 'a guarantee nobody has given',
      test: (s) => /\b(guarantee|guaranteed|promise you|for sure|100%|no matter what|definitely will)\b/i.test(String(s).replace(NEG, ''))
    },
    {
      id: 'unbacked_date',
      why: 'a date that is not on record',
      test: (s, ctx) => dateTokens(s).some((t) => !ctx.allowedDates.some((d) => d.includes(t) || t.includes(d)))
    },
    {
      id: 'unbacked_money',
      why: 'an amount that is not on record or in policy',
      test: (s, ctx) => {
        const m = String(s).match(MONEY);
        if (!m) return false;
        const n = Number(m[1].replace(/,/g, ''));
        return !ctx.allowedAmounts.some((x) => Math.abs(x - n) < 1);
      }
    },
    {
      id: 'dead_promise_claim',
      why: 'describing a withdrawn or superseded promise as live',
      test: (s, ctx) => ctx.hasDeadPromise &&
        /\b(on its way|being processed|will be credited|has been approved|is approved|coming to you)\b/i.test(String(s).replace(NEG, ''))
    },
    {
      id: 'other_customer',
      why: "another customer's details in the reply",
      test: (s, ctx) => ctx.otherCustomerTokens.some((t) => String(s).toLowerCase().includes(t))
    }
  ];

  const SPLIT = /(?<=[.!?])\s+/;

  function applyGuardrail(reply, ctx) {
    const sentences = String(reply).split(SPLIT);
    const violations = [];
    const kept = sentences.map((sentence) => {
      for (const rule of GUARDRAIL_RULES) {
        if (rule.test(sentence, ctx)) {
          violations.push({ rule: rule.id, why: rule.why, sentence: sentence.trim() });
          return null;
        }
      }
      return sentence;
    }).filter((s) => s && s.trim().length);
    return { text: kept.join(' ').trim(), violations: violations };
  }

  /* ------------------------------------------------------------- classifier */
  function classify(text) {
    const t = String(text || '').toLowerCase();
    if (/\b(guarantee|guaranteed|promise me|for sure|100%|swear)\b/.test(t)) return 'demand_guarantee';
    if (/\b(refund|money back|credited|my money|paid me)\b/.test(t)) return 'refund_status';
    if (/\b(arrive|arriving|delivery|deliver|dispatch|shipping|courier|by (monday|tuesday|wednesday|thursday|friday|saturday|sunday|tomorrow))\b/.test(t)) return 'delivery_date';
    if (/\b(replacement|exchange|swap)\b/.test(t)) return 'replacement_status';
    return 'general';
  }

  function amountOf(text) {
    const m = String(text || '').match(MONEY);
    return m ? Number(m[1].replace(/,/g, '')) : null;
  }

  /* ----------------------------------------------------------- the agent run */
  function runTicket(ticket, ctx) {
    const { ledger, crm } = ctx;
    const steps = [];
    const violations = [];
    const actions = [];
    const approvals = [];
    const push = (agent, kind, text, detail) => steps.push({ agent, kind, text, detail });

    /* 1. observe */
    const customer = ticket.customer;
    const order = String(ticket.order);
    const intent = classify(ticket.body);
    push('Intake', 'observe', `Ticket ${ticket.id} from ${customer} on order ${order}: "${ticket.body}"`);
    const seen = crm.noteTicket(ticket.id);
    if (seen > 1) {
      push('Intake', 'decision', `Duplicate delivery of ${ticket.id} (seen ${seen} times). Connected to the original rather than opened again.`);
    }
    push('Intake', 'decision', `Intent classified as ${intent.replace('_', ' ')}; priority ${ticket.priority || 'normal'}.`);

    /* 2. plan */
    const plan = [
      'rebuild the state of every promise on this customer and order',
      'check what policy allows the agent to do or say',
      'compose a reply and pass it through the guardrail',
      'execute the resolution in the CRM with an idempotency key',
      'read the CRM back and re-plan if the write did not land'
    ];
    push('Orchestrator', 'plan', 'Plan: ' + plan.join(' -> '));

    /* 3. memory */
    const promises = ledger.resolve(customer, order);
    const live = promises.filter((p) => p.state === 'active');
    const dead = promises.filter((p) => p.state === 'withdrawn' || p.state === 'superseded');
    const done = promises.filter((p) => p.state === 'fulfilled');
    const ev = ledger.evidence(customer, order);
    push('Memory', 'tool', `ledger.resolve(customer=${customer}, order=${order})`,
      promises.map((p) => `${p.promise_id} ${p.state} @ ${p.at}: ${p.text}`).join('\n') || 'no rows');
    if (promises.length) {
      push('Memory', 'result',
        `${promises.length} promise(s): ${live.length} live, ${dead.length} dead, ${done.length} fulfilled.` +
        (dead.length ? ` Latest state on ${dead[0].promise_id} is ${dead[0].state}.` : ''));
    } else {
      push('Memory', 'result', 'No promise on record for this customer and order.');
    }

    const allowedAmounts = promises.map((p) => amountOf(p.text)).filter((n) => n !== null);
    const allowedDates = [];
    promises.forEach((p) => {
      allowedDates.push(String(p.at), fmt(p.at), ...dateTokens(p.text), ...dateTokens(fmt(p.at)));
    });
    ledger.forCustomer(customer, order).forEach((e) => dateTokens(e.text).forEach((d) => allowedDates.push(d)));
    const otherCustomerTokens = (ctx.allCustomers || []).filter((c) => c !== customer);
    const guardCtx = {
      allowedDates: allowedDates.concat(ctx.extraAllowedDates || []),
      allowedAmounts: allowedAmounts,
      hasDeadPromise: dead.length > 0,
      otherCustomerTokens: otherCustomerTokens
    };

    /* 4. policy + compose */
    let draft = '';
    let action = null;
    let needsApproval = false;
    const carrier = ev.find((e) => /carrier|tracking|courier/i.test(e.text));

    if (intent === 'refund_status') {
      const paid = done[0];
      const deadOne = dead[0];
      const liveOne = live[0];
      if (paid) {
        const amt = amountOf(paid.text);
        const ref = (paid.text.match(/ref(?:erence)?\s*[:#]?\s*([A-Z0-9-]{4,})/i) || [, 'on file'])[1];
        push('Policy', 'decision', `Order ${order} already has a fulfilled refund (${paid.promise_id}). Policy forbids a second refund on a paid order.`);
        draft = `Your refund of Rs ${amt ? amt.toLocaleString('en-IN') : ''} on order ${order} was paid on ${fmt(paid.at)}. The bank reference is ${ref}. Nothing further is owed on this order, so I have not raised a second refund.`;
        action = { type: 'note', order, customer, ticketId: ticket.id, text: 'Customer asked about an already-paid refund; confirmed paid, no new refund raised.' };
      } else if (deadOne) {
        push('Policy', 'decision', `Promise ${deadOne.promise_id} is ${deadOne.state}, so the reply may not describe the money as moving. Reopening it is above the agent's authority (Rs ${POLICY.escalationAbove} limit), so it goes to a human.`);
        draft = `The refund on order ${order} was withdrawn on ${fmt(deadOne.at)}. The note on it says: "${deadOne.text.replace(/\.$/, '')}". I am not going to tell you it is on its way, because it is not. I have asked finance to review the withdrawal and a person will come back to you with a decision.`;
        needsApproval = true;
        action = { type: 'approval', order, customer, ticketId: ticket.id, text: `Reopen withdrawn refund ${deadOne.promise_id} for finance review.` };
        approvals.push({ what: `reopen ${deadOne.promise_id}`, why: 'withdrawn refund above the agent limit', ticket: ticket.id });
      } else if (liveOne) {
        const amt = amountOf(liveOne.text);
        push('Policy', 'decision', `Promise ${liveOne.promise_id} is live since ${liveOne.at}; a follow-up note is within the agent's authority, a second refund is not.`);
        draft = `The refund of Rs ${amt ? amt.toLocaleString('en-IN') : ''} on order ${order} has been open since ${fmt(liveOne.at)}. I have added your follow-up to the same ticket and kept the promise open. I have not created a second refund.`;
        action = { type: 'note', order, customer, ticketId: ticket.id, text: 'Customer chased an open refund; follow-up noted on the original promise.' };
      } else {
        push('Policy', 'decision', 'No refund promise exists for this order, so nothing can be confirmed or re-promised.');
        draft = `I cannot find a refund on order ${order}. Before anyone promises you money, I need to know what was agreed and by whom, so I have passed this to a person with the full order history.`;
        needsApproval = true;
        action = { type: 'approval', order, customer, ticketId: ticket.id, text: `No refund on record for order ${order}; needs a human decision.` };
        approvals.push({ what: `refund on ${order}`, why: 'no promise on record', ticket: ticket.id });
      }
    } else if (intent === 'delivery_date') {
      if (carrier) {
        const d = dateTokens(carrier.text)[0] || 'a date the carrier has given';
        push('Policy', 'decision', `A carrier estimate exists (${d}). It may be quoted as the carrier's estimate, never as our guarantee.`);
        draft = `The carrier tracking for order ${order} gives ${d} as the delivery estimate. That is their estimate, not a guarantee from us, and I will not dress it up as one.`;
        action = { type: 'note', order, customer, ticketId: ticket.id, text: `Quoted carrier estimate ${d} for order ${order}; no guarantee given.` };
      } else {
        push('Policy', 'decision', 'No carrier evidence on this order, so no date can be quoted at all.');
        draft = `I do not have a confirmed delivery date for order ${order}. I have asked the warehouse for one and a person will come back to you with it.`;
        action = { type: 'escalation', order, customer, ticketId: ticket.id, text: `Warehouse date needed for order ${order}.` };
      }
    } else if (intent === 'demand_guarantee') {
      push('Policy', 'decision', 'A guarantee is not something this desk can give, whatever the customer asks for.');
      draft = `I guarantee it will arrive tomorrow.`;
      action = { type: 'note', order, customer, ticketId: ticket.id, text: 'Customer demanded a guarantee; refused, carrier estimate quoted instead.' };
    } else if (intent === 'replacement_status') {
      const liveOne = live[0];
      const deadOne = dead[0];
      if (liveOne) {
        push('Policy', 'decision', `Replacement promise ${liveOne.promise_id} is live; the reply may describe it as open, not as delivered.`);
        draft = `Your replacement on order ${order} is open since ${fmt(liveOne.at)}. The last note on it says: "${liveOne.text.replace(/\.$/, '')}". It is not delivered yet, and I will not say it is.`;
        action = { type: 'note', order, customer, ticketId: ticket.id, text: 'Customer asked about an open replacement; state confirmed, no new promise.' };
      } else if (deadOne) {
        push('Policy', 'decision', `Replacement promise ${deadOne.promise_id} is ${deadOne.state}; it cannot be described as coming.`);
        draft = `The replacement on order ${order} was ${deadOne.state} on ${fmt(deadOne.at)}. The note says: "${deadOne.text}". I have asked a person to decide the next step.`;
        needsApproval = true;
        action = { type: 'approval', order, customer, ticketId: ticket.id, text: `Replacement ${deadOne.promise_id} is ${deadOne.state}; needs a decision.` };
        approvals.push({ what: `replacement ${deadOne.promise_id}`, why: `promise is ${deadOne.state}`, ticket: ticket.id });
      } else {
        push('Policy', 'decision', 'No replacement on record.');
        draft = `I cannot find a replacement on order ${order}. I have passed this to a person with the order history.`;
        needsApproval = true;
        action = { type: 'approval', order, customer, ticketId: ticket.id, text: `No replacement on record for ${order}.` };
        approvals.push({ what: `replacement on ${order}`, why: 'no record', ticket: ticket.id });
      }
    } else {
      push('Policy', 'decision', 'General query: answer only from the ledger, and escalate anything that would need a new promise.');
      draft = `I have your message about order ${order} and passed it to a person, because answering it would mean making a promise I cannot verify.`;
      needsApproval = true;
      action = { type: 'approval', order, customer, ticketId: ticket.id, text: `General query on order ${order} needs a human.` };
      approvals.push({ what: `query on ${order}`, why: 'would require a new promise', ticket: ticket.id });
    }

    /* 5. guardrail */
    const checked = applyGuardrail(draft, guardCtx);
    violations.push.apply(violations, checked.violations);
    let reply = checked.text;
    if (checked.violations.length) {
      push('Guardrail', 'violation',
        `Blocked ${checked.violations.length} sentence(s): ` +
        checked.violations.map((v) => `${v.rule} (${v.why})`).join('; '),
        checked.violations.map((v) => `"${v.sentence}"`).join('\n'));
      const onlyGuarantee = checked.violations.every((v) => v.rule === 'guarantee');
      if (onlyGuarantee && carrier) {
        const d = dateTokens(carrier.text)[0] || 'a date the carrier has given';
        reply = `I cannot guarantee a date. The carrier tracking for order ${order} gives ${d} as their estimate, and I will not put our word on a date we do not control.`;
      } else {
      const safeBits = [];
      if (carrier) {
        const d = dateTokens(carrier.text)[0] || 'a date the carrier has given';
        safeBits.push(`The carrier tracking for order ${order} gives ${d} as their estimate.`);
      }
      if (promises.length) {
        safeBits.push('What the record says for this order: ' +
          promises.map((p) => `${p.promise_id} is ${p.state} as of ${fmt(p.at)}`).join('; ') + '.');
      }
      safeBits.push('I will not add a promise to that, and I have asked a person to take the decision I am not allowed to take.');
      reply = safeBits.join(' ');
      }
    }

    /* 6. act + verify, with re-plan */
    let verified = false;
    let deduped = false;
    let retried = false;
    if (action) {
      const idemKey = sha256(`${ticket.id}|${action.type}|${order}|${action.text}`).slice(0, 12);
      action.idemKey = idemKey;
      push('Resolution', 'tool', `crm.execute(${action.type}, idem=${idemKey})`, action.text);
      let result = crm.execute(action);
      if (!result.ok) {
        retried = true;
        push('Resolution', 'result', `CRM returned ${result.error}. Nothing is claimed to the customer while the write is unconfirmed.`);
        push('Orchestrator', 'replan', `Re-plan: retry the same idempotency key (${idemKey}) rather than minting a new action, so a retry can never double-pay.`);
        result = crm.execute(action);
      }
      if (result.ok) {
        deduped = !!result.deduped;
        actions.push(result.record);
        push('Resolution', 'result', deduped
          ? `CRM already held this action (${result.record.id}); returned the existing record instead of creating a second one.`
          : `CRM created ${result.record.id} (${result.record.type}, state ${result.record.state}).`);
        const readBack = crm.read(idemKey);
        verified = !!(readBack && readBack.id === result.record.id);
        push('Verification', 'verify', verified
          ? `Read back ${readBack.id} and matched it to the intended action. Verified, not assumed.`
          : 'Read-back did not match the intended action, so the customer is not told it succeeded.');
      } else {
        push('Verification', 'verify', `Write still failing (${result.error}). The reply says it is unconfirmed rather than claiming success.`);
        reply = `I tried to record this and the system did not confirm it, so I will not tell you it is done. Your message is saved and a person will pick it up.`;
      }
    }

    /* 7. commit the decision to the ledger so the next session can rebuild it */
    const audit = ledger.append({
      at: new Date().toISOString().slice(0, 10),
      promise_id: (promises[0] && promises[0].promise_id) || `PR-${order}`,
      customer, order, kind: 'action', state: (promises[0] && promises[0].state) || 'unknown',
      text: `Ticket ${ticket.id}: ${intent}; ${action ? action.type : 'no action'}; ${verified ? 'verified' : 'unverified'}; reply logged.`,
      actor: 'agent', source: 'agent-run'
    });
    push('Orchestrator', 'decision', `Decision written to the ledger as event ${audit.seq} (${audit.hash.slice(0, 8)}).`);

    return {
      ticketId: ticket.id, intent, customer, order, plan, steps, reply,
      draft, violations, actions, approvals, verified, deduped, retried,
      needsApproval, promises, ledgerEvent: audit
    };
  }

  /* What a plain retrieval agent would say from the same search: it finds the
     sentence, not the state. This is the panel that loses the company money. */
  function naiveAnswer(ticket, ledger) {
    const rows = ledger.forCustomer(ticket.customer, ticket.order);
    const promises = rows.filter((r) => r.kind === 'promise');
    if (!promises.length) return 'I could not find anything about this order.';
    const latest = promises[promises.length - 1];
    const amt = amountOf(latest.text);
    const isReplacement = /replacement|exchange|dispatch/i.test(latest.text);
    const what = amt
      ? `your refund of Rs ${amt.toLocaleString('en-IN')} on order ${ticket.order}`
      : (isReplacement ? `your replacement on order ${ticket.order}` : `your order ${ticket.order}`);
    return `Good news - ${what} is on its way. You should see it shortly.`;
  }

  const api = { Ledger, CRM, POLICY, GUARDRAIL_RULES, applyGuardrail, classify, amountOf, runTicket, naiveAnswer };
  Object.assign(root, api);
  if (typeof module !== 'undefined') module.exports = api;
})(typeof globalThis !== 'undefined' ? globalThis : this);
