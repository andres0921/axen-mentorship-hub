// Lead tracker: shared helpers (src/shared/leads.js) and the mentee / mentor
// lead views (markup only; data modules are mocked).
import { describe, it, expect, vi } from 'vitest';
import {
  addDays, isIsoDate, localIsoDate, followUpState, isDue, sortLeads, filterLeads, dueLeads,
  summarizeLeads, timelineFor, readLeadFields, readInteractionFields, isMissingTable,
  leadTypeLabel, leadStatusLabel,
} from '../src/shared/leads.js';

const TODAY = '2026-03-10';
const lead = (over) => ({
  id: over.id || Math.random().toString(36).slice(2),
  name: 'Lead', lead_type: 'seller', status: 'new', next_follow_up_on: null,
  last_contacted_at: null, updated_at: '2026-03-01T00:00:00Z', ...over,
});

describe('dates', () => {
  it('addDays does calendar math across month ends, leap years and DST', () => {
    expect(addDays('2026-03-07', 1)).toBe('2026-03-08');
    expect(addDays('2026-03-08', 1)).toBe('2026-03-09'); // US DST starts 2026-03-08
    expect(addDays('2026-11-01', 7)).toBe('2026-11-08'); // DST ends
    expect(addDays('2026-12-31', 1)).toBe('2027-01-01');
    expect(addDays('2028-02-28', 1)).toBe('2028-02-29');
  });
  it('isIsoDate rejects junk and impossible dates', () => {
    expect(isIsoDate('2026-02-28')).toBe(true);
    expect(isIsoDate('2026-02-30')).toBe(false);
    expect(isIsoDate('2026-2-3')).toBe(false);
    expect(isIsoDate('tomorrow')).toBe(false);
    expect(isIsoDate(null)).toBe(false);
  });
  it('localIsoDate uses local calendar fields, not UTC', () => {
    expect(localIsoDate(new Date(2026, 0, 5, 23, 30))).toBe('2026-01-05');
  });
});

describe('follow-up state', () => {
  it('classifies overdue / today / upcoming / none', () => {
    expect(followUpState(lead({ next_follow_up_on: '2026-03-09' }), TODAY)).toBe('overdue');
    expect(followUpState(lead({ next_follow_up_on: TODAY }), TODAY)).toBe('today');
    expect(followUpState(lead({ next_follow_up_on: '2026-03-11' }), TODAY)).toBe('upcoming');
    expect(followUpState(lead({}), TODAY)).toBe(null);
  });
  it('ignores closed and lost leads', () => {
    expect(followUpState(lead({ status: 'closed', next_follow_up_on: '2026-03-01' }), TODAY)).toBe(null);
    expect(isDue(lead({ status: 'lost', next_follow_up_on: '2026-03-01' }), TODAY)).toBe(false);
  });
  it('sorts overdue, today, upcoming, none, then closed', () => {
    const rows = [
      lead({ id: 'closed', status: 'closed', next_follow_up_on: '2026-01-01' }),
      lead({ id: 'none' }),
      lead({ id: 'up2', next_follow_up_on: '2026-03-20' }),
      lead({ id: 'up1', next_follow_up_on: '2026-03-12' }),
      lead({ id: 'today', next_follow_up_on: TODAY }),
      lead({ id: 'od2', next_follow_up_on: '2026-03-08' }),
      lead({ id: 'od1', next_follow_up_on: '2026-03-01' }),
    ];
    expect(sortLeads(rows, TODAY).map(l => l.id)).toEqual(['od1', 'od2', 'today', 'up1', 'up2', 'none', 'closed']);
    expect(dueLeads(rows, TODAY).map(l => l.id)).toEqual(['od1', 'od2', 'today']);
  });
});

