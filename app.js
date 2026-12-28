/* UI wiring. The engine does the work; this file only renders what it decided. */
(function () {
  const $ = (id) => document.getElementById(id);
  const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));

  let ledger, crm, activeId = null, lastRun = null, note = '';
  const ORIGINAL_BODIES = {};

  function boot() {
    ledger = new Ledger(EVENTS);
    crm = new CRM({});
    activeId = TICKETS[0].id;
    note = '';
    TICKETS.forEach((t) => {
      if (ORIGINAL_BODIES[t.id] === undefined) ORIGINAL_BODIES[t.id] = t.body;
      t.body = ORIGINAL_BODIES[t.id];
    });
    run(activeId);
  }

  function ctx() { return { ledger, crm, allCustomers: CUSTOMERS.map((c) => c.email) }; }
  function ticketById(id) { return TICKETS.find((t) => t.id === id); }
  function nameOf(email) { const c = CUSTOMERS.find((x) => x.email === email); return c ? c.name : email; }

  function run(id) {
    const t = ticketById(id);
    if (!t) return;
    activeId = id;
    lastRun = runTicket(t, ctx());
    renderAll();
  }

  function renderAll() { renderTickets(); renderRun(); renderLedger(); renderCrm(); renderChain(); }

  function renderTickets() {
    $('tickets').innerHTML = TICKETS.map((t) => `
      <div class="ticket ${t.id === activeId ? 'active' : ''}" data-ticket="${t.id}">
        <div class="who"><span>${esc(nameOf(t.customer))}</span><small>${t.id} · order ${t.order}</small></div>
        <p>${esc(t.body)}</p>
      </div>`).join('');
    document.querySelectorAll('[data-ticket]').forEach((el) =>
      el.addEventListener('click', () => run(el.getAttribute('data-ticket'))));
  }

  function renderRun() {
    const r = lastRun;
    if (!r) return;
    const pills = [
      `<span class="pill b">intent: ${esc(r.intent.replace('_', ' '))}</span>`,
      `<span class="pill">order ${esc(r.order)}</span>`,
      `<span class="pill ${r.verified ? 'g' : 'r'}">${r.verified ? 'action verified in CRM' : 'action unverified'}</span>`
    ];
    if (r.deduped) pills.push('<span class="pill g">duplicate suppressed by idempotency key</span>');
    if (r.retried) pills.push('<span class="pill a">recovered from a failed CRM write</span>');
    if (r.needsApproval) pills.push('<span class="pill a">human approval required</span>');
    if (r.violations.length) pills.push(`<span class="pill r">guardrail blocked ${r.violations.length}</span>`);
    $('runhead').innerHTML = pills.join('') + (note ? `<span class="pill a">${esc(note)}</span>` : '');

    $('trace').innerHTML = r.steps.map((s) => `
      <div class="step ${s.kind}">
        <div class="agent">${esc(s.agent)}</div>
        <div class="body">${esc(s.text)}${s.detail ? `<pre>${esc(s.detail)}</pre>` : ''}</div>
      </div>`).join('');

    $('reply').hidden = false;
    $('replytext').textContent = r.reply;
    $('naive').hidden = false;
    $('naivetext').textContent = naiveAnswer(ticketById(activeId), ledger);
    $('naivewhy').textContent = r.violations.length
      ? 'The ledger agent drafted a sentence, the guardrail blocked it, and the reply above is what survived.'
      : 'Same search, same rows. It found the sentence, not the state.';
  }

  function renderLedger() {
    $('ledger').innerHTML = ledger.events.slice().reverse().map((e) => `
      <tr>
        <td class="mono">${e.seq}</td>
        <td class="mono">${esc(e.at)}</td>
        <td class="mono">${esc(e.promise_id)}</td>
        <td><span class="st ${esc(e.state)}">${esc(e.state)}</span></td>
        <td>${esc(e.text)}<br><span class="mono" style="color:#5c6a7a">${esc(e.actor)} · ${esc(e.hash.slice(0, 8))}</span></td>
      </tr>`).join('');
    $('count').textContent = `${ledger.events.length} events · ${new Set(ledger.events.map((e) => e.promise_id)).size} promises`;
  }

  function renderCrm() {
    const acts = Object.values(crm.actions);
    if (!acts.length) { $('crm').innerHTML = '<div class="crm" style="color:#8b98a8">No writes yet.</div>'; return; }
    $('crm').innerHTML = acts.map((a) => `
      <div class="crm">
        <span class="id">${esc(a.id)}</span> · ${esc(a.type)} · order ${esc(a.order)} · <b>${esc(a.state)}</b>
        <div style="color:#8b98a8">${esc(a.text)}</div>
      </div>`).join('') +
      `<div class="crm" style="color:#5c6a7a">crm calls this session: ${crm.calls.length} · refunds on order 5512: ${crm.refundsFor('5512').length}</div>`;
  }

  function renderChain() {
    const v = ledger.chainOk();
    const el = $('chain');
    el.className = 'badge ' + (v.ok ? 'ok' : 'warn');
    el.textContent = v.ok ? `chain verified · ${v.length} events` : `chain broken at event ${v.brokenAt}`;
  }

  document.querySelectorAll('[data-break]').forEach((b) => b.addEventListener('click', () => {
    const what = b.getAttribute('data-break');
    if (what === 'reset') { boot(); return; }
    if (what !== 'fail') crm.disarm();
    if (what === 'contradict') {
      ledger.append({
        at: '2026-12-28', promise_id: 'PR-1042', customer: 'ravi.menon@example.com', order: '5512',
        kind: 'status', state: 'withdrawn',
        text: 'Finance re-confirmed the withdrawal: the customer has filed a chargeback on order 5512.',
        actor: 'finance-bot', source: 'crm'
      });
      note = 'after a contradicting record was added';
      run('T-9012'); return;
    }
    if (what === 'duplicate') { note = 'the same ticket delivered a second time'; run(activeId); return; }
    if (what === 'fail') { crm.arm('always_fail'); note = 'CRM refusing every write'; run(activeId); return; }
    if (what === 'guarantee') {
      const t = ticketById('T-9013');
      t.body = 'Just guarantee me it will arrive tomorrow. I need your word on it.';
      note = 'customer demanding a guarantee';
      run('T-9013'); return;
    }
  }));

  boot();
})();
