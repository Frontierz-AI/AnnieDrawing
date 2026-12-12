import { layoutRichText, parseRichText, richLineWidth, type TextLine } from './richText';
import type { Item, ItemText, Op, Placement } from './types';

/** Shapes whose label is laid out inside the box. */
export const LABEL_BOX_KINDS = new Set(['rect', 'ellipse', 'diamond', 'note', 'text']);

/** Average glyph width as a fraction of font size. Generous for the default hand stack. */
export const TEXT_ADVANCE = 0.62;
/** Comfortable wrap width inside the padding. Standalone text uses the 600 default. */
const MAX_INNER = 320;
const TEXT_MAX_INNER = 600;
const FONT_PX = { s: 14, m: 18, l: 26, xl: 36 } as const;

export function textFontSize(text?: ItemText): number {
  return typeof text?.size === 'number' ? text.size : FONT_PX[text?.size ?? 'm'];
}

export function wrapPlainText(
  value: string,
  width: number,
  fontPx: number,
  advance = TEXT_ADVANCE,
): string[] {
  // The epsilon keeps a line exactly as wide as `width` on one row despite float rounding.
  const maxChars = Math.max(1, Math.floor(width / (fontPx * advance) + 1e-6));
  const result: string[] = [];
  for (const paragraph of value.split('\n')) {
    if (!paragraph) {
      result.push('');
      continue;
    }
    let line = '';
    for (const word of paragraph.split(/\s+/)) {
      if (line && line.length + word.length + 1 > maxChars) {
        result.push(line);
        line = '';
      }
      let remaining = word;
      while (remaining.length > maxChars) {
        if (line) {
          result.push(line);
          line = '';
        }
        result.push(remaining.slice(0, maxChars));
        remaining = remaining.slice(maxChars);
      }
      line += `${line ? ' ' : ''}${remaining}`;
    }
    result.push(line);
  }
  return result;
}

function boxMetrics(kind: string): { pad: number; innerRatio: number; lineHeight: number } {
  return {
    pad: kind === 'note' ? 20 : kind === 'text' ? 0 : 12,
    innerRatio: kind === 'diamond' ? 0.6 : kind === 'ellipse' ? 0.7 : 1,
    lineHeight: kind === 'note' ? 1.5 : 1.35,
  };
}

function innerSize(kind: string, w: number, h: number): { w: number; h: number } {
  const { pad, innerRatio } = boxMetrics(kind);
  return innerRatio === 1
    ? { w: Math.max(0, w - pad * 2), h: Math.max(0, h - pad * 2) }
    : { w: w * innerRatio, h: h * innerRatio };
}

function boxFromInner(kind: string, innerW: number, innerH: number): { w: number; h: number } {
  const { pad, innerRatio } = boxMetrics(kind);
  return innerRatio === 1
    ? { w: innerW + pad * 2, h: innerH + pad * 2 }
    : { w: innerW / innerRatio, h: innerH / innerRatio };
}

// A painted glyph is narrower than the conservative advance used to size a new shape.
export const PAINT_ADVANCE = 0.53;

/** The SVG and headless marks share row wrapping, baselines, and alignment. */
export function labelRows(item: Item, text: ItemText) {
  const size = textFontSize(text);
  const { pad, innerRatio, lineHeight } = boxMetrics(item.kind);
  const width = innerSize(item.kind, item.w, item.h).w;
  const xPad = innerRatio === 1 ? pad : (item.w - width) / 2;
  const yPad = item.kind === 'ellipse' ? xPad : item.kind === 'diamond' ? 0 : pad;
  const align = text.align ?? (item.kind === 'text' ? 'start' : 'center');
  const anchor = align === 'start' ? xPad : align === 'end' ? item.w - xPad : item.w / 2;
  const parsed =
    text.format === 'md'
      ? parseRichText(text.value)
      : text.value.split('\n').map((line): TextLine => ({ kind: 'p', runs: [{ text: line }] }));
  const rows = layoutRichText(parsed, width, size, PAINT_ADVANCE);
  const total = rows.reduce((sum, row) => sum + row.size * lineHeight, 0);
  let top =
    text.valign === 'top'
      ? yPad
      : text.valign === 'bottom'
        ? item.h - yPad - total
        : (item.h - total) / 2;
  const laid = rows.map((row) => {
    const h = row.size * lineHeight;
    const positioned = { ...row, top, h };
    top += h;
    return positioned;
  });
  return { size, align, anchor, parsed, laid };
}