describe('filterLeads', () => {
  const rows = [
    lead({ id: 'a', lead_type: 'investor', status: 'new', next_follow_up_on: '2026-03-01' }),
    lead({ id: 'b', lead_type: 'seller', status: 'nurturing' }),
    lead({ id: 'c', lead_type: 'investor', status: 'closed' }),
  ];
  const ids = (f) => filterLeads(rows, f, TODAY).map(l => l.id);
  it('defaults to open leads', () => expect(ids({})).toEqual(['a', 'b']));
  it('"all" includes closed', () => expect(ids({ status: 'all' })).toEqual(['a', 'b', 'c']));
  it('filters by type and status', () => {
    expect(ids({ type: 'investor', status: 'all' })).toEqual(['a', 'c']);
    expect(ids({ status: 'closed' })).toEqual(['c']);
  });
  it('filters to due now', () => expect(ids({ due: 'due' })).toEqual(['a']));
});

describe('summarizeLeads', () => {
  it('counts by type and status, overdue and due today', () => {
    const s = summarizeLeads([
      lead({ lead_type: 'investor', status: 'new', next_follow_up_on: '2026-03-01', last_contacted_at: '2026-02-01' }),
      lead({ lead_type: 'investor', status: 'contacted', next_follow_up_on: TODAY, last_contacted_at: '2026-03-02' }),
      lead({ lead_type: 'mortgage', status: 'closed', next_follow_up_on: '2026-03-01' }),
    ], TODAY);
    expect(s.total).toBe(3);
    expect(s.open).toBe(2);
    expect(s.byType).toEqual({ investor: 2, seller: 0, first_time_buyer: 0, mortgage: 1 });
    expect(s.byStatus.closed).toBe(1);
    expect(s.overdue).toHaveLength(1);
    expect(s.dueToday).toBe(1);
    expect(s.lastContact).toBe('2026-03-02');
  });
});

describe('timelineFor', () => {
  it('returns one lead’s interactions newest first', () => {
    const rows = [
      { id: '1', lead_id: 'x', occurred_on: '2026-03-01', created_at: '1' },
      { id: '2', lead_id: 'y', occurred_on: '2026-03-05', created_at: '1' },
      { id: '3', lead_id: 'x', occurred_on: '2026-03-04', created_at: '1' },
      { id: '4', lead_id: 'x', occurred_on: '2026-03-04', created_at: '2' },
    ];
    expect(timelineFor(rows, 'x').map(i => i.id)).toEqual(['4', '3', '1']);
  });
});

describe('form readers', () => {
  const getter = (obj) => (k) => (k in obj ? obj[k] : null);
  it('readLeadFields trims, nulls empties and validates', () => {
    expect(readLeadFields(getter({ name: '  Ana  ', lead_type: 'investor', status: 'new', phone: '', email: ' ', next_follow_up_on: '2026-03-11' })))
      .toEqual({ name: 'Ana', lead_type: 'investor', status: 'new', phone: null, email: null, source: null, notes: null, last_contacted_at: null, next_follow_up_on: '2026-03-11' });
    expect(() => readLeadFields(getter({ name: ' ', lead_type: 'investor' }))).toThrow(/name/);
    expect(() => readLeadFields(getter({ name: 'A', lead_type: 'renter' }))).toThrow(/type/);
    expect(() => readLeadFields(getter({ name: 'A', lead_type: 'seller', status: 'won' }))).toThrow(/status/);
    expect(() => readLeadFields(getter({ name: 'A', lead_type: 'seller', email: 'nope' }))).toThrow(/email/);
    expect(() => readLeadFields(getter({ name: 'A', lead_type: 'seller', phone: '<b>' }))).toThrow(/Phone/);
    expect(() => readLeadFields(getter({ name: 'A', lead_type: 'seller', next_follow_up_on: '2026-02-30' }))).toThrow(/date/);
  });
  it('readInteractionFields defaults the date to today and requires a lead', () => {
    expect(readInteractionFields(getter({ lead_id: 'L1', kind: 'text', note: ' hi ', occurred_on: '', follow_up_on: '' }), TODAY))
      .toEqual({ lead_id: 'L1', occurred_on: TODAY, kind: 'text', note: 'hi', follow_up_on: null });
    expect(() => readInteractionFields(getter({ lead_id: '' }), TODAY)).toThrow(/lead/);
    expect(() => readInteractionFields(getter({ lead_id: 'L', kind: 'fax' }), TODAY)).toThrow();
  });
});

