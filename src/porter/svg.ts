import { CARD_CORNER } from '../core/defaults';
import { hiddenIds, PageGeometry, visibleItems } from '../geo/page';
import { visualBounds } from '../geo/visual';
import { union } from '../geo/fit';
import { hostnameOf, normalizeHref, parseVideo } from '../core/links';
import { labelRows } from '../core/textFit';
import { richTextRows } from './richSvg';
import type { AnnieDoc, Box, ExportOptions, Item } from '../core/types';
import {
  boxCorners,
  boxFromPoints,
  centerOf,
  connectorLabel,
  itemBounds,
  labelLines,
  markGeometry,
  routeConnector,
} from '../geo/index';
import { markBlend, markMarkup } from '../stage/mark';
import { createKindRegistry, type KindDef } from '../kinds/registry';
import {
  color,
  esc,
  fontFamily,
  fonts,
  fontSize,
  headsMarkup,
  shapeMarkup,
  labelColor,
  round,
} from '../stage/paint';

export interface SVGExportOptions extends ExportOptions {
  theme?: 'light' | 'dark';
  bounds?: Box;
  kinds?: KindDef[];
}
function textMarkup(item: Item, theme: 'light' | 'dark', box?: Box): string {
  if (!item.text?.value) return '';
  const size = fontSize(item.text);
  const layout = box ? undefined : labelRows(item, item.text);
  const align = layout?.align ?? 'center';
  const anchor = align === 'center' ? 'middle' : align;
  const attributes = `font-family="${esc(fontFamily(item.text.font))}" font-size="${size}" text-anchor="${anchor}" fill="${esc(labelColor(item, theme))}"`;
  if (layout && item.text.format === 'md')
    return `<text ${attributes}>${richTextRows(layout)}</text>`;
  const lines = layout
    ? layout.laid.map((row) => row.runs.map((run) => run.text).join(''))
    : labelLines(item.text);
  const lineHeight = layout?.laid[0]?.h ?? size * 1.25;
  const x = layout?.anchor ?? box!.x + box!.w / 2;
  const y = (layout?.laid[0]?.top ?? box!.y + (box!.h - lines.length * lineHeight) / 2) + size;
  const label = box
    ? `<rect x="${box.x}" y="${box.y}" width="${box.w}" height="${box.h}" rx="5" fill="${color('paper', theme)}"/>`
    : '';
  return `${label}<text x="${x}" y="${y}" ${attributes}>${lines.map((line, index) => `<tspan x="${x}" dy="${index ? lineHeight : 0}">${esc(line) || '&#160;'}</tspan>`).join('')}</text>`;
}

function fitLine(value: string, width: number, size: number): string {
  const max = Math.max(1, Math.floor(width / (size * 0.52)));
  const text = value.trim();
  return text.length <= max ? text : `${text.slice(0, Math.max(1, max - 1))}…`;
}

