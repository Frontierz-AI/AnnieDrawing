import type { Item, Op } from '../../src/core';

// The organization charts of the Founderz request of 2026-11-30, in its own notation.
export const node = (id: string, value: string): Op => ({
  op: 'add',
  item: { id, kind: 'rect', text: { value } },
});
const arrow = (id: string, from: string, to: string, extra: Partial<Item> = {}): Op => ({
  op: 'add',
  item: { id, kind: 'arrow', from, to, ...extra },
});
const dashed = { style: { dash: 'dashed' as const } };

export const o1 = [
  node('ceo', 'CEO'),
  node('a', 'Finance'),
  node('b', 'Sales'),
  node('c', 'Operations'),
  arrow('x1', 'ceo', 'a'),
  arrow('x2', 'ceo', 'b'),
  arrow('x3', 'ceo', 'c'),
];
const company = [
  node('gm', 'General manager: Michel'),
  node('fin', 'Finance — director\n~20 at headquarters'),
  node('hr', 'HR — director\n~11 people'),
  node('sales', 'Sales — director\n~22 people'),
  node('ops', 'Operations — director\n~8 at HQ, plus hotel staff'),
  node('mkt', 'Marketing, customer support and sales admin\n~30 people'),
  node('adm', 'Administration — admin director\n~25 people'),
  node('legal', 'Legal — head of legal'),
  node('proc', 'Procurement'),
  node('re', 'Real estate\n~12 people'),
  node('maint', 'Maintenance'),
];
const lines = [
  arrow('a1', 'gm', 'fin'),
  arrow('a2', 'gm', 'hr'),
  arrow('a3', 'gm', 'sales'),
  arrow('a4', 'gm', 'ops'),
  arrow('a5', 'gm', 'mkt'),
  arrow('a6', 'gm', 'adm'),
  arrow('b1', 'adm', 'legal'),
  arrow('b2', 'adm', 'proc'),
  arrow('b3', 'adm', 're'),
  arrow('b4', 'adm', 'maint'),
];
export const o2 = [...company, ...lines];
export const o3 = [
  ...company,
  node('cfo', 'Group CFO'),
  node('ghr', 'Group HR'),
  arrow('d1', 'cfo', 'fin', dashed),
  arrow('d2', 'ghr', 'hr', dashed),
  ...lines,
];
const names = [
  'Finance',
  'HR',
  'Sales',
  'Marketing',
  'Operations',
  'IT',
  'Legal',
  'Procurement',
  'Customer service',
];
export const o5 = [
  node('ceo', 'CEO'),
  ...names.map((name, i) => node(`n${i}`, name)),
  ...names.map((_, i) => arrow(`x${i}`, 'ceo', `n${i}`)),
];
export const o6 = [
  node('ceo', 'CEO'),
  node('coo', 'COO'),
  node('cfo', 'CFO'),
  node('cco', 'CCO'),
  node('ops1', 'Hotels north'),
  node('ops2', 'Hotels south'),
  node('ops3', 'Maintenance'),
  node('f1', 'Accounting'),
  node('f2', 'Controlling'),
  node('c1', 'Sales'),
  node('c2', 'Marketing'),
  node('c3', 'Customer service'),
  node('c4', 'Revenue'),
  arrow('x1', 'ceo', 'coo'),
  arrow('x2', 'ceo', 'cfo'),
  arrow('x3', 'ceo', 'cco'),
  arrow('y1', 'coo', 'ops1'),
  arrow('y2', 'coo', 'ops2'),
  arrow('y3', 'coo', 'ops3'),
  arrow('y4', 'cfo', 'f1'),
  arrow('y5', 'cfo', 'f2'),
  arrow('y6', 'cco', 'c1'),
  arrow('y7', 'cco', 'c2'),
  arrow('y8', 'cco', 'c3'),
  arrow('y9', 'cco', 'c4'),
];
export const o7 = [node('it', 'IT — head of systems\n~6 people'), arrow('a7', 'gm', 'it')];
export const o8 = [
  node('ceo', 'CEO'),
  node('a', 'Finance'),
  node('b', 'Sales'),
  node('c', 'Operations'),
  node('d', 'HR'),
  arrow('x1', 'a', 'ceo'),
  arrow('x2', 'b', 'ceo'),
  arrow('x3', 'c', 'ceo'),
  arrow('x4', 'd', 'ceo'),
];

/** Every scenario as its list of batches. */
export const ORG_SCENARIOS: Record<string, Op[][]> = {
  o1: [o1],
  o2: [o2],
  o3: [o3],
  o5: [o5],
  o6: [o6],
  o7: [o2, o7],
  o8: [o8],
};