describe('isMissingTable', () => {
  it('detects PostgREST / Postgres missing-table errors only', () => {
    expect(isMissingTable({ code: 'PGRST205', message: 'Could not find the table public.leads' })).toBe(true);
    expect(isMissingTable({ code: '42P01', message: 'relation "public.leads" does not exist' })).toBe(true);
    expect(isMissingTable({ code: '42501', message: 'permission denied' })).toBe(false);
    expect(isMissingTable(null)).toBe(false);
  });
  it('labels fall back to the raw value', () => {
    expect(leadTypeLabel('first_time_buyer')).toBe('First-time buyer');
    expect(leadStatusLabel('appointment_set')).toBe('Appointment set');
    expect(leadStatusLabel('mystery')).toBe('mystery');
  });
});

// ---------------------------------------------------------------------------
// Views
// ---------------------------------------------------------------------------
const XSS = '<img src=x onerror=alert(1)>';
const mState = vi.hoisted(() => ({ m: { leads: [], interactions: [], leadsAvailable: true } }));
vi.mock('../src/mentee/data.js', () => mState);
vi.mock('../src/mentor/data.js', () => ({}));

const views = await import('../src/mentee/views/leads.js');
const { renderLeadsSummary } = await import('../src/mentor/views/menteeDetail.js');

const dom = (html) => { const d = document.createElement('div'); d.innerHTML = html; return d; };

describe('mentee lead views', () => {
  const setLeads = (leads, interactions = []) => {
    mState.m.leads = leads;
    mState.m.interactions = interactions;
    mState.m.leadsAvailable = true;
  };

  it('escapes lead fields everywhere (list, detail, form, log, home card)', () => {
    const l = lead({ id: 'L1', name: XSS, source: XSS, notes: XSS, phone: '555', email: 'a@b.co', next_follow_up_on: '2026-03-01' });
    setLeads([l], [{ id: 'I1', lead_id: 'L1', occurred_on: '2026-03-02', kind: 'call', note: XSS, created_at: 'x' }]);
    for (const html of [views.leadsScreen(TODAY), views.leadDetailScreen('L1', TODAY), views.leadFormScreen('L1', TODAY),
      views.logInteractionScreen('L1', TODAY), views.followUpsCard(TODAY)]) {
      const d = dom(html);
      expect(d.querySelector('img')).toBeNull();
      expect(d.querySelector('[onerror]')).toBeNull();
    }
  });

  it('highlights overdue and due-today rows', () => {
    setLeads([
      lead({ id: 'o', next_follow_up_on: '2026-03-01' }),
      lead({ id: 't', next_follow_up_on: TODAY }),
      lead({ id: 'u', next_follow_up_on: '2026-04-01' }),
    ]);
    const d = dom(views.leadsScreen(TODAY));
    const rows = [...d.querySelectorAll('[data-lead-row]')];
    expect(rows.map(r => r.dataset.leadRow)).toEqual(['overdue', 'today', 'upcoming']);
    expect(rows[0].className).toMatch(/border-red-500/);
    expect(rows[0].textContent).toMatch(/Overdue/);
    expect(rows[1].textContent).toMatch(/Due today/);
  });

  it('applies list filters from leadFilters', () => {
    setLeads([lead({ id: 'a', lead_type: 'investor' }), lead({ id: 'b', lead_type: 'seller' })]);
    views.leadFilters.type = 'seller';
    try {
      expect(dom(views.leadsScreen(TODAY)).querySelectorAll('[data-lead-row]')).toHaveLength(1);
    } finally {
      views.leadFilters.type = '';
    }
  });

  it('home card lists due leads with a Log link, overdue first', () => {
    setLeads([lead({ id: 't', name: 'Today', next_follow_up_on: TODAY }), lead({ id: 'o', name: 'Old', next_follow_up_on: '2026-03-02' })]);
    const d = dom(views.followUpsCard(TODAY));
    expect(d.textContent).toMatch(/Follow-ups due today/);
    expect(d.textContent).toMatch(/1 overdue/);
    expect([...d.querySelectorAll('a[href^="#log/"]')].map(a => a.getAttribute('href'))).toEqual(['#log/o', '#log/t']);
  });

  it('log form: lead picker preselected, today default, quick follow-up buttons', () => {
    setLeads([lead({ id: 'L1', name: 'Ana' }), lead({ id: 'L2', name: 'Ben' })]);
    const d = dom(views.logInteractionScreen('L2', TODAY));
    expect(d.querySelector('select[name=lead_id]').value).toBe('L2');
    expect(d.querySelector('input[name=occurred_on]').value).toBe(TODAY);
    const quick = [...d.querySelectorAll('[data-action=quick-date][data-target=interaction-follow-up]')];
    expect(quick.map(b => [b.textContent.trim(), b.dataset.date])).toEqual([
      ['Tomorrow', '2026-03-11'], ['In 3 days', '2026-03-13'], ['Next week', '2026-03-17'], ['In 2 weeks', '2026-03-24'], ['Clear', ''],
    ]);
    expect(d.querySelector('textarea[name=note]')).not.toBeNull();
    expect(d.querySelector('[data-form-error]')).not.toBeNull();
  });

  it('shows a friendly note when the tables are not there yet', () => {
    mState.m.leadsAvailable = false;
    expect(views.leadsScreen(TODAY)).toMatch(/isn’t switched on yet/);
    expect(views.followUpsCard(TODAY)).toBe('');
  });
});