function hrefLine(href?: string): string {
  const url = normalizeHref(href);
  if (!url) return '';
  try {
    const parsed = new URL(url);
    const path = decodeURIComponent(parsed.pathname).replace(/\/$/, '');
    const line = `${hostnameOf(url)}${path}`;
    return parsed.search && line.length < 36 ? `${line}${parsed.search}` : line;
  } catch {
    return url.replace(/^https?:\/\//, '').replace(/\/$/, '');
  }
}

function cardTitle(item: Item, href?: string): string {
  const written = item.text?.value?.trim() || item.name?.trim();
  if (written && written.toLowerCase() !== item.kind) return written;
  if (href) {
    const name = hostnameOf(href).split('.')[0] ?? '';
    if (name) return name[0].toUpperCase() + name.slice(1);
  }
  return item.kind === 'video' ? 'Video' : 'Link';
}

function cardLink(href: string | undefined, inner: string): string {
  const url = normalizeHref(href);
  return url
    ? `<a href="${esc(url)}" target="_blank" rel="noopener noreferrer" style="text-decoration:none">${inner}</a>`
    : inner;
}

function cardExport(item: Item, theme: 'light' | 'dark', doc: AnnieDoc, index: number): string {
  const r = Math.min(item.style?.corner ?? CARD_CORNER, item.w / 2, item.h / 2);
  const w = item.w,
    h = item.h,
    uid = `adx${index}`,
    face = fonts.sans,
    href = item.href,
    title = cardTitle(item, href),
    url = hrefLine(href),
    pad = Math.max(10, Math.min(14, w * 0.04));
  const clip = `<defs><clipPath id="${uid}p"><rect width="${w}" height="${h}" rx="${r}"/></clipPath></defs>`;
  if (item.kind === 'video') {
    const video = parseVideo(href);
    const provider = video?.provider === 'vimeo' ? 'Vimeo' : video ? 'YouTube' : '';
    const play = Math.min(w, h) * 0.11,
      poster = h >= 96 ? h * 0.58 : h,
      cx = w / 2 + play * 0.06,
      cy = h / 2;
    const label = fitLine(title, w - pad * 2, 15);
    const source = fitLine(url, w - pad * 2, 12);
    return `${clip}<defs>
        <linearGradient id="${uid}g" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="#16494c"/><stop offset="1" stop-color="#103639"/></linearGradient>
        <radialGradient id="${uid}s" cx="50%" cy="50%" r="58%"><stop offset="0" stop-color="#05D9AB" stop-opacity=".2"/><stop offset="1" stop-color="#103639" stop-opacity="0"/></radialGradient>
        <linearGradient id="${uid}c" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#103639" stop-opacity="0"/><stop offset="1" stop-color="#103639" stop-opacity=".92"/></linearGradient>
      </defs>${cardLink(
        href,
        `<g clip-path="url(#${uid}p)">
        <rect width="${w}" height="${h}" fill="url(#${uid}g)"/><rect width="${w}" height="${h}" fill="url(#${uid}s)"/>
        <circle cx="${round(w / 2)}" cy="${round(cy)}" r="${round(play * 1.7)}" fill="#fff" fill-opacity=".1"/>
        <path d="M${round(cx - play * 0.36)} ${round(cy - play * 0.7)}L${round(cx + play * 0.7)} ${round(cy)}L${round(cx - play * 0.36)} ${round(cy + play * 0.7)}Z" fill="#fff"/>
        ${h >= 96 ? `<rect y="${round(poster)}" width="${w}" height="${round(h - poster)}" fill="url(#${uid}c)"/>` : ''}
        ${provider && h >= 120 ? `<text x="${pad}" y="${pad + 10}" fill="#05D9AB" font-family="${esc(face)}" font-size="11" font-weight="700">${provider}</text>` : ''}
        <text x="${pad}" y="${h - (source ? 28 : 16)}" fill="#fff" font-family="${esc(face)}" font-size="15" font-weight="700">${esc(label)}</text>
        ${source ? `<text x="${pad}" y="${h - 12}" fill="#B6C5C1" font-family="${esc(face)}" font-size="12">${esc(source)}</text>` : ''}
      </g>`,
      )}`;
  }
  const mediaH = h >= 118 ? Math.min(h * 0.48, h - 62) : 0;
  const media = item.media ? doc.media[item.media] : undefined;
  const mark = title.trim().slice(0, 1).toUpperCase() || '•';
  const preview = !mediaH
    ? ''
    : media
      ? `<image width="${w}" height="${mediaH}" href="${esc(media.src)}" preserveAspectRatio="xMidYMid slice"/>`
      : `<rect width="${w}" height="${mediaH}" fill="#8F93F914"/><text x="${w / 2}" y="${mediaH / 2 + 11}" text-anchor="middle" fill="#8F93F9" font-family="${esc(face)}" font-size="${Math.min(34, mediaH * 0.28)}" font-weight="700">${esc(mark)}</text>`;
  const body = mediaH ? mediaH + 20 : 24;
  const label = fitLine(title, w - pad * 2, 15);
  const source = fitLine(url, w - pad * 2, 12);
  const note =
    item.description && h - mediaH > 78 ? fitLine(item.description, w - pad * 2, 12) : '';
  const edge = theme === 'dark' ? '#ffffff14' : '#10363914';
  return `${clip}${cardLink(
    href,
    `<g clip-path="url(#${uid}p)">
      <rect width="${w}" height="${h}" fill="${color('paper', theme)}"/>${preview}
      <text x="${pad}" y="${body}" fill="${color('ink', theme)}" font-family="${esc(face)}" font-size="15" font-weight="700">${esc(label)}</text>
      ${source ? `<text x="${pad}" y="${body + 18}" fill="${color('slate', theme)}" font-family="${esc(face)}" font-size="12">${esc(source)}</text>` : ''}
      ${note ? `<text x="${pad}" y="${body + 36}" fill="${color('slate', theme)}" font-family="${esc(face)}" font-size="12">${esc(note)}</text>` : ''}
    </g><rect width="${w}" height="${h}" rx="${r}" fill="none" stroke="${edge}"/>`,
  )}`;
}

/** Create a portable SVG without scripts, foreignObject, or a DOM dependency. */
export function exportSVG(doc: AnnieDoc, items: Item[], options: SVGExportOptions = {}): string {
  const theme = options.theme ?? 'light';
  const kinds = createKindRegistry(options.kinds);
  const resolveOutline = (item: Item) => kinds.get(item.kind)?.outline?.(item);
  const selected = visibleItems(items);
  const ids = new Set(selected.map((item) => item.id));
  const owner = new Map<string, PageGeometry>();
  const hidden = new Set<string>();
  for (const page of doc.pages) {
    const lookup = PageGeometry.from(page.items);
    for (const id of hiddenIds(lookup.values())) hidden.add(id);
    for (const id of lookup.keys()) if (ids.has(id)) owner.set(id, lookup);
  }
  let standalone: PageGeometry | undefined;
  const geometry = (item: Item) => owner.get(item.id) ?? (standalone ??= PageGeometry.from(items));
  const seen = new Set<string>();
  const visible = selected.filter((item) => {
    if (seen.has(item.id) || hidden.has(item.id)) return false;
    if (item.kind === 'mark' && (hidden.has(item.target!) || !markGeometry(item, geometry(item))))
      return false;
    seen.add(item.id);
    return true;
  });
  const tag = (item: Item, at?: Box): Box => ({
    x: at?.x ?? 0,
    y: (at?.y ?? 0) - 22,
    w: item.id.length * 6.6 + 12,
    h: 17,
  });
  const content =
    options.bounds ??
    (visible.length
      ? union(
          visible.map((item) => {
            const lookup = geometry(item);
            const bounds = visualBounds(item, lookup, resolveOutline);
            if (!options.labels) return bounds;
            if (item.kind === 'connector' || item.kind === 'mark')
              return union([bounds, tag(item, itemBounds(item, lookup, resolveOutline))]);
            const label = tag(item);
            const corners = boxCorners(
              { ...label, x: item.x, y: item.y + label.y },
              item.rotation,
              centerOf(item),
            );
            return union([bounds, boxFromPoints(corners)]);
          }),
        )
      : { x: 0, y: 0, w: 800, h: 600 });
  const padding = Math.max(0, options.padding ?? 32);
  const box = {
    x: content.x - padding,
    y: content.y - padding,
    w: Math.max(1, content.w + padding * 2),
    h: Math.max(1, content.h + padding * 2),
  };
  const output: string[] = [];
  for (const [itemIndex, item] of visible.entries()) {
    const lookup = geometry(item);
    let markup = '';
    const definition = kinds.get(item.kind);
    const connector =
      item.kind === 'connector' ? routeConnector(item, lookup, resolveOutline) : undefined;
    const mark = item.kind === 'mark' ? markGeometry(item, lookup) : undefined;
    if (definition?.toSVG) {
      const custom = definition.toSVG(item, {
        doc,
        theme,
        color: (value) => color(value, theme),
        escape: esc,
      });
      markup = typeof custom === 'string' ? custom : new XMLSerializer().serializeToString(custom);
    } else if (
      ['rect', 'ellipse', 'diamond', 'note', 'line', 'path', 'connector'].includes(item.kind)
    ) {
      markup = shapeMarkup(item, theme, `export_${itemIndex}`, connector?.d);
      if (connector || item.kind === 'line')
        markup += headsMarkup(
          connector?.points ??
            (
              item.points ?? [
                [0, 0],
                [item.w, item.h],
              ]
            ).map(([x, y]) => ({ x, y })),
          item,
          theme,
        );
    } else if (mark) {
      const { x, y, w, h, rotation } = mark.frame,
        blend = markBlend(item, theme);
      markup = `<g transform="translate(${x} ${y}) rotate(${rotation} ${w / 2} ${h / 2})"${blend ? ` style="mix-blend-mode:${blend}"` : ''}>${markMarkup(item, mark.shapes, theme)}</g>`;
    } else if (item.kind === 'image') {
      const media = item.media ? doc.media[item.media] : undefined;
      const radius = Math.min(item.style?.corner ?? CARD_CORNER, item.w / 2, item.h / 2);
      const clip = `export_clip_${itemIndex}`;
      if (media) {
        const clipped =
          item.crop && item.crop.w > 0 && item.crop.h > 0
            ? `<svg width="${item.w}" height="${item.h}" viewBox="${item.crop.x} ${item.crop.y} ${item.crop.w} ${item.crop.h}" preserveAspectRatio="none" overflow="hidden"><image width="${media.w}" height="${media.h}" href="${esc(media.src)}" preserveAspectRatio="none"/></svg>`
            : `<image width="${item.w}" height="${item.h}" href="${esc(media.src)}" preserveAspectRatio="none"/>`;
        markup = `<defs><clipPath id="${clip}"><rect width="${item.w}" height="${item.h}" rx="${radius}"/></clipPath></defs><g clip-path="url(#${clip})">${clipped}</g>`;
      } else {
        // Pending, missing, or not embeddable: a labeled box in place of the picture.
        const label = fitLine(item.name ?? 'Image', item.w - 24, 13),
          progress =
            item.pending === true && typeof item.progress === 'number' ? item.progress : -1;
        markup = `<rect width="${item.w}" height="${item.h}" rx="${radius}" fill="${color('slate', theme)}" fill-opacity=".14" stroke="#8F93F9" stroke-dasharray="5 4"/>${progress >= 0 ? `<rect x="${radius / 2}" y="${item.h - 6}" width="${round((item.w - radius) * progress)}" height="4" rx="2" fill="${color('teal', theme)}"/>` : ''}<text x="${item.w / 2}" y="${item.h / 2 + 5}" text-anchor="middle" fill="${color('ink', theme)}" font-family="${esc(fonts.sans)}" font-size="13">${esc(label)}</text>`;
      }
    } else if (item.kind === 'video' || item.kind === 'link') {
      markup = cardExport(item, theme, doc, itemIndex);
    } else if (!['text', 'group'].includes(item.kind)) {
      markup = `<rect width="${item.w}" height="${item.h}" rx="8" fill="${color('paper', theme)}" stroke="#8F93F9" stroke-dasharray="5 4"/><text x="12" y="24" fill="${color('ink', theme)}" font-family="${esc(fonts.sans)}" font-size="14">${esc(item.kind === 'html' ? 'HTML content' : `Unknown kind: ${item.kind}`)}</text>`;
    }
    if (item.kind !== 'video' && item.kind !== 'link')
      markup += textMarkup(item, theme, connector && connectorLabel(item, lookup, resolveOutline));
    if (options.labels) {
      const { x, y, w, h } = tag(
        item,
        connector?.bounds ?? (mark ? itemBounds(item, lookup) : undefined),
      );
      markup += `<rect x="${x}" y="${y}" width="${w}" height="${h}" rx="4" fill="#103639"/><text x="${x + 6}" y="${y + 12}" fill="#FFFFFF" font-family="monospace" font-size="10">${esc(item.id)}</text>`;
    }
    const transform =
      connector || mark
        ? ''
        : `translate(${item.x} ${item.y}) rotate(${item.rotation ?? 0} ${item.w / 2} ${item.h / 2})`;
    const group = `<g data-ad-id="${esc(item.id)}" data-ad-kind="${esc(item.kind)}"${transform ? ` transform="${transform}"` : ''}${item.style?.opacity !== undefined ? ` opacity="${item.style.opacity}"` : ''}><title>${esc(item.name ?? item.text?.value ?? item.kind)}</title>${markup}</g>`;
    output.push(group);
  }
  const background =
    options.background === false
      ? ''
      : color(typeof options.background === 'string' ? options.background : 'paper', theme);
  return `<svg xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink" width="${box.w}" height="${box.h}" viewBox="${box.x} ${box.y} ${box.w} ${box.h}" role="img" aria-label="${esc(doc.meta.title)}"><title>${esc(doc.meta.title)}</title>${background ? `<rect x="${box.x}" y="${box.y}" width="${box.w}" height="${box.h}" fill="${esc(background)}"/>` : ''}${output.join('')}</svg>`;
}
