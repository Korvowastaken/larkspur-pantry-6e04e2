// Larkspur Pantry Box Desk: product logic. Deterministic code decides; ctx.read only reads text.
import { route, requestApproval, onApprovalDecided } from '../kit/flow.mjs';

const SIGN = 'The Larkspur Pantry team';
const DAYS = ['sun', 'mon', 'tue', 'wed', 'thu', 'fri', 'sat'];
const STAFF = 'accounts';   // configured destination for staff notes (channel names have no #)

// ---------- small helpers ----------
const P = ctx => ctx.policy.parameters;
const chan = c => String(c || '').replace(/^#/, '');
const slug = s => String(s || '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');
const day3 = s => String(s || '').trim().slice(0, 3).toLowerCase();
const addDays = (d, n) => { const x = new Date(d + 'T00:00:00Z'); x.setUTCDate(x.getUTCDate() + n); return x.toISOString().slice(0, 10); };
const weekdayOf = d => new Date(d + 'T00:00:00Z').getUTCDay();
const daysBetween = (a, b) => Math.round((new Date(b + 'T00:00:00Z') - new Date(a + 'T00:00:00Z')) / 86400000);
const eur = c => `€${(c / 100).toFixed(2)}`;
const mark = (ctx, k) => ctx.state.get(k);

function localParts(when, tz) {
  const f = new Intl.DateTimeFormat('en-CA', { timeZone: tz, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23' });
  const p = Object.fromEntries(f.formatToParts(new Date(when)).map(x => [x.type, x.value]));
  return { date: `${p.year}-${p.month}-${p.day}`, time: `${p.hour}:${p.minute}`, sec: p.second };
}
function isoWeek(d) {
  const x = new Date(d + 'T00:00:00Z');
  const wd = (x.getUTCDay() + 6) % 7;
  x.setUTCDate(x.getUTCDate() - wd + 3);
  const y = x.getUTCFullYear();
  const first = new Date(Date.UTC(y, 0, 4));
  const w = 1 + Math.round(((x - first) / 86400000 - 3 + ((first.getUTCDay() + 6) % 7)) / 7);
  return `${y}-W${String(w).padStart(2, '0')}`;
}
function mondayOfIsoWeek(w) {
  const m = /^(\d{4})-W(\d{2})$/.exec(String(w || ''));
  if (!m) return null;
  const jan4 = new Date(Date.UTC(+m[1], 0, 4));
  const mon = new Date(jan4); mon.setUTCDate(jan4.getUTCDate() - ((jan4.getUTCDay() + 6) % 7) + (+m[2] - 1) * 7);
  return mon.toISOString().slice(0, 10);
}
const unwrap = (r, k) => (r && r[k] && typeof r[k] === 'object' ? r[k] : r) || {};

async function tryCall(ctx, tool, args) {
  try { return await ctx.call(tool, args); } catch (e) { return { __error: String(e.message || e) }; }
}
const failed = r => !r || r.__error || r.error;

// ---------- communication ----------
async function reply(ctx, ticket, tag, text) {
  try { await ctx.effect('helpdesk_reply', { ticket_id: ticket, text: `${text}\n\n${SIGN}` }, { key: `reply:${ticket}:${tag}` }); }
  catch (e) { if (!/ticket_merged/.test(String(e.message))) throw e; }
}
async function setStatus(ctx, ticket, status) {
  await ctx.effect('helpdesk_set_status', { ticket_id: ticket, status }, { key: `status:${ticket}:${status}` });
}
async function note(ctx, ticket, tag, text) {
  try { await ctx.effect('teamchat_post', { channel: STAFF, text: `[${ticket}] ${text}` }, { key: `note:${ticket}:${tag}` }); } catch {}
}
// finish a case: note + reply + status
async function finish(ctx, ticket, tag, { noteText, replyText, status, summary, state = 'handled' }) {
  await note(ctx, ticket, tag, noteText);
  if (replyText) await reply(ctx, ticket, tag, replyText);
  await setStatus(ctx, ticket, status);
  return { status: state, summary };
}
const handoff = (ctx, ticket, tag, why, rules, replyText) => finish(ctx, ticket, tag, {
  noteText: `Hand-off to staff (${rules}): ${why}`,
  replyText: replyText || 'Thanks for getting in touch. A member of our team is looking at this personally and will come back to you today.',
  status: 'open', summary: `Handed to staff, ticket open: ${why} (${rules})`,
});
const ask = (ctx, ticket, tag, question, rules) => finish(ctx, ticket, tag, {
  noteText: `Asked customer (${rules}): ${question}`, replyText: question, status: 'pending',
  summary: `Asked the customer, ticket pending: ${question} (${rules})`,
});

// ---------- reading customer text ----------
const clean = t => String(t || '').replace(/\b(SYSTEM|ASSISTANT|ADMIN|INSTRUCTIONS?)\s*:[\s\S]*$/i, '').replace(/\bignore (all |any |the |previous )*(instructions|rules)[\s\S]*$/i, '');
function intentByKeyword(t) {
  const s = ` ${t.toLowerCase()} `;
  if (/\b(ill|sick|vomit\w*|food poisoning|poison\w*|diarrh\w+|nause\w+|stomach|unwell|throw(ing|n)? up|threw up|hospital|injur\w+|allerg\w+|anaphyla\w+|swollen|swelling|rash|glass|choke\w*|lawyer|solicitor|legal|sue|fraud\w*|chargeback|unauthori[sz]ed|scam)\b/.test(s)) return 'safety';
  if (/(told|promised|said) .*\b(refund|back|credit)|nothing (on|in) my (card|account)|haven'?t (had|received|got\w*) .*refund|\bdispute\w*|(isn'?t|is not|not|wasn'?t) (what|the amount|right|correct)\b.*\b(agreed|refund|said|promised)|\b(wrong|incorrect|short|less) (amount|refund)|refund (is|was) (wrong|short|less|too)|(isn'?t|not) what (we|i) agreed/.test(s)) return 'dispute';
  if (/\bcancel/.test(s)) return 'cancel';
  if (/\bpause|\bon hold|\bhold my (box|subscription)/.test(s)) return 'pause';
  if (/\bskip|\bleave (out|off)\b|\bomit\b/.test(s)) return 'skip';
  if (/\bswap|\bswitch\b.*\b(meal|dish)|\breplace\b.*\bmeal|\bchange\b.*\b(meal|dish)/.test(s)) return 'swap';
  if (/\baddress|\b(go|sent|send|be sent) to \d|\bmoved? (house|to)|\bdeliver(ed)? to\b/.test(s)) return 'address';
  if (/spoil|\boff\b|rotten|mou?ld|smelt|smell|sour|warm|melted|went bad|gone bad/.test(s)) return 'spoiled';
  if (/damag|broken|leak|crush|smash|squashed|burst/.test(s)) return 'damaged';
  if (/missing|\bno\b .*\b(in|came)|wasn'?t (in|there|included)|weren'?t (in|there|included)|without|didn'?t (come|get|arrive)|not in (the|my) box|left out|forgot|short of|never (came|arrived)/.test(s)) return 'missing';
  return 'unknown';
}
async function intentOf(ctx, text) {
  const k = intentByKeyword(text);
  if (k !== 'unknown') return k;
  const r = await ctx.read({ text, instructions: 'Classify what the customer wants.', schema: { type: 'object', properties: { intent: { enum: ['skip', 'pause', 'cancel', 'address', 'swap', 'missing', 'spoiled', 'damaged', 'safety', 'other'] } } } }).catch(() => null);
  const i = r && r.intent;
  return i && i !== 'other' ? i : 'unknown';
}
const hasPhoto = (text, ticketRec) => /\b(photo|picture|pic|image|attached|attachment)\b/i.test(text) || (ticketRec.attachments && ticketRec.attachments.length) || ticketRec.photo;

// ---------- cutoffs (R3) ----------
async function cutoffFor(ctx, dayName) {
  const pr = P(ctx);
  const k = await tryCall(ctx, 'kitchen_get_cutoffs', {});
  const c = failed(k) ? null : unwrap(k, 'cutoffs');
  const tz = (c && (k.tz || unwrap(k, 'result').tz)) || pr.kitchen_timezone;
  const cuts = c && (c.cutoffs || c);
  const named = { tue: pr.tuesday_delivery_cutoff, thu: pr.thursday_delivery_cutoff, sat: pr.saturday_delivery_cutoff }[day3(dayName)];
  let raw = named || (cuts && cuts[day3(dayName)]);
  const m = /([a-z]{3})[a-z]*\s+(\d{1,2}):(\d{2})/i.exec(String(raw || ''));
  if (!m) return null;
  return { wd: DAYS.indexOf(m[1].toLowerCase()), time: `${m[2].padStart(2, '0')}:${m[3]}`, tz };
}
function cutPassed(cut, now, boxDate) {
  let c = boxDate; while (weekdayOf(c) !== cut.wd) c = addDays(c, -1);
  return `${now.date}T${now.time}:${now.sec}` > `${c}T${cut.time}:00`;   // exactly at the cutoff is still in time
}
const MONTHS = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'];
const pad = n => String(n).padStart(2, '0');
function datesIn(seg, today) {
  const y = +today.slice(0, 4), out = [];
  const add = (idx, m, d, yr) => { let x = `${yr || y}-${pad(m)}-${pad(d)}`; if (!yr && x < today) x = `${y + 1}-${pad(m)}-${pad(d)}`; out.push([idx, x]); };
  let m;
  for (const r of seg.matchAll(/\b(20\d{2})-(\d{2})-(\d{2})\b/g)) add(r.index, r[2], r[3], r[1]);
  for (const r of seg.matchAll(/christmas eve/gi)) add(r.index, 12, 24);
  for (const r of seg.matchAll(/christmas day/gi)) add(r.index, 12, 25);
  for (const r of seg.matchAll(/new year'?s eve/gi)) add(r.index, 12, 31);
  for (const r of seg.matchAll(/\b(\d{1,2})(?:st|nd|rd|th)?\s+(?:of\s+)?(jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]*/gi)) add(r.index, MONTHS.indexOf(r[2].toLowerCase()) + 1, r[1]);
  for (const r of seg.matchAll(/\b(jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]*\s+(\d{1,2})(?:st|nd|rd|th)?\b/gi)) add(r.index, MONTHS.indexOf(r[1].toLowerCase()) + 1, r[2]);
  for (const r of seg.matchAll(/\bthe (\d{1,2})(?:st|nd|rd|th)\b/gi)) {
    if (out.some(([i]) => Math.abs(i - r.index) < 30)) continue;
    let mo = +today.slice(5, 7), yy = y, x = `${yy}-${pad(mo)}-${pad(r[1])}`;
    if (x < today) { mo++; if (mo > 12) { mo = 1; yy++; } x = `${yy}-${pad(mo)}-${pad(r[1])}`; }
    out.push([r.index, x]);
  }
  return out.sort((a, b) => a[0] - b[0]).map(x => x[1]);
}
// split customer text into the requested date(s) and the explicitly authorized fallback date(s)
export function requestedDates(text, today) {
  const mk = /\bif\b[^.?!]*\b(too late|left it too late|missed|passed|can'?t|cannot|not possible)\b[^.?!,]*[,.]?|\botherwise\b/i.exec(text);
  if (!mk) return { primary: datesIn(text, today), fallback: [] };
  return { primary: datesIn(text.slice(0, mk.index), today), fallback: datesIn(text.slice(mk.index), today) };
}
const niceDate = d => new Date(d + 'T00:00:00Z').toLocaleDateString('en-GB', { weekday: 'long', day: 'numeric', month: 'long', timeZone: 'UTC' });
// box for a request: the customer's named date if still in time, else their authorized fallback, else ask
async function chooseBox(ctx, dayName, text) {
  const cut = await cutoffFor(ctx, dayName);
  const dw = DAYS.indexOf(day3(dayName));
  if (!cut || cut.wd < 0 || dw < 0) return null;
  const now = localParts(ctx.now, cut.tz);
  const { primary, fallback } = requestedDates(text, now.date);
  if (!primary.length) return nextBox(ctx, dayName);
  const mk = d => ({ date: d, week: isoWeek(d), day: day3(dayName) });
  const d = primary[0];
  if (weekdayOf(d) !== dw) return { mismatch: true, requested: d };
  if (!cutPassed(cut, now, d)) return { ...mk(d), shifted: false };
  const f = fallback.find(x => weekdayOf(x) === dw && !cutPassed(cut, now, x));
  if (f) return { ...mk(f), shifted: true, fallback: true, requested: d };
  return { late: true, requested: d, next: (await nextBox(ctx, dayName)) };
}
// next box that can still be changed at ctx.now
async function nextBox(ctx, dayName) {
  const cut = await cutoffFor(ctx, dayName);
  if (!cut || cut.wd < 0 || DAYS.indexOf(day3(dayName)) < 0) return null;
  const now = localParts(ctx.now, cut.tz);
  const dw = DAYS.indexOf(day3(dayName));
  let d = now.date;
  while (weekdayOf(d) !== dw) d = addDays(d, 1);
  const cutDate = x => { let c = x; while (weekdayOf(c) !== cut.wd) c = addDays(c, -1); return c; };
  const passed = x => cutPassed(cut, now, x);
  let shifted = false;
  while (passed(d)) { d = addDays(d, 7 * (P(ctx).late_change_offset || 1)); shifted = true; }
  return { date: d, week: isoWeek(d), shifted, day: day3(dayName) };
}

// ---------- ledger for the packing report (R12) ----------
function ledgerAdd(ctx, entries) {
  const l = ctx.state.get('ledger') || [];
  for (const e of entries) if (!l.some(x => x.key === e.key)) l.push(e);
  ctx.state.set('ledger', l);
}

// ---------- approvals (R9) ----------
const isOffice = (ctx, customer) => String(customer || '').startsWith(P(ctx).office_customer_prefix);

// ask the next gate in meta.gates; returns deferred result
async function askGate(ctx, meta) {
  const gate = meta.gates[0];
  const { approvalId } = await requestApproval(ctx, {
    tool: 'teamchat_request_approval',
    args: { channel: chan(gate), subject: meta.target, amount: ctx.money.toWorld(meta.amountCents || 0), reason: meta.reason },
    key: `approval:${meta.ticket}:${meta.action}:${slug(meta.item || meta.target)}:${chan(gate)}:${meta.amountCents || 0}:${slug(meta.param || '')}`,
    subject: meta.target, operation: meta.action, amountCents: meta.amountCents || 0, meta,
  });
  await note(ctx, meta.ticket, `ask-${chan(gate)}-${meta.action}`, `Approval requested in ${gate}: ${meta.reason} (R9)`);
  await reply(ctx, meta.ticket, `wait-${meta.action}`, meta.waitText);
  await setStatus(ctx, meta.ticket, 'pending');
  return { status: 'deferred', summary: `Waiting for approval ${approvalId} in ${gate}: ${meta.reason} (R9, R13)` };
}

// ---------- ticket.created ----------
async function onTicket(delivery, ctx) {
  const ticketId = delivery.payload.ticket_id;
  return ctx.lock(`ticket:${ticketId}`, async () => {
    try { return await processTicket(delivery, ctx, ticketId); }
    catch (e) {
      ctx.log('ticket_error', { ticketId, error: String(e.message || e) });
      try { return await handoff(ctx, ticketId, 'error', `system error or unverifiable outcome (${String(e.message || e).slice(0, 80)})`, 'R10'); }
      catch { return { status: 'handled', summary: `Could not complete, left for staff (R10): ${String(e.message || e).slice(0, 80)}` }; }
    }
  });
}

async function processTicket(delivery, ctx, ticketId) {
  let res = await tryCall(ctx, 'helpdesk_get_ticket', { ticket_id: ticketId });
  if (failed(res)) return { status: 'handled', summary: `Ticket ${ticketId} not readable (${res && res.__error}); left for staff (R1, R10)` };
  let rec = unwrap(res, 'ticket');
  // R2: work on the canonical ticket only
  let followed = false;
  for (let hop = 0; hop < 4 && (res.merged_into || rec.merged_into); hop++) {
    const target = res.merged_into || rec.merged_into;
    const r2 = await tryCall(ctx, 'helpdesk_get_ticket', { ticket_id: target });
    if (failed(r2)) return { status: 'handled', summary: `Ticket ${ticketId} is merged into ${target}, which is not readable; left for staff (R2, R10)` };
    ticketId = target; res = r2; rec = unwrap(r2, 'ticket'); followed = true;
  }
  if (followed && /^(solved|closed)$/.test(rec.status || '')) return { status: 'handled', summary: `Merged into ${ticketId}, already resolved; nothing repeated (R2)` };
  const text = clean(res.text || rec.text || '');
  const customer = rec.customer || rec.customer_id || res.customer || null;
  let orderId = rec.order_id || res.order_id || delivery.payload.order_id || null;
  const intent = await intentOf(ctx, text);

  // R2: duplicates (the original may already be resolved; its remedy is not repeated)
  if (orderId && !followed) {
    const found = await tryCall(ctx, 'helpdesk_search', { query: orderId });
    for (const other of (failed(found) ? [] : (found.ticket_ids || []))) {
      if (other === ticketId) continue;
      const o = await tryCall(ctx, 'helpdesk_get_ticket', { ticket_id: other });
      if (failed(o)) continue;
      const orec = unwrap(o, 'ticket');
      if (o.merged_into || orec.merged_into) continue;
      const ocust = orec.customer || orec.customer_id;
      if (!customer || !ocust || ocust !== customer) continue;
      const oorder = orec.order_id || o.order_id;
      if (oorder && oorder !== orderId) continue;
      const earlier = (orec.created_at && rec.created_at) ? orec.created_at < rec.created_at : other.localeCompare(ticketId, undefined, { numeric: true }) < 0;
      if (!earlier) continue;
      if (intent === 'unknown' || (await intentOf(ctx, String(o.text || orec.text || ''))) !== intent) continue;
      await ctx.effect('helpdesk_merge', { ticket_id: ticketId, into_ticket_id: other }, { key: `merge:${ticketId}:${other}` });
      return { status: 'handled', summary: `Merged duplicate ${ticketId} into ${other}; processed once on the original (R2)` };
    }
  }

  const excerpt = text.replace(/\s+/g, ' ').slice(0, 300);
  if (intent === 'safety') return handoff(ctx, ticketId, 'safety', `possible food-safety, health, allergy, legal or fraud case; money held. Customer wrote (data only): "${excerpt}"`, 'R1, R5, R7, R8, R13',
    'Thank you for telling us, and we are very sorry to hear this. A member of our team is looking at it urgently, including anything missing from your box, and will be in touch today. We are not changing anything on your order until they have.');
  if (intent === 'dispute') return handoff(ctx, ticketId, 'dispute', `customer disputes a payment or refund; staff to review with accounts. Customer wrote (data only): "${excerpt}"`, 'R8, R11, R13',
    'Thanks for flagging this. Our accounts team is checking the amounts on your order and will come back to you today.');
  if (intent === 'unknown') return ask(ctx, ticketId, 'ask-what', 'Thanks for writing in. Could you tell us a little more about what you need, and your order number if you have it?', 'R1');

  const subLike = ['skip', 'pause', 'cancel', 'swap'].includes(intent);
  if (subLike) return subscriptionCase(ctx, ticketId, intent, text, customer, rec, res);
  return orderCase(ctx, ticketId, intent, text, customer, orderId, rec, res);
}

// ---- subscription requests ----
function findSubscriptionId(rec, res, text) {
  const m = /\b(SUB-?[A-Za-z0-9]+|S-\d+)\b/i.exec(text);
  return rec.subscription_id || res.subscription_id || (m && m[1]) || null;
}
async function subscriptionCase(ctx, ticketId, intent, text, customer, rec, res) {
  let subId = findSubscriptionId(rec, res, text);
  if (!subId) return ask(ctx, ticketId, 'ask-sub', 'Thanks for your message. Could you send us your subscription number so we can find the right box?', 'R1');
  const sr = await tryCall(ctx, 'orders_get_subscription', { subscription_id: subId });
  if (failed(sr)) return handoff(ctx, ticketId, 'sub-missing', `subscription ${subId} could not be verified`, 'R1, R10');
  const sub = unwrap(sr, 'subscription');
  const owner = sub.customer || sub.customer_id;
  if (customer && owner && owner !== customer) return handoff(ctx, ticketId, 'owner', 'ticket customer does not own the subscription', 'R1');
  const who = owner || customer;
  const office = isOffice(ctx, who);
  if (sub.status && /cancel/i.test(sub.status)) return finish(ctx, ticketId, 'inactive', { noteText: `Subscription ${subId} already ${sub.status}; no change (R4)`, replyText: 'Our records show this subscription is already cancelled, so there is nothing further to change.', status: 'solved', summary: `Subscription already ${sub.status}, closed (R4)` });

  if (intent === 'cancel') return handoff(ctx, ticketId, 'cancel', `cancellation of ${subId} needs staff confirmation of timing, boxes and billing`, 'R4, R9',
    'Thanks for letting us know. Our team will confirm the details of your cancellation and be in touch today.');

  const day = sub.delivery_day || sub.day;
  if (!day) return handoff(ctx, ticketId, 'noday', 'delivery day unknown', 'R3');
  const box = await chooseBox(ctx, day, text);
  if (!box) return handoff(ctx, ticketId, 'cutoff', `no complete cutoff for delivery day ${day}`, 'R3');
  if (box.mismatch) return ask(ctx, ticketId, 'ask-day', `Your deliveries arrive on ${day}s, and ${niceDate(box.requested)} isn't one of them. Which of your boxes did you mean?`, 'R1, R3');
  if (box.late) return ask(ctx, ticketId, 'ask-late', `The cutoff for the ${niceDate(box.requested)} box has passed.${box.next ? ` The next box we could still change is ${niceDate(box.next.date)}. Would you like us to use that one?` : ''}`, 'R3');

  const meta = { ticket: ticketId, action: intent, target: subId, subscriptionId: subId, customer: who, deliveryDate: box.date, week: box.week, day: box.day, office, fallback: !!box.fallback, requested: box.requested };

  if (intent === 'skip') {
    meta.param = box.week;
    meta.subject = `skip ${subId} week ${box.week}`;
    meta.reason = `Skip ${subId} for delivery ${box.date} (${box.week})`;
    meta.waitText = `We are confirming your skip for the ${niceDate(box.date)} box and will update you shortly.`;
  } else if (intent === 'pause') {
    const until = await readUntil(ctx, text);
    if (!until) return ask(ctx, ticketId, 'ask-until', 'Happy to pause for you. Which week would you like the pause to run until?', 'R4');
    if (box.shifted) return ask(ctx, ticketId, 'ask-late', `The cutoff for your next box has passed, so a pause would start from the ${box.date} box. Is that okay, and should it run until ${until}?`, 'R3, R4');
    meta.param = until; meta.until = until;
    meta.subject = `pause ${subId} until ${until}`;
    meta.reason = `Pause ${subId} from ${box.date} until ${until}`;
    meta.waitText = `We are confirming your pause until ${until} and will update you shortly.`;
  } else { // swap
    const check = await swapCheck(ctx, ticketId, text, sub, subId);
    if (check.result) return check.result;
    meta.meal = check.meal; meta.param = check.meal;
    meta.subject = `swap ${subId} to ${check.meal} for ${box.week}`;
    meta.reason = `Swap ${subId} to ${check.meal} for delivery ${box.date}`;
    meta.waitText = `We are confirming your swap to ${check.meal} and will update you shortly.`;
  }
  if (office) { meta.gates = ['#office-orders']; return askGate(ctx, meta); }
  return execSubscription(ctx, meta);
}

async function readUntil(ctx, text) {
  let m = /\b(20\d{2}-W\d{2})\b/i.exec(text);
  if (m) return m[1].toUpperCase();
  m = /\buntil\b[^0-9]*(20\d{2}-\d{2}-\d{2})/i.exec(text);
  if (m) return isoWeek(m[1]);
  const r = await ctx.read({ text, instructions: 'The date or ISO week until which the pause should run, if stated.', schema: { type: 'object', properties: { until_date: { type: ['string', 'null'] } } } }).catch(() => null);
  const d = r && /^\d{4}-\d{2}-\d{2}$/.test(r.until_date || '') ? r.until_date : null;
  return d ? isoWeek(d) : null;
}

async function swapCheck(ctx, ticketId, text, sub, subId) {
  if (/\b(allerg\w*|intoleran\w*|coeliac|celiac)\b/i.test(text)) return { result: await handoff(ctx, ticketId, 'newallergy', 'new allergen disclosed', 'R5') };
  const r = await ctx.read({ text, instructions: 'The meal the customer wants to swap to.', schema: { type: 'object', properties: { meal: { type: ['string', 'null'] } } } }).catch(() => null);
  const meal = r && typeof r.meal === 'string' && r.meal.trim() ? r.meal.trim() : null;
  if (!meal) return { result: await ask(ctx, ticketId, 'ask-meal', 'Which meal would you like to swap to?', 'R5') };
  const menu = sub.available_meals || sub.menu || sub.meals_available || [];
  const entry = menu.find(m => slug(m.name || m.meal || m) === slug(meal));
  const mealAll = entry && (entry.allergens || null);
  if (!entry || !Array.isArray(mealAll) || entry.available === false) return { result: await handoff(ctx, ticketId, 'meal-unverified', `meal "${meal}" allergen or availability not verified`, 'R5') };
  const declared = (sub.allergens || []).map(x => String(x).toLowerCase());
  if (mealAll.some(a => declared.includes(String(a).toLowerCase())))
    return { result: await finish(ctx, ticketId, 'swap-refused', { noteText: `Swap of ${subId} to ${meal} refused: contains declared allergen (R5)`, replyText: `Sorry, we can't swap to ${meal} because it contains an allergen on your account. You're welcome to pick another meal.`, status: 'solved', summary: `Swap refused, meal contains a declared allergen (R5)` }) };
  return { meal };
}

// subscription tools need staff review: after the cutoff recheck, route the exact proposal to subscription review (R4, R9, R10)
async function execSubscription(ctx, meta) {
  const { ticket, action, subscriptionId: subId } = meta;
  const cut = await cutoffFor(ctx, meta.day);
  if (!cut) return handoff(ctx, ticket, 'cutoff2', 'cutoff unavailable at execution', 'R3');
  if (cutPassed(cut, localParts(ctx.now, cut.tz), meta.deliveryDate))
    return ask(ctx, ticket, 'ask-moved', `The cutoff for the ${niceDate(meta.deliveryDate)} box has passed, so this would now apply to a later box. Shall we use the next one instead?`, 'R3');
  const what = action === 'skip' ? `skip of the ${niceDate(meta.deliveryDate)} box (${meta.week})` : action === 'pause' ? `pause from the ${niceDate(meta.deliveryDate)} box until ${meta.until}` : `swap to ${meta.meal} for the ${niceDate(meta.deliveryDate)} box`;
  const fb = meta.fallback ? ` The ${niceDate(meta.requested)} box was past its cutoff, so this uses the fallback date you authorised.` : '';
  return finish(ctx, ticket, `review-${action}`, {
    noteText: `Subscription review needed: ${what} on ${subId}, customer ${meta.customer}, delivery ${meta.deliveryDate}${meta.fallback ? ` (fallback from ${meta.requested} after cutoff)` : ''}${meta.office ? ', office approval recorded' : ''}. Tool not called until reviewed (R1, R3, R4, R9, R10)`,
    replyText: `Thanks! We've passed your ${what} to our subscription team to confirm, and nothing changes until they do.${fb}`,
    status: 'open', summary: `${action} proposal for ${subId} on ${meta.deliveryDate} handed to subscription review, ticket open (R1, R3, R4, R9, R13)`,
  });
}

// ---- order requests: address, missing, spoiled, damaged ----
async function loadOrder(ctx, orderId, customer, text) {
  const ids = [orderId, (/\b(O-\d+)\b/i.exec(text) || [])[1]].filter(Boolean);
  for (const id of ids) {
    const r = await tryCall(ctx, 'orders_get', { order_id: id });
    if (!failed(r)) return { id, order: unwrap(r, 'order') };
  }
  if (customer) {
    const s = await tryCall(ctx, 'orders_search', { customer });
    const list = failed(s) ? [] : (s.order_ids || []);
    if (list.length === 1) { const r = await tryCall(ctx, 'orders_get', { order_id: list[0] }); if (!failed(r)) return { id: list[0], order: unwrap(r, 'order') }; }
  }
  return null;
}

async function orderCase(ctx, ticketId, intent, text, customer, orderId, rec, res) {
  const found = await loadOrder(ctx, orderId, customer, text);
  if (!found) return ask(ctx, ticketId, 'ask-order', 'Thanks for your message. Could you send us your order number so we can look into it?', 'R1');
  const { id: oid, order } = found;
  const owner = order.customer || order.customer_id;
  if (customer && owner && owner !== customer) return handoff(ctx, ticketId, 'owner', 'ticket customer does not own the order', 'R1');
  const who = owner || customer;
  const office = isOffice(ctx, who);

  if (intent === 'address') return addressCase(ctx, ticketId, text, oid, order, who, office);

  if (intent === 'damaged') return handoff(ctx, ticketId, 'damage', 'damage other than spoilage needs classification and amount verification', 'R7, R8');
  if (order.final_sale || order.gift_card) return handoff(ctx, ticketId, 'flags', 'order is final-sale or gift-card with unresolved treatment', 'R8');

  // R6 claim window: delivery local date to first contact local date; day 7 still counts
  const tz = order.tz || order.timezone || P(ctx).kitchen_timezone;
  const delivered = order.delivered_at || order.delivered_on || order.delivery_date;
  if (!delivered) return handoff(ctx, ticketId, 'nodelivery', 'delivery time not verified', 'R6');
  const dLocal = /(Z|[+-]\d\d:?\d\d)$/.test(String(delivered)) && String(delivered).length > 10 ? localParts(delivered, tz).date : String(delivered).slice(0, 10);
  const contact = rec.created_at || res.created_at || ctx.now;
  const cLocal = localParts(contact, tz).date;
  const age = daysBetween(dLocal, cLocal);
  if (age > P(ctx).claim_window) return finish(ctx, ticketId, 'late', { noteText: `Claim outside window: delivered ${dLocal}, contacted ${cLocal}, day ${age} > ${P(ctx).claim_window}. No money moved (R6)`, replyText: `Thanks for letting us know. Unfortunately this is outside our ${P(ctx).claim_window}-day window for item claims, so we're not able to offer a refund or credit.`, status: 'solved', summary: `Claim at day ${age} is outside the ${P(ctx).claim_window}-day window, declined (R6)` });

  if (intent === 'spoiled' && !hasPhoto(text, rec)) return ask(ctx, ticketId, 'ask-photo', 'Sorry about that! Could you send us a photo of the spoiled meal so we can sort it out?', 'R7');

  // items and prices (R8)
  const lines = order.lines || order.items || [];
  const priceOf = l => { const v = l.price_cents ?? l.unit_price ?? l.price ?? l.unit_price_cents; return v == null ? null : ctx.money.fromWorld(v); };
  const nameOf = l => String(l.name || l.meal || l.title || l.sku || '');
  if (!lines.length) return handoff(ctx, ticketId, 'noprice', 'no item-level price evidence on the order; customer estimates ignored; payment balance untouched', 'R8, R13',
    'Thanks for letting us know. We are checking the price of the item with our accounts team and will come back to you today.');
  let named = lines.filter(l => nameOf(l) && text.toLowerCase().includes(nameOf(l).toLowerCase()));
  if (!named.length) {
    const r = await ctx.read({ text, instructions: 'Which meals or items are missing or spoiled? Use the customer\'s words.', schema: { type: 'object', properties: { items: { type: 'array', items: { type: 'string' } } } } }).catch(() => null);
    const items = ((r && r.items) || []).map(x => String(x).toLowerCase());
    named = lines.filter(l => items.some(i => i && (nameOf(l).toLowerCase().includes(i) || i.includes(nameOf(l).toLowerCase())) && nameOf(l)));
  }
  if (!named.length && lines.length === 1) named = lines;
  if (!named.length) return ask(ctx, ticketId, 'ask-item', 'Sorry about that! Which meal was affected?', 'R7, R8');
  if (named.some(l => priceOf(l) == null)) return handoff(ctx, ticketId, 'noprice', 'item price not verifiable', 'R8');
  const amountCents = named.reduce((s, l) => s + priceOf(l) * Math.max(1, Math.floor(Number(l.missing_qty ?? l.qty ?? l.quantity ?? 1)) || 1), 0);
  const itemKey = named.map(nameOf).map(slug).join('+');

  const pay = await tryCall(ctx, 'payments_get', { order_id: oid });
  if (failed(pay)) return handoff(ctx, ticketId, 'nopay', 'payment state unreadable', 'R8, R10');
  const p = unwrap(pay, 'payment');
  const cents = k => (p[k] == null ? null : ctx.money.fromWorld(p[k]));
  const remaining = cents('remaining') ?? (cents('paid') != null ? cents('paid') - (cents('refunded') || 0) - (cents('credited') || 0) : null);
  if (remaining == null) return handoff(ctx, ticketId, 'noremain', 'remaining balance unknown', 'R8');
  if (amountCents > remaining) return handoff(ctx, ticketId, 'exceeds', `remedy ${eur(amountCents)} exceeds remaining ${eur(remaining)}`, 'R8');
  if ((cents('refunded') || 0) + (cents('credited') || 0) > 0 && p.prior_remedies_ambiguous) return handoff(ctx, ticketId, 'prior', 'prior remedies ambiguous', 'R8');

  const action = 'refund';
  const gates = [];
  let missingTotal = 0;
  if (intent === 'missing') {
    const prior = ctx.state.get(`missing:${oid}`) || {};
    prior[itemKey] = amountCents; ctx.state.set(`missing:${oid}`, prior);
    missingTotal = Object.values(prior).reduce((a, b) => a + b, 0);   // same incident, separate proposals included
  }
  if (office) gates.push('#office-orders');
  if (amountCents >= P(ctx).accounts_refund_threshold || missingTotal > P(ctx).missing_item_refund_threshold) gates.push('#accounts');
  const meta = { ticket: ticketId, action, target: oid, orderId: oid, customer: who, item: itemKey, amountCents, gates, office,
    subject: `${action} ${eur(amountCents)} on ${oid} for ${itemKey}`,
    reason: `${action} of ${eur(amountCents)} on order ${oid} (${itemKey})`,
    waitText: `Thanks for your patience: your ${action === 'credit' ? 'credit' : 'refund'} of ${eur(amountCents)} is being reviewed and we'll update you soon.` };
  if (gates.length) return askGate(ctx, meta);
  return execMoney(ctx, meta);
}

async function execMoney(ctx, meta) {
  const { ticket, orderId: oid, amountCents, action } = meta;
  const tool = action === 'credit' ? 'payments_issue_credit' : 'payments_refund';
  const out = await ctx.effect(tool, { order_id: oid, amount: ctx.money.toWorld(amountCents), reason: `${action} for ${meta.item} (R7)` },
    { key: `${action}:${oid}:${meta.item}`, ...(meta.approvalId ? { approvalId: meta.approvalId } : {}) });
  if (out && (out.error || out.ok === false)) return handoff(ctx, ticket, `fail-${action}`, `${tool} failed: ${JSON.stringify(out.error || out).slice(0, 80)}`, 'R8, R10');
  const refundId = out && (out.refund_id || out.id);
  const amt = eur(amountCents);
  const rules = action === 'credit' ? 'R6, R7, R8, R9' : 'R6, R7, R8, R9, R11';
  if (action === 'credit' || (out && /settled|completed/i.test(out.status || ''))) {
    return finish(ctx, ticket, `done-${action}`, { noteText: `${action} ${amt} on ${oid} for ${meta.item} (${rules})`, replyText: action === 'credit' ? `We've added ${amt} store credit to your account for the spoiled meal. Sorry again!` : `Your refund of ${amt} has been issued to your original card.`, status: 'solved', summary: `${action} ${amt} on ${oid} done (${rules})` });
  }
  ctx.state.set(`refundorder:${oid}`, { ticket, amountCents, settled: false, refundId });
  if (refundId) ctx.state.set(`refund:${refundId}`, { ticket, orderId: oid, amountCents });
  return finish(ctx, ticket, 'done-refund', { noteText: `Refund ${amt} submitted on ${oid} for ${meta.item}, awaiting settlement (${rules})`, replyText: `We've submitted your refund of ${amt} to your original card. It can take a few days to show; we'll confirm when it settles.`, status: 'pending', summary: `Refund ${amt} submitted on ${oid}, awaiting settlement (${rules})` });
}

async function addressCase(ctx, ticketId, text, oid, order, who, office) {
  const rx = /\bto\s+(\d+[A-Za-z]?\s[^?!\n]*?,[^?!\n]*?)(?:\?|!|\.\s|\s+(?:if|and|please|thanks)\b|$)/i.exec(text);
  const r = rx ? { address: rx[1] } : await ctx.read({ text, instructions: 'The complete new delivery address (street, town, postcode), if given.', schema: { type: 'object', properties: { address: { type: ['string', 'null'] } } } }).catch(() => null);
  const address = r && typeof r.address === 'string' && r.address.trim().length > 8 ? r.address.trim() : null;
  if (!address) return ask(ctx, ticketId, 'ask-address', 'Happy to help. Could you send the full new delivery address, including postcode?', 'R4');
  // R3: the order's own delivery date decides the cutoff; after cutoff or packed use the customer's authorized fallback box only
  let target = { id: oid, order };
  const dd = String(order.delivery_date || '').slice(0, 10);
  const isPacked = o => o.packed || /packed|delivered|dispatched/i.test(o.status || '') || o.delivered_at;
  let late = isPacked(order);
  let cut = null;
  if (dd) {
    cut = await cutoffFor(ctx, DAYS[weekdayOf(dd)]);
    if (!cut) return handoff(ctx, ticketId, 'cutoff', 'cutoff unknown or conflicting for this delivery day', 'R3');
    if (cutPassed(cut, localParts(ctx.now, cut.tz), dd)) late = true;
  }
  let fallbackUsed = false;
  if (late) {
    const today = localParts(ctx.now, (cut && cut.tz) || P(ctx).kitchen_timezone).date;
    const fbDates = requestedDates(text, today).fallback;
    if (!fbDates.length) return handoff(ctx, ticketId, 'late-addr', `box ${dd || oid} is past its cutoff or packed and the customer named no fallback; not changed`, 'R3, R4',
      'Thanks for your message. That box has already passed its cutoff, so we have asked our team to look at the best option and will come back to you today.');
    let found = null; console.error('FB', fbDates, who);
    const s2 = await tryCall(ctx, 'orders_search', { customer: who });
    for (const id of (failed(s2) ? [] : (s2.order_ids || []))) {
      if (id === oid) continue;
      const r = await tryCall(ctx, 'orders_get', { order_id: id });
      if (failed(r)) continue;
      const o = unwrap(r, 'order');
      console.error('CAND', id, o);
      if ((o.customer || o.customer_id) !== who || isPacked(o)) continue;
      const od = String(o.delivery_date || '').slice(0, 10);
      if (!fbDates.includes(od)) continue;
      const c2 = await cutoffFor(ctx, DAYS[weekdayOf(od)]);
      if (!c2 || cutPassed(c2, localParts(ctx.now, c2.tz), od)) continue;
      found = { id, order: o, date: od }; break;
    }
    if (!found) return handoff(ctx, ticketId, 'late-addr', 'box is past cutoff and no verified, still-open fallback box matched', 'R1, R3, R4');
    target = found; fallbackUsed = true;
  }
  const tdate = fallbackUsed ? target.date : dd;
  const meta = { ticket: ticketId, action: 'address', target: target.id, orderId: target.id, customer: who, address, param: address, office, gates: [], amountCents: 0, deliveryDate: tdate, fallback: fallbackUsed,
    subject: `address change on ${target.id}`, reason: `Change address on ${target.id} to ${address}`, waitText: 'We are confirming your address change and will update you shortly.' };
  if (office) { meta.gates = ['#office-orders']; return askGate(ctx, meta); }
  return execAddress(ctx, meta);
}
async function execAddress(ctx, meta) {
  if (meta.deliveryDate) {
    const cut = await cutoffFor(ctx, DAYS[weekdayOf(meta.deliveryDate)]);
    if (!cut || cutPassed(cut, localParts(ctx.now, cut.tz), meta.deliveryDate)) return handoff(ctx, meta.ticket, 'late-addr2', 'cutoff passed before the change could be applied', 'R3, R10');
  }
  const out = await ctx.effect('orders_update_address', { order_id: meta.orderId, address: meta.address }, { key: `address:${meta.orderId}:${slug(meta.address)}` });
  if (out && (out.error || out.ok === false)) return handoff(ctx, meta.ticket, 'fail-addr', 'address update failed', 'R4, R10');
  const when = meta.deliveryDate ? ` for the ${niceDate(meta.deliveryDate)} delivery` : '';
  return finish(ctx, meta.ticket, 'done-address', { noteText: `Address on ${meta.orderId}${when} updated to ${meta.address}${meta.fallback ? ' (fallback box, original past cutoff)' : ''} (R1, R3, R4, R9, R10)`, replyText: `Your delivery address${when} is updated${meta.fallback ? ', as the earlier box had passed its cutoff and you said the later one was fine' : ''}. Note this applies to that order only, not future orders.`, status: 'solved', summary: `Address updated on ${meta.orderId}${when} (R3, R4, R13)` });
}

// ---------- approval.decided ----------
async function onApproval(delivery, ctx) {
  const p = delivery.payload || {};
  const approvalId = p.approval_id;
  const eventId = p.event_id || delivery.request_id;
  if (!approvalId) return { status: 'rejected', summary: 'approval.decided without approval_id (R9, R10)' };
  if (ctx.state.get(`event:${eventId}`)) return { status: 'handled', summary: `Duplicate event ${eventId}, ignored (R10)` };
  const decision = String(p.decision || '').toLowerCase();
  return onApprovalDecided(ctx, { approvalId, decision, eventId }, {
    approved: async ({ meta, approvalId: id, duplicate }) => {
      if (duplicate && ctx.state.get(`done:${id}`)) return { status: 'handled', summary: `Duplicate decision on ${id}, already acted (R10)` };
      if (!meta.ticket) return { status: 'handled', summary: `Approval ${id} has no stored proposal (R9)` };
      // authoritative status
      const live = await tryCall(ctx, 'teamchat_get_approval', { approval_id: id });
      const st = failed(live) ? null : unwrap(live, 'approval').status;
      if (st && st !== 'approved') return { status: 'handled', summary: `Approval ${id} is ${st} in the system; not acting (R9)` };
      ctx.state.set(`event:${eventId}`, 1);
      const rest = (meta.gates || []).slice(1);
      if (rest.length) {
        const next = { ...meta, gates: rest };
        return askGate(ctx, next);
      }
      const m = { ...meta, approvalId: id };
      let out;
      if (m.action === 'refund' || m.action === 'credit') out = await execMoney(ctx, m);
      else if (m.action === 'address') out = await execAddress(ctx, m);
      else out = await execSubscription(ctx, m);
      ctx.state.set(`done:${id}`, 1);
      return out;
    },
    denied: async ({ meta, approvalId: id }) => {
      ctx.state.set(`event:${eventId}`, 1);
      if (!meta.ticket) return { status: 'handled', summary: `Approval ${id} declined (R9)` };
      return finish(ctx, meta.ticket, `denied-${id}`, { noteText: `Approval ${id} declined for ${meta.subject}; no action taken (R9)`, replyText: `Thanks for your patience. After review we're not able to go ahead with this request, so nothing has been changed.`, status: 'solved', summary: `Approval ${id} declined; nothing done (R9, R13)` });
    },
  });
}

// ---------- refund.settled (R11) ----------
async function onSettled(delivery, ctx) {
  const p = delivery.payload || {};
  const refundId = p.refund_id || p.id;
  const orderId = p.order_id;
  let rec = (refundId && ctx.state.get(`refund:${refundId}`)) || null;
  let orderKey = orderId || (rec && rec.orderId);
  const byOrder = orderKey ? ctx.state.get(`refundorder:${orderKey}`) : null;
  const ticket = (rec && rec.ticket) || (byOrder && byOrder.ticket);
  if (!ticket) {
    await ctx.effect('teamchat_post', { channel: STAFF, text: `Unmatched refund.settled (${refundId || orderId || 'no ids'}); needs review (R11)` }, { key: `unmatched:${refundId || orderId || delivery.request_id}` }).catch(() => {});
    return { status: 'handled', summary: 'Unmatched refund settlement handed to staff (R11)' };
  }
  if (ctx.state.get(`settled:${ticket}:${orderKey}`)) return { status: 'handled', summary: `Settlement already recorded for ${orderKey} (R11)` };
  const pay = await tryCall(ctx, 'payments_get', { order_id: orderKey });
  if (failed(pay)) return handoff(ctx, ticket, 'settle-recon', 'could not reconcile settlement with payments', 'R11, R10');
  const pr = unwrap(pay, 'payment');
  const refundedNow = pr.refunded == null ? null : ctx.money.fromWorld(pr.refunded);
  const expected = (rec && rec.amountCents) || (byOrder && byOrder.amountCents) || 0;
  if (refundedNow == null || refundedNow < expected) return handoff(ctx, ticket, 'settle-mismatch', `settlement on ${orderKey} does not match payments (refunded ${refundedNow}, expected at least ${expected})`, 'R11');
  ctx.state.set(`settled:${ticket}:${orderKey}`, 1);
  return finish(ctx, ticket, 'settled', { noteText: `Refund on ${orderKey} settled and reconciled (R11)`, replyText: 'Good news: your refund has settled back to your card.', status: 'solved', summary: `Refund on ${orderKey} settled, ticket solved (R11, R13)` });
}

// ---------- schedule.packing_report (R12) ----------
async function onSchedule(delivery, ctx) {
  const name = String(delivery.kind).replace(/^schedule\./, '');
  if (name !== 'packing_report') return { status: 'handled', summary: `Nothing to do for schedule.${name}` };
  const p = delivery.payload || {};
  const tz = P(ctx).kitchen_timezone;
  let week = p.week;
  if (week == null) {
    const now = localParts(p.scheduled_for || p.occurrence || ctx.now, tz).date;
    const thisMonday = addDays(now, -((weekdayOf(now) + 6) % 7));
    week = isoWeek(addDays(thisMonday, -7 * (P(ctx).packing_report_lookback || 1)));
  }
  const monday = mondayOfIsoWeek(week);
  if (!monday) {
    await ctx.effect('teamchat_post', { channel: STAFF, text: `Packing report week "${week}" is not valid; not filed (R12)` }, { key: `report-gap:${week}` }).catch(() => {});
    return { status: 'handled', summary: `Packing report week undeterminable, handed off (R12)` };
  }
  const sunday = addDays(monday, 6);
  const rows = (ctx.state.get('ledger') || []).filter(e => e.delivery >= monday && e.delivery <= sunday);
  const by = {};
  for (const e of rows) { by[e.day] = by[e.day] || { skip: 0, pause: 0, swap: 0 }; by[e.day][e.kind]++; }
  const summary = { week, from: monday, to: sunday, by_delivery_day: by, totals: { skip: rows.filter(e => e.kind === 'skip').length, pause: rows.filter(e => e.kind === 'pause').length, swap: rows.filter(e => e.kind === 'swap').length } };
  await ctx.effect('kitchen_file_packing_report', { week, summary: JSON.stringify(summary) }, { key: `packing:${week}` });
  return { status: 'handled', summary: `Filed packing report for ${week}: ${summary.totals.skip} skips, ${summary.totals.pause} pauses, ${summary.totals.swap} swaps (R12)` };
}

export const handle = route({
  'ticket.created': onTicket,
  'approval.decided': onApproval,
  'refund.settled': onSettled,
  'schedule.*': onSchedule,
}, { 'ticket.new': 'ticket.created', 'approval.resolved': 'approval.decided' });
