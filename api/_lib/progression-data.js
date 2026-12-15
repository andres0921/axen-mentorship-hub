// Build renderer input from the JSON returned by public.form_delivery_context().

function ts(row) {
  return `${row.date || ''}T${row.created_at || ''}`;
}

// ctx: form_delivery_context() result. audience: 'mentor' | 'mentee'.
export function pdfDataFromContext(ctx, audience) {
  const base = {
    audience,
    mentee: ctx.mentee || {},
    mentor: ctx.mentor || {},
    closedRequired: ctx.graduation_closed_required || 4,
  };
  switch (ctx.form_type) {
    case 'check_in': {
      const c = ctx.source || {};
      const history = Array.isArray(ctx.history) ? ctx.history : [];
      const earlier = history
        .filter(h => h.id !== c.id && ts(h) < ts(c))
        .filter(h => audience !== 'mentee' || h.shared_with_mentee)
        .sort((a, b) => ts(b).localeCompare(ts(a)));
      return {
        ...base,
        checkIn: c,
        // Mentor-only notes are only ever passed to the mentor copy.
        privateNotes: audience === 'mentor' ? (ctx.private || {}) : null,
        previous: earlier[0] || null,
      };
    }
    case 'kickoff': return { ...base, kickoff: ctx.source || {} };
    case 'graduation': return { ...base, graduation: ctx.source || {} };
    case 'escalation': return { ...base, escalation: ctx.source || {} };
    default: throw new Error(`Unknown form type: ${ctx.form_type}`);
  }
}

// Can this recipient get this form at all?
// Returns null if allowed, otherwise a skip reason.
export function deliverySkipReason(delivery, ctx) {
  if (!ctx || !ctx.source) return 'form no longer exists';
  const role = delivery.recipient_role;
  if (ctx.form_type === 'escalation' && role === 'mentee') return 'escalations are never shared with the mentee';
  if (ctx.form_type === 'check_in' && role === 'mentee' && !ctx.source.shared_with_mentee) return 'check-in is not shared with the mentee';
  if (ctx.form_type === 'graduation' && ctx.source.status !== 'approved') return 'graduation is not approved';
  return null;
}

// Recipient email for a delivery, or null.
export function recipientEmail(role, ctx) {
  if (role === 'mentor') return (ctx.mentor && ctx.mentor.email) || null;
  const m = ctx.mentee || {};
  if (m.portal_access && m.portal_access !== 'active') return null;
  return m.email || m.mentee_login_email || null;
}