/** Minimum box that can hold `text` for a labeled shape, wrapping long lines. */
export function labeledBoxSize(
  kind: string,
  text: ItemText,
  w = 0,
  h = 0,
  wrapAtWidth = false,
): { w: number; h: number } {
  const fontPx = textFontSize(text);
  const { lineHeight } = boxMetrics(kind);
  const value = text.value;
  const rich = text.format === 'md' ? parseRichText(value) : undefined;
  const unconstrained = rich
    ? rich.reduce((most, line) => Math.max(most, richLineWidth(line, fontPx, TEXT_ADVANCE)), 1)
    : Math.max(1, ...value.split('\n').map((line) => line.length * fontPx * TEXT_ADVANCE));
  const provided = innerSize(kind, w, h);
  const cap = kind === 'text' ? TEXT_MAX_INNER : MAX_INNER;
  const wrapInner = Math.min(
    unconstrained,
    wrapAtWidth && provided.w > 0 ? provided.w : Math.max(cap, provided.w),
  );
  const contentH = rich
    ? layoutRichText(rich, wrapInner, fontPx, TEXT_ADVANCE).reduce(
        (sum, row) => sum + row.size * lineHeight,
        0,
      )
    : wrapPlainText(value, wrapInner, fontPx).length * fontPx * lineHeight;
  const innerH = Math.max(fontPx * lineHeight, contentH);
  return boxFromInner(kind, wrapInner, innerH);
}

/**
 * The smallest box for a plain label that wraps at no more than `maxInner` px: the narrowest width
 * that keeps the line count the cap gives, so long labels wrap into even lines instead of one wide
 * line and a short one. `md` labels and kinds whose text area is not the whole box use
 * {@link labeledBoxSize}.
 */
export function compactLabeledBoxSize(
  kind: string,
  text: ItemText,
  maxInner: number,
): { w: number; h: number } {
  const { innerRatio, lineHeight } = boxMetrics(kind);
  if (text.format === 'md' || innerRatio !== 1) return labeledBoxSize(kind, text);
  const fontPx = textFontSize(text),
    glyph = fontPx * TEXT_ADVANCE;
  const longest = (lines: string[]) => Math.max(1, ...lines.map((line) => line.length));
  const lines = (chars: number) => wrapPlainText(text.value, chars * glyph, fontPx);
  const capChars = Math.max(1, Math.floor(maxInner / glyph + 1e-6));
  const count = lines(capChars).length;
  let low = 1,
    high = Math.min(capChars, longest(lines(capChars)));
  while (low < high) {
    const mid = Math.floor((low + high) / 2);
    if (lines(mid).length <= count) high = mid;
    else low = mid + 1;
  }
  const wrapped = lines(high);
  return boxFromInner(
    kind,
    Math.ceil(longest(wrapped) * glyph),
    Math.max(1, wrapped.length) * fontPx * lineHeight,
  );
}

/**
 * Default gap when a `text` item is sent with `place` relative to another `text` item: one line of
 * the larger text. Undefined for any other pair and for placement the caller did not send.
 */
export function textPlaceGap(
  item: Item,
  place: Placement,
  items: Item[],
  sent: Op,
): number | undefined {
  if (sent.op !== 'add' || !(sent.place ?? (sent.item as { place?: unknown }).place)) return;
  const target = place.below ?? place.above ?? place.rightOf ?? place.leftOf;
  const other = item.kind === 'text' && target ? items.find((e) => e.id === target) : undefined;
  if (other?.kind !== 'text') return undefined;
  return Math.ceil(Math.max(textFontSize(item.text), textFontSize(other.text)) * 1.35);
}

/**
 * Grow a labeled box so stored w/h can hold its text. Never shrinks, except that `fitTextHeight`
 * gives a `text` item sent without `h` the height of its lines, as browser measuring does.
 */
export function growLabeledBox(item: Item, fitTextHeight = false): void {
  if (!LABEL_BOX_KINDS.has(item.kind) || !item.text?.value.trim()) return;
  const fit = labeledBoxSize(item.kind, item.text, item.w, item.h);
  item.w = Math.max(item.w, Math.ceil(fit.w));
  item.h =
    fitTextHeight && item.kind === 'text' ? Math.ceil(fit.h) : Math.max(item.h, Math.ceil(fit.h));
}

export function growAgentLabeledTree(item: Item, fitTextHeight = false): void {
  growLabeledBox(item, fitTextHeight);
  item.children?.forEach((child) => growAgentLabeledTree(child));
}
