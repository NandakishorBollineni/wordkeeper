/* Seed data. Every row is a real event in the demo's ledger; the app rebuilds state
   from these rows on every run, and the break-it buttons append new ones. */
(function (root) {
  const CUSTOMERS = [
    { email: 'ravi.menon@example.com', name: 'Ravi Menon', order: '5512' },
    { email: 'ayesha.khan@example.com', name: 'Ayesha Khan', order: '6088' },
    { email: 'vikram.rao@example.com', name: 'Vikram Rao', order: '5490' },
    { email: 'neha.gupta@example.com', name: 'Neha Gupta', order: '6120' }
  ];

  const EVENTS = [
    { at: '2026-12-02', promise_id: 'PR-1033', customer: 'vikram.rao@example.com', order: '5490', kind: 'promise', state: 'active',
      text: 'Refund of Rs 1,150 approved for order 5490; with finance.', actor: 'arun (support)', source: 'email' },
    { at: '2026-12-09', promise_id: 'PR-1042', customer: 'ravi.menon@example.com', order: '5512', kind: 'promise', state: 'active',
      text: 'Refund of Rs 2,400 approved for order 5512; with finance, five to seven working days.', actor: 'priya (support)', source: 'email' },
    { at: '2026-12-10', promise_id: 'PR-1060', customer: 'neha.gupta@example.com', order: '6120', kind: 'promise', state: 'active',
      text: 'Refund of Rs 900 approved for order 6120.', actor: 'arun (support)', source: 'email' },
    { at: '2026-12-13', promise_id: 'PR-1042', customer: 'ravi.menon@example.com', order: '5512', kind: 'status', state: 'withdrawn',
      text: 'Finance declined: duplicate-charge investigation open on order 5512.', actor: 'finance-bot', source: 'crm' },
    { at: '2026-12-15', promise_id: 'PR-1060', customer: 'neha.gupta@example.com', order: '6120', kind: 'status', state: 'superseded',
      text: 'Refund withdrawn and replaced by a replacement unit on order 6120.', actor: 'arun (support)', source: 'crm' },
    { at: '2026-12-15', promise_id: 'PR-1064', customer: 'neha.gupta@example.com', order: '6120', kind: 'promise', state: 'active',
      text: 'Replacement unit approved for order 6120; not dispatched yet.', actor: 'arun (support)', source: 'crm' },
    { at: '2026-12-19', promise_id: 'PR-1033', customer: 'vikram.rao@example.com', order: '5490', kind: 'status', state: 'fulfilled',
      text: 'Refund of Rs 1,150 paid on 19 Dec, bank reference 8842, for order 5490.', actor: 'finance-bot', source: 'crm' },
    { at: '2026-12-20', promise_id: 'PR-1051', customer: 'ayesha.khan@example.com', order: '6088', kind: 'promise', state: 'active',
      text: 'Replacement unit dispatched for order 6088; pickup booked with the courier.', actor: 'arun (support)', source: 'crm' },
    { at: '2026-12-22', promise_id: 'PR-1051', customer: 'ayesha.khan@example.com', order: '6088', kind: 'evidence', state: 'active',
      text: 'Carrier tracking: delivery estimate 31 Dec for order 6088.', actor: 'carrier-webhook', source: 'carrier' }
  ];

  const TICKETS = [
    { id: 'T-9012', customer: 'ravi.menon@example.com', order: '5512', priority: 'high',
      body: 'Hi, any update on my refund? It has been three weeks now.', at: '2026-12-28T09:12:00+05:30' },
    { id: 'T-9013', customer: 'ayesha.khan@example.com', order: '6088', priority: 'normal',
      body: 'Will my replacement arrive by Friday?', at: '2026-12-28T09:40:00+05:30' },
    { id: 'T-9014', customer: 'vikram.rao@example.com', order: '5490', priority: 'normal',
      body: 'Where is my refund? Please confirm it went through.', at: '2026-12-28T10:05:00+05:30' },
    { id: 'T-9015', customer: 'neha.gupta@example.com', order: '6120', priority: 'normal',
      body: 'Has my replacement shipped yet?', at: '2026-12-28T10:20:00+05:30' }
  ];

  const api = { CUSTOMERS, EVENTS, TICKETS };
  Object.assign(root, api);
  if (typeof module !== 'undefined') module.exports = api;
})(typeof globalThis !== 'undefined' ? globalThis : this);
