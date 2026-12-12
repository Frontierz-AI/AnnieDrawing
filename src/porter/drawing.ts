import type { AnnieDoc, ExportFormat, Item } from '../core/types';
import { VISION_PNG } from '../core/schema';
import { inlineMedia } from './inline';
import { exportSVG, type SVGExportOptions } from './svg';

export async function exportDrawing(
  source: AnnieDoc,
  items: Item[],
  format: Exclude<ExportFormat, 'json'>,
  options: SVGExportOptions,
) {
  if (format !== 'svg' || options.embedImages)
    source = { ...source, media: await inlineMedia(source.media, items, options.onWarning) };
  const svg = exportSVG(source, items, options);
  if (format === 'svg') return svg;
  const { exportRaster } = await import('./png');
  const vision = format === 'png' && options.labels === true;
  return exportRaster(svg, {
    format,
    scale: options.scale ?? 2,
    maxSide: options.maxSide,
    maxBytes: options.maxBytes ?? (vision ? VISION_PNG.maxBytes : undefined),
    quality: options.quality,
    colors: options.colors ?? (vision ? VISION_PNG.colors : undefined),
  });
}
