// Layout guards for the mentee portal redesign (feat/mentee-portal-redesign).
// Markup/CSS checks only (no layout engine in jsdom): the responsive shell,
// the fixed bottom tab bar, the "More" sheet and accessible nav state.
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const html = readFileSync(resolve(root, 'mentee/index.html'), 'utf8');
const css = readFileSync(resolve(root, 'src/mentee/portal.css'), 'utf8');
const doc = new DOMParser().parseFromString(html, 'text/html');

describe('mentee portal shell', () => {
  it('has the desktop sidebar, the mobile top bar and the bottom tab bar', () => {
    expect(doc.getElementById('portal-sidebar')).not.toBeNull();
    expect(doc.getElementById('portal-header')).not.toBeNull();
    expect(doc.getElementById('tabbar')).not.toBeNull();
  });

  it('keeps the bottom tab bar fixed to the bottom of the viewport', () => {
    const block = css.match(/\.mentee-portal \.mp-tabbar \{[^}]*\}/);
    expect(block).not.toBeNull();
    expect(block[0]).toMatch(/position:\s*fixed/);
    expect(block[0]).toMatch(/bottom:\s*0/);
  });

  it('shows five thumb-friendly tabs on phones, with More opening a dialog', () => {
    const tabs = [...doc.querySelectorAll('#tabbar [data-tab]')].map(t => t.dataset.tab);
    expect(tabs).toEqual(['home', 'checkin', 'leads', 'sessions', 'more']);
    const more = doc.getElementById('tab-more');
    expect(more.getAttribute('aria-controls')).toBe('more-sheet');
    expect(more.getAttribute('aria-expanded')).toBe('false');
    const sheet = doc.getElementById('more-sheet');
    expect(sheet.getAttribute('role')).toBe('dialog');
    expect(sheet.getAttribute('aria-modal')).toBe('true');
    expect([...sheet.querySelectorAll('a[data-tab]')].map(a => a.getAttribute('href')))
      .toEqual(['#feedback', '#mentor-feedback', '#help', '#account']);
  });

  it('lists every section in the desktop sidebar', () => {
    const links = [...doc.querySelectorAll('#portal-sidebar a[data-tab]')].map(a => a.dataset.tab);
    expect(links).toEqual(['home', 'checkin', 'leads', 'sessions', 'feedback', 'help', 'account']);
  });

  it('has no duplicate ids and no inline handlers', () => {
    const ids = [...doc.querySelectorAll('[id]')].map(el => el.id);
    expect(new Set(ids).size).toBe(ids.length);
    const withHandlers = [...doc.querySelectorAll('*')]
      .filter(el => [...el.attributes].some(a => /^on/i.test(a.name)));
    expect(withHandlers).toHaveLength(0);
  });

  it('respects reduced-motion preferences', () => {
    expect(css).toMatch(/prefers-reduced-motion: reduce/);
  });
});