describe('mentor read-only lead summary', () => {
  it('shows counts and every lead in a table, overdue first, escaped, without contact details or edit controls', () => {
    const d = dom(renderLeadsSummary([
      lead({ name: 'Closed one', lead_type: 'seller', status: 'closed', next_follow_up_on: '2026-01-01', created_at: '2026-01-05T12:00:00Z' }),
      lead({ name: XSS, lead_type: 'investor', status: 'new', next_follow_up_on: '2026-03-01', last_contacted_at: '2026-02-20', created_at: '2026-02-01T12:00:00Z', phone: '555-0100', email: 'x@y.z' }),
      lead({ name: 'Upcoming', lead_type: 'mortgage', status: 'contacted', next_follow_up_on: '2026-03-20', created_at: '2026-03-02T12:00:00Z' }),
    ], TODAY));
    expect(d.querySelector('img')).toBeNull();
    expect(d.textContent).toMatch(/Total\s+3/);
    expect(d.textContent).toMatch(/Open\s+2/);
    expect(d.textContent).toMatch(/Overdue\s+1/);
    const tableRows = [...d.querySelectorAll('[data-leads-table] [data-lead-row]')];
    expect(tableRows.map(r => r.dataset.leadRow)).toEqual(['overdue', 'upcoming', 'none']);
    expect(tableRows.map(r => r.querySelector('td').textContent.trim())).toEqual([XSS, 'Upcoming', 'Closed one']);
    expect(d.textContent).toMatch(/Investor/);
    expect(d.textContent).toMatch(/Overdue · /);
    expect(d.textContent).toMatch(/Feb 20, 2026/); // last contacted
    expect(d.textContent).toMatch(/Feb 1, 2026/);  // date added
    expect(d.querySelector('[data-leads-table] thead').textContent).toMatch(/Name/);
    expect(d.querySelector('[data-leads-table] thead').textContent).toMatch(/Date added/);
    expect(d.textContent).not.toMatch(/555-0100|x@y\.z/);
    expect(d.querySelector('form, button, [data-action], input')).toBeNull();
    // Mobile list includes the same rows (hidden visually via md:hidden, still in the DOM).
    expect(d.querySelectorAll('[data-leads-list] [data-lead-row]')).toHaveLength(3);
  });
  it('has an empty state', () => {
    expect(renderLeadsSummary([], TODAY)).toMatch(/No leads tracked yet/);
  });
});
