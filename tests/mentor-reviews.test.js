import { describe, it, expect } from 'vitest';
import {
  REVIEW_CADENCE_DAYS, nextReviewAllowedAt, canSubmitReview, latestReview,
  summarizeReviews, displayReview, readMentorReviewForm,
} from '../src/shared/mentor-reviews.js';

const NOW = new Date('2026-11-30T15:00:00-06:00');

describe('cadence', () => {
  it('is 30 days', () => {
    expect(REVIEW_CADENCE_DAYS).toBe(30);
  });
  it('allows a first review', () => {
    expect(canSubmitReview([], NOW)).toBe(true);
    expect(nextReviewAllowedAt(null, NOW)).toBeNull();
  });
  it('blocks until 30 days after the latest submission', () => {
    const last = '2026-11-10T12:00:00.000Z';
    const next = nextReviewAllowedAt(last, NOW);
    expect(next.toISOString()).toBe(new Date(Date.parse(last) + 30 * 24 * 60 * 60 * 1000).toISOString());
    expect(canSubmitReview([{ created_at: last }], NOW)).toBe(false);
  });
  it('allows a review once the window has passed', () => {
    const last = '2026-10-30T15:00:00-06:00';
    expect(nextReviewAllowedAt(last, NOW)).toBeNull();
    expect(canSubmitReview([{ created_at: last }], NOW)).toBe(true);
  });
  it('uses the latest of several reviews', () => {
    const rows = [
      { created_at: '2026-09-01T00:00:00Z' },
      { created_at: '2026-11-20T00:00:00Z' },
      { created_at: '2026-08-01T00:00:00Z' },
    ];
    expect(latestReview(rows).created_at).toBe('2026-11-20T00:00:00Z');
    expect(canSubmitReview(rows, NOW)).toBe(false);
  });
});

describe('summarizeReviews', () => {
  it('returns zeros and null averages for an empty list', () => {
    expect(summarizeReviews([])).toEqual({
      count: 0, avgOverall: null, avgSupport: null, avgGuidance: null, avgResponsiveness: null,
    });
  });
  it('averages mixed named and anonymous rows to one decimal', () => {
    const rows = [
      { overall_rating: 5, support_rating: 4, guidance_rating: 5, responsiveness_rating: 4, is_anonymous: false },
      { overall_rating: 4, support_rating: 5, guidance_rating: 4, responsiveness_rating: 3, is_anonymous: true },
      { overall_rating: 4, support_rating: 4, guidance_rating: 4, responsiveness_rating: 4, is_anonymous: true },
    ];
    const s = summarizeReviews(rows);
    expect(s.count).toBe(3);
    expect(s.avgOverall).toBe(4.3);
    expect(s.avgSupport).toBe(4.3);
    expect(s.avgGuidance).toBe(4.3);
    expect(s.avgResponsiveness).toBe(3.7);
  });
});

describe('displayReview', () => {
  const mentees = [{ id: 'a', fullName: 'Alice Aviles' }];
  it('shows the mentee name and is linkable when mentee_id is present', () => {
    const d = displayReview({
      id: 'r1', mentee_id: 'a', is_anonymous: false, overall_rating: 5,
      comment: 'Great', created_at: '2026-11-01T00:00:00Z',
    }, { mentees });
    expect(d.author).toBe('Alice Aviles');
    expect(d.linkable).toBe(true);
    expect(d.menteeId).toBe('a');
  });
  it('hides the name and is not linkable when mentee_id is null (assigned mentor view)', () => {
    const d = displayReview({
      id: 'r2', mentee_id: null, is_anonymous: true, overall_rating: 2, comment: 'secret',
    }, { mentees });
    expect(d.author).toBe('Anonymous mentee');
    expect(d.linkable).toBe(false);
    expect(d.menteeId).toBeNull();
  });
  it('never links a row with a missing mentee_id, even if is_anonymous is false', () => {
    const d = displayReview({ id: 'r3', mentee_id: null, is_anonymous: false }, { mentees });
    expect(d.linkable).toBe(false);
    expect(d.author).toBe('Anonymous mentee');
  });
  it('shows the name for a moderating admin when mentee_id is present on an anonymous row', () => {
    const d = displayReview({
      id: 'r4', mentee_id: 'a', is_anonymous: true, overall_rating: 3,
    }, { mentees });
    expect(d.author).toBe('Alice Aviles');
    expect(d.isAnonymous).toBe(true);
    expect(d.linkable).toBe(true);
  });
});

describe('readMentorReviewForm', () => {
  const fd = (over = {}) => (k) => (k in over ? over[k] : undefined);
  it('reads required ratings, optional comment, and default-off anonymity', () => {
    expect(readMentorReviewForm(fd({
      overall_rating: '5', support_rating: '4', guidance_rating: '3', responsiveness_rating: '2',
      comment: '  Keep going  ',
    }))).toEqual({
      overall_rating: 5, support_rating: 4, guidance_rating: 3, responsiveness_rating: 2,
      comment: 'Keep going', is_anonymous: false,
    });
  });
  it('treats a checked anonymous box as true and an empty comment as null', () => {
    expect(readMentorReviewForm(fd({
      overall_rating: 1, support_rating: 1, guidance_rating: 1, responsiveness_rating: 1,
      is_anonymous: 'on', comment: '   ',
    })).is_anonymous).toBe(true);
    expect(readMentorReviewForm(fd({
      overall_rating: 1, support_rating: 1, guidance_rating: 1, responsiveness_rating: 1,
    })).comment).toBeNull();
  });
  it('rejects a missing rating', () => {
    expect(() => readMentorReviewForm(fd({
      overall_rating: '5', support_rating: '4', guidance_rating: '3',
    }))).toThrow(/1 to 5/);
  });
});
