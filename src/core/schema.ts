import * as v from 'valibot';
export const LIMITS = {
  maxBatch: 1000,
  maxItems: 50000,
  maxCoordinate: 1000000,
  maxTextLength: 100000,
  maxDepth: 32,
  maxPoints: 100000,
  maxMediaLength: 20000000,
  maxHistory: 100,
  maxSessionLog: 500,
  maxJsonDepth: 104,
  maxTableRows: 200,
  maxTableColumns: 50,
  maxCellLength: 2000,
} as const;
/** Default labeled PNG for vision tools: 32-color indexed, 240 KiB budget. */
export const VISION_PNG = { colors: 32, maxBytes: 245760 } as const;
const finite = v.pipe(v.number(), v.finite());
const coordinate = v.pipe(
  finite,
  v.minValue(-LIMITS.maxCoordinate),
  v.maxValue(LIMITS.maxCoordinate),
);
const dimension = v.pipe(finite, v.minValue(0), v.maxValue(LIMITS.maxCoordinate));
const id = v.pipe(v.string(), v.minLength(1), v.maxLength(160));
const text = v.pipe(v.string(), v.maxLength(LIMITS.maxTextLength));
const progress = v.pipe(finite, v.minValue(0), v.maxValue(1));
const cell = v.pipe(v.string(), v.maxLength(LIMITS.maxCellLength));
const tableRows = v.pipe(
  v.array(v.pipe(v.array(cell), v.maxLength(LIMITS.maxTableColumns))),
  v.minLength(1),
  v.maxLength(LIMITS.maxTableRows),
);
const markType = v.picklist(['highlight', 'underline', 'circle', 'box']);
const phrase = v.pipe(text, v.minLength(1));
export const PointSchema = v.object({ x: coordinate, y: coordinate });
export const BoxSchema = v.object({ x: coordinate, y: coordinate, w: dimension, h: dimension });
export const StyleSchema = v.object({
  stroke: v.optional(v.string()),
  strokeWidth: v.optional(v.pipe(dimension, v.maxValue(1000))),
  dash: v.optional(v.picklist(['solid', 'dashed', 'dotted'])),
  fill: v.optional(v.string()),
  fillMode: v.optional(v.picklist(['solid', 'tint', 'hatch'])),
  corner: v.optional(dimension),
  opacity: v.optional(v.pipe(finite, v.minValue(0), v.maxValue(1))),
});
export const TextSchema = v.object({
  value: text,
  align: v.optional(v.picklist(['start', 'center', 'end'])),
  valign: v.optional(v.picklist(['top', 'middle', 'bottom'])),
  size: v.optional(
    v.union([v.picklist(['s', 'm', 'l', 'xl']), v.pipe(finite, v.minValue(1), v.maxValue(1000))]),
  ),
  font: v.optional(v.picklist(['sans', 'serif', 'mono', 'hand'])),
  format: v.optional(v.picklist(['plain', 'md'])),
});
const record = v.record(v.string(), v.unknown());
export const EndpointSchema = v.union([
  id,
  v.object({
    item: id,
    side: v.optional(v.picklist(['auto', 'top', 'right', 'bottom', 'left'])),
    anchor: v.optional(
      v.tuple([
        v.pipe(finite, v.minValue(0), v.maxValue(1)),
        v.pipe(finite, v.minValue(0), v.maxValue(1)),
      ]),
    ),
  }),
  PointSchema,
]);
function itemSchema(label: v.GenericSchema): v.GenericSchema {
  const schema: v.GenericSchema = v.lazy(() =>
    v.looseObject({
      id: v.optional(id),
      kind: v.pipe(v.string(), v.minLength(1), v.maxLength(100)),
      x: v.optional(coordinate),
      y: v.optional(coordinate),
      w: v.optional(dimension),
      h: v.optional(dimension),
      rotation: v.optional(coordinate),
      style: v.optional(StyleSchema),
      text: v.optional(label),
      locked: v.optional(v.boolean()),
      hidden: v.optional(v.boolean()),
      name: v.optional(text),
      data: v.optional(record),
      children: v.optional(v.array(schema)),
      points: v.optional(
        v.pipe(
          v.array(
            v.tupleWithRest([coordinate, coordinate], v.pipe(finite, v.minValue(0), v.maxValue(1))),
          ),
          v.maxLength(LIMITS.maxPoints),
        ),
      ),
      from: v.optional(EndpointSchema),
      to: v.optional(EndpointSchema),
      route: v.optional(v.picklist(['straight', 'elbow', 'curve'])),
      heads: v.optional(
        v.object({
          start: v.optional(v.picklist(['none', 'arrow', 'dot'])),
          end: v.optional(v.picklist(['none', 'arrow', 'dot'])),
        }),
      ),
      waypoints: v.optional(v.array(v.tuple([coordinate, coordinate]))),
      trunk: v.optional(v.boolean()),
      target: v.optional(id),
      mark: v.optional(markType),
      match: v.optional(phrase),
      closed: v.optional(v.boolean()),
      autoWidth: v.optional(v.boolean()),
      rows: v.optional(tableRows),
      header: v.optional(v.boolean()),
      media: v.optional(id),
      pending: v.optional(v.boolean()),
      progress: v.optional(progress),
      fitMedia: v.optional(v.boolean()),
      crop: v.optional(BoxSchema),
      href: v.optional(text),
      description: v.optional(text),
      html: v.optional(text),
      mount: v.optional(id),
    }),
  );
  return schema;
}
/** A stored item. */
export const ItemSchema = itemSchema(TextSchema);
/** Label input on `apply`: a plain string is stored as `{ value }`, like the `rectangle` alias. */
const TextInputSchema = v.union([text, TextSchema]);
/** An item sent to `apply`. Same as `ItemSchema`, except `text` may be a plain string. */
export const NewItemSchema = itemSchema(TextInputSchema);
export const PatchSchema = v.looseObject({
  children: v.optional(v.array(NewItemSchema)),
  x: v.optional(coordinate),
  y: v.optional(coordinate),
  w: v.optional(dimension),
  h: v.optional(dimension),
  rotation: v.optional(coordinate),
  style: v.optional(StyleSchema),
  text: v.optional(v.union([text, v.partial(TextSchema)])),
  href: v.optional(text),
  description: v.optional(text),
  data: v.optional(record),
  from: v.optional(EndpointSchema),
  to: v.optional(EndpointSchema),
  rows: v.optional(tableRows),
  header: v.optional(v.boolean()),
  cells: v.optional(v.record(v.pipe(v.string(), v.regex(/^\d+,\d+$/)), cell)),
  target: v.optional(id),
  mark: v.optional(markType),
  match: v.optional(phrase),
  media: v.optional(id),
  pending: v.optional(v.boolean()),
  progress: v.optional(progress),
});
export const PlacementSchema = v.object({
  rightOf: v.optional(id),
  leftOf: v.optional(id),
  above: v.optional(id),
  below: v.optional(id),
  inside: v.optional(id),
  near: v.optional(id),
  gap: v.optional(dimension),
  align: v.optional(v.picklist(['start', 'middle', 'end'])),
});
export const MediaSchema = v.object({
  mime: v.pipe(v.string(), v.regex(/^image\/(png|jpeg|gif|webp|avif|svg\+xml)$/)),
  w: dimension,
  h: dimension,
  src: v.pipe(v.string(), v.maxLength(LIMITS.maxMediaLength)),
});
export const PageSchema = v.object({
  id,
  name: text,
  background: v.optional(v.string()),
  items: v.array(ItemSchema),
});
export const DocumentSchema = v.object({
  format: v.literal('anniedrawing'),
  version: v.literal(2),
  meta: v.looseObject({ title: text, modified: v.optional(v.string()) }),
  pages: v.pipe(v.array(PageSchema), v.minLength(1)),
  media: v.record(v.string(), MediaSchema),
});
export const OpSchema = v.variant('op', [
  v.object({
    op: v.literal('add'),
    item: NewItemSchema,
    page: v.optional(id),
    parent: v.optional(id),
    index: v.optional(v.pipe(v.number(), v.integer(), v.minValue(0))),
    place: v.optional(PlacementSchema),
  }),
  v.object({ op: v.literal('set'), id, patch: PatchSchema }),
  v.object({ op: v.literal('remove'), id }),
  v.object({
    op: v.literal('order'),
    id,
    to: v.union([
      v.picklist(['front', 'back', 'forward', 'backward']),
      v.pipe(v.number(), v.integer(), v.minValue(0)),
    ]),
  }),
  v.object({
    op: v.literal('reparent'),
    id,
    parent: v.nullable(id),
    index: v.optional(v.pipe(v.number(), v.integer(), v.minValue(0))),
  }),
  v.object({
    op: v.literal('page.add'),
    index: v.optional(v.pipe(v.number(), v.integer(), v.minValue(0))),
    page: v.object({
      id: v.optional(id),
      name: text,
      background: v.optional(v.string()),
      items: v.optional(v.array(NewItemSchema)),
    }),
  }),
  v.object({
    op: v.literal('page.set'),
    id,
    patch: v.object({ name: v.optional(text), background: v.optional(v.string()) }),
  }),
  v.object({ op: v.literal('page.remove'), id }),
  v.object({
    op: v.literal('meta.set'),
    patch: v.looseObject({ title: v.optional(text), modified: v.optional(v.string()) }),
  }),
  v.object({ op: v.literal('media.set'), id, media: MediaSchema }),
  v.object({ op: v.literal('media.remove'), id }),
]);
export const OpsSchema = v.pipe(v.array(OpSchema), v.maxLength(LIMITS.maxBatch));
export const QuerySchema = v.object({
  kind: v.optional(v.union([v.string(), v.array(v.string())])),
  /** JSON tools send a string; the JavaScript Query type also accepts RegExp. */
  text: v.optional(v.string()),
  within: v.optional(BoxSchema),
  connectedTo: v.optional(id),
  direction: v.optional(v.picklist(['in', 'out', 'both'])),
  inside: v.optional(id),
  data: v.optional(record),
  hidden: v.optional(v.boolean()),
  locked: v.optional(v.boolean()),
  page: v.optional(id),
});
export const DescribeSchema = v.object({
  scope: v.optional(v.picklist(['doc', 'page', 'selection', 'viewport'])),
  detail: v.optional(v.picklist(['brief', 'normal', 'full'])),
  relations: v.optional(v.boolean()),
  freeSpace: v.optional(v.boolean()),
  maxItems: v.optional(v.pipe(v.number(), v.integer(), v.minValue(1), v.maxValue(10000))),
  selection: v.optional(v.array(id)),
  page: v.optional(id),
  since: v.optional(v.pipe(v.number(), v.finite())),
});
export function assertSafeJSON(value: unknown, depth = 0, seen = new Set<unknown>()): void {
  if (depth > LIMITS.maxJsonDepth)
    throw new Error(`Document data exceeds maximum nesting depth ${LIMITS.maxJsonDepth}.`);
  if (
    value === undefined ||
    value === null ||
    typeof value === 'boolean' ||
    typeof value === 'string'
  )
    return;
  if (typeof value === 'number') {
    if (!Number.isFinite(value)) throw new Error('All numbers must be finite.');
    return;
  }
  if (typeof value !== 'object') throw new Error('Document values must be plain JSON data.');
  if (seen.has(value)) throw new Error('Circular document data is not supported.');
  const proto = Object.getPrototypeOf(value);
  if (!Array.isArray(value) && proto !== Object.prototype && proto !== null)
    throw new Error('Document values must be plain JSON objects.');
  seen.add(value);
  for (const [key, child] of Object.entries(value)) {
    if (['__proto__', 'prototype', 'constructor'].includes(key))
      throw new Error(`Unsafe property ${key}.`);
    assertSafeJSON(child, depth + 1, seen);
  }
  seen.delete(value);
}

export function issueMessage(issues: v.BaseIssue<unknown>[], prefix = ''): string {
  return issues
    .map((issue) => {
      let path = prefix;
      for (const part of issue.path ?? [])
        path +=
          part.type === 'array' ? `[${String(part.key)}]` : `${path ? '.' : ''}${String(part.key)}`;
      return `${path || 'value'}: ${issue.message}`;
    })
    .join('; ');
}

export function schemaError(
  schema: v.GenericSchema,
  value: unknown,
  prefix = '',
): string | undefined {
  const result = v.safeParse(schema, value);
  return result.success ? undefined : issueMessage(result.issues, prefix);
}
