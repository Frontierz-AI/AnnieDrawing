import { signal } from '@preact/signals-core';
import { kindsSince } from './core/catalog';
import type { KindCatalogSnapshot } from './core/catalog';
import { CARD_CORNER, clone, sizeOf } from './core/defaults';
import { itemId, mediaId } from './core/ids';
import { LIMITS, VISION_PNG } from './core/schema';
import { createDoc } from './core/doc';
import type { LinkPreview } from './core/links';
import { lockedItems } from './core/locks';
import { isOverlay } from './core/mark';
import { clipboardText } from './core/clipboard';
import { applyDraft, copyItems, detachMissingEndpoints, translateItem } from './core/item';
import type {
  AgentLayout,
  AgentPresenceOptions,
  AnnieDoc,
  ApplyIssue,
  ApplyOptions,
  ApplyResult,
  Box,
  BoardPointer,
  ChangeEvent,
  ChangeLog,
  DescribeOptions,
  DocModel,
  ExportFormat,
  ExportOptions,
  Item,
  LensState,
  MediaLoadEvent,
  Op,
  Point,
  Query,
  Scope,
  Style,
  ViewCause,
  ViewEvent,
} from './core/types';
import { Stage } from './stage/stage';
import { chartIds } from './geo/trunk';
import {
  SpatialIndex,
  boundsOf as geometryBounds,
  flattenItems,
  itemBounds,
  rotatePoint,
  simplifyStroke,
} from './geo/index';
import { getKinds, type KindDef } from './kinds/index';
import { exportSVG } from './porter/svg';
import { exportRaster } from './porter/png';
import { ANNIE_MIME, exportJSON } from './porter/json';
import { mountUI, type UiOptions } from './ui/index';
export type { UiOptions, UiExportFormat } from './ui/index';
import { openAutosave, type SaveEvent } from './input/autosave';
import { measureText } from './input/measure';
import { fillText } from './stage/richText';
import { cellAt, tableRows } from './core/table';
import { cursorForTool } from './input/cursors';
import type { PasteHost } from './input/urlPaste';

export interface BoardOptions {
  doc?: AnnieDoc;
  /** Used when origin starts with `agent:` and apply() omits agentName. */
  agentName?: string;
  /**
   * `shared` (default): undo/redo walk every origin.
   * `hidden`: default undo/redo skip origins that start with `agent:`.
   */
  agentHistory?: 'shared' | 'hidden';
  /** Default `layout` for agent batches. `auto` when omitted; `none` keeps per-node placement. */
  agentLayout?: AgentLayout;
  /**
   * After an agent arrival, `fit` frames the whole current page and `created` flies to what
   * the batch created unless it is already in view. Default `fit`.
   */
  agentReveal?: 'none' | 'fit' | 'created';
  /** Lowest zoom a `created` reveal uses; larger work shows its top-left part. Default 0.6. */
  agentRevealMinZoom?: number;
  /** Used when origin starts with `agent:` and place.gap is omitted. Default 32. */
  agentPlaceGap?: number;
  agentPresence?: boolean | AgentPresenceOptions;
  readonly?: boolean;
  /** `'light'` when omitted, `'dark'`, or `'auto'` for `prefers-color-scheme`. */
  theme?: 'light' | 'dark' | 'auto';
  /** `false` omits chrome. An object keeps the tools and sets the header. Default `true`. */
  ui?: boolean | UiOptions;
  kinds?: KindDef[];
  autosaveKey?: string;
  /** Register on `window.__anniedrawing`. Default false. The local demo sets true. */
  exposeGlobal?: boolean;
  allowedImageOrigins?: string[];
  sanitizeHTML?: (html: string) => string;
  unfurl?: false | ((url: string) => Promise<LinkPreview | undefined>);
}
type Events = {
  change: ChangeEvent;
  select: string[];
  view: ViewEvent;
  follow: boolean;
  presented: { ids: string[]; origin: string };
  tool: string;
  page: string;
  save: SaveEvent;
  /** An image item's picture loaded or failed in this browser. Fires again after each repaint of the picture. */
  media: MediaLoadEvent;
};
type Drag = {
  kind: 'pan' | 'move' | 'resize' | 'rotate' | 'marquee' | 'draw' | 'erase';
  pointer: number;
  start: Point;
  screen: Point;
  last: Point;
  original: Item[];
  ids: string[];
  camera: LensState;
  handle?: string;
  item?: Item;
  points?: [number, number, number?][];
  moved: boolean;
  alt?: boolean;
};
const shortcuts: Record<string, string> = {
  v: 'select',
  h: 'hand',
  r: 'rect',
  o: 'ellipse',
  d: 'diamond',
  l: 'line',
  a: 'connector',
  p: 'path',
  t: 'text',
  n: 'note',
  e: 'eraser',
};

/** A camera reveal waiting for the presentation: ids, a whole-page fit, or a whole chart. */
interface Reveal {
  ids: string[];
  fit: boolean;
  chart?: boolean;
}

/** Browser editor: document session, pointer input, and the public Board API. */
export class Board {
  readonly host: HTMLElement;
  /** @internal Renderer. Use `view` and documented Board methods. */
  readonly stage: Stage;
  readonly model: DocModel;
  readonly ready: Promise<void>;
  readonly readonly: boolean;
  readonly agentName?: string;
  readonly selectionSignal = signal<string[]>([]);
  readonly toolSignal = signal('select');
  readonly drafts = new Map<string, Partial<Item>>();
  /** Drawing tools fill paper; compact JSON omits fill and treats missing fill as none. */
  defaultStyle: Style = { stroke: 'ink', strokeWidth: 2, fill: 'paper', corner: CARD_CORNER };
  grid = true;
  pageId: string;
  private document: AnnieDoc;
  private spatial = new SpatialIndex();
  private geometryLookup = new Map<string, Item>();
  private hiddenGeometry = new Set<string>();
  private lockedGeometry = new Set<string>();
  private listeners = new Map<keyof Events, Set<(event: never) => void>>();
  private cleanup: (() => void)[] = [];
  private uiCleanup?: () => void;
  private frame = 0;
  private drag?: Drag;
  private rect: DOMRect;
  private space = false;
  private clipboard: Item[] = [];
  private pointers = new Map<number, Point>();
  private observedPointer?: {
    client: Point;
    page: Point;
    pageId: string;
    type: string;
    at: number;
  };
  private pointerInside = false;
  private pinch?: { distance: number; zoom: number; center: Point; anchor: Point };
  private editor?: HTMLElement;
  private finishEditor?: (save?: boolean) => void;
  private longPressTimer?: ReturnType<typeof setTimeout>;
  private lastTouchTap?: { at: number; screen: Point };
  private touchDoubleAt = 0;
  private enteredGroup?: string;
  private destroyed = false;
  private themeValue: 'light' | 'dark' | 'auto';
  private drawPreview?: Item;
  private previewDocument?: AnnieDoc;
  private previewBase?: AnnieDoc;
  private observer: ResizeObserver;
  private unfurl?: false | ((url: string) => Promise<LinkPreview | undefined>);
  private agentReveal: 'none' | 'fit' | 'created';
  private revealMinZoom: number;
  private following = true;
  private pendingReveal?: Reveal;
  private revealed?: Reveal;

  constructor(host: HTMLElement, options: BoardOptions = {}) {
    this.host = host;
    this.readonly = options.readonly ?? false;
    this.agentName = options.agentName?.trim() || undefined;
    this.agentReveal = options.agentReveal ?? 'fit';
    this.revealMinZoom = Math.min(1, options.agentRevealMinZoom ?? 0.6);
    this.model = createDoc(options.doc, {
      readonly: this.readonly,
      allowedImageOrigins: options.allowedImageOrigins,
      kinds: [...getKinds(), ...(options.kinds ?? [])],
      sanitizeHTML: options.sanitizeHTML,
      agentHistory: options.agentHistory,
      agentLayout: options.agentLayout,
      agentPlaceGap: options.agentPlaceGap,
    });
    this.document = this.model.toJSON({ compact: false });
    this.pageId = this.document.pages[0].id;
    this.themeValue = options.theme ?? 'light';
    this.unfurl = options.unfurl;
    this.stage = new Stage(host, {
      agentPresence: options.agentPresence,
      theme: this.themeValue,
      kinds: options.kinds,
      sanitizeHTML: options.sanitizeHTML,
      onMedia: (event) => this.emit('media', event),
      onMarks: () => this.refreshGeometry(),
    });
    this.updateCursor();
    this.refreshGeometry();
    this.rect = this.stage.root.getBoundingClientRect();
    this.stage.root.dataset.adBoard = '';
    this.cleanup.push(
      this.model.on('change', (event) => {
        this.document = this.model.toJSON({ compact: false });
        if (!this.document.pages.some((page) => page.id === this.pageId))
          this.pageId = this.document.pages[0].id;
        this.refreshGeometry();
        // Some engines fire no blur when a remote edit removes the item being edited.
        const editing = this.editor?.closest<HTMLElement>('[data-ad-id]')?.dataset.adId;
        if (this.editor && (!editing || !this.get(editing))) this.finishEditor?.(false);
        if (
          (this.drag &&
            ['move', 'resize', 'rotate', 'erase'].includes(this.drag.kind) &&
            this.drag.ids.some((id) => this.isLocked(id))) ||
          (this.editor &&
            this.isLocked(this.editor.closest<HTMLElement>('[data-ad-id]')?.dataset.adId ?? ''))
        )
          this.cancel();
        this.select(this.selection.filter((id) => !!this.get(id)));
        this.schedule();
        this.emit('change', event);
      }),
    );
    this.cleanup.push(
      this.stage.lens.onChange((state) => {
        this.schedule();
        const unfollow = state.cause === 'user' && this.following;
        if (unfollow) this.following = false;
        this.emit('view', state);
        if (unfollow) this.emit('follow', false);
      }),
    );
    const bind = <K extends keyof HTMLElementEventMap>(
      name: K,
      handler: (event: HTMLElementEventMap[K]) => void,
      opts?: AddEventListenerOptions,
    ) => {
      this.stage.root.addEventListener(name, handler as EventListener, opts);
      this.cleanup.push(() =>
        this.stage.root.removeEventListener(name, handler as EventListener, opts),
      );
    };
    bind('pointerenter', this.observePointer);
    bind('pointerdown', this.observePointer);
    bind('pointermove', this.observePointer);
    bind('pointerleave', this.releasePointer);
    bind('pointercancel', this.releasePointer);
    bind('pointerup', (event) => {
      this.observePointer(event);
      if (event.pointerType !== 'mouse') this.releasePointer();
    });
    bind('pointerdown', this.pointerDown);
    bind('pointermove', this.pointerMove);
    bind('pointerup', this.pointerUp);
    bind('pointercancel', this.pointerCancel);
    bind('wheel', this.wheel, { passive: false });
    bind('keydown', this.keyDown);
    bind('keyup', (e) => {
      if (e.code === 'Space') {
        this.space = false;
        this.updateCursor();
      }
    });
    bind('dblclick', this.doubleClick);
    bind('contextmenu', (e) => {
      if (this.isUI(e.target)) return;
      e.preventDefault();
      const targetId = (e.target as Element).closest<HTMLElement>('[data-ad-id]')?.dataset.adId;
      this.openContext(this.point(e), targetId);
    });
    bind('copy', this.copyEvent);
    bind('cut', this.cutEvent);
    bind('paste', this.pasteEvent);
    bind('dragover', (e) => {
      if (!this.readonly && !this.isUI(e.target)) {
        e.preventDefault();
        if (e.dataTransfer) e.dataTransfer.dropEffect = 'copy';
      }
    });
    bind('drop', this.drop);
    bind('focusin', (e) => {
      const item = (e.target as HTMLElement).closest<HTMLElement>('[data-ad-id]');
      if (item && e.target === item && !this.drag) this.select([item.dataset.adId!]);
    });
    const release = () => {
      this.releasePointer();
      this.space = false;
      this.finishEditor?.(true);
      this.cancel();
      this.updateCursor();
    };
    window.addEventListener('blur', release);
    this.cleanup.push(() => window.removeEventListener('blur', release));
    const hidePointer = () => {
      if (this.host.ownerDocument.hidden) this.releasePointer();
    };
    this.host.ownerDocument.addEventListener('visibilitychange', hidePointer);
    this.cleanup.push(() =>
      this.host.ownerDocument.removeEventListener('visibilitychange', hidePointer),
    );
    this.observer = new ResizeObserver(() => {
      this.rect = this.stage.root.getBoundingClientRect();
      this.schedule();
    });
    this.observer.observe(this.stage.root);
    const scroll = () => {
      this.rect = this.stage.root.getBoundingClientRect();
    };
    window.addEventListener('scroll', scroll, true);
    this.cleanup.push(() => window.removeEventListener('scroll', scroll, true));
    if (options.ui !== false)
      this.uiCleanup = mountUI(this, typeof options.ui === 'object' ? options.ui : {});
    this.render();
    this.view.fit();
    if (options.exposeGlobal) {
      window.__anniedrawing ??= [];
      window.__anniedrawing.push(this);
    }
    this.ready =
      options.autosaveKey && !this.readonly
        ? openAutosave(this, options.autosaveKey)
        : Promise.resolve();
  }
  get selection() {
    return [...this.selectionSignal.value];
  }
  /** Read the human cursor, or the last point after leaving/touch release. */
  getPointer(): BoardPointer | null {
    const observed = this.observedPointer;
    if (this.destroyed || !observed || observed.pageId !== this.pageId) return null;
    const rect = this.stage.root.getBoundingClientRect();
    const inside =
      this.pointerInside &&
      rect.width > 0 &&
      rect.height > 0 &&
      observed.client.x >= rect.left &&
      observed.client.x < rect.right &&
      observed.client.y >= rect.top &&
      observed.client.y < rect.bottom;
    const point = inside
      ? this.stage.lens.toPage({
          x: observed.client.x - rect.left,
          y: observed.client.y - rect.top,
        })
      : observed.page;
    return {
      ...point,
      pageId: observed.pageId,
      inside,
      pointerType: observed.type,
      ageMs: Math.max(0, Date.now() - observed.at),
      itemId: inside ? (this.hit(point, true)?.id ?? null) : null,
    };
  }
  get tool() {
    return this.toolSignal.value;
  }
  get theme() {
    return this.themeValue;
  }
  get canUndo() {
    return this.model.canUndo;
  }
  get canRedo() {
    return this.model.canRedo;
  }
  get revision() {
    return this.model.revision;
  }
  changesSince(since: number, options?: { origin?: string | 'user' | 'agent' }): ChangeLog {
    return this.model.changesSince(since, options);
  }
  get items() {
    return flattenItems(this.pageItems());
  }
  get view() {
    return this.camera('api');
  }
  /** @internal The same controls, reported as direct user input. */
  get userView() {
    return this.camera('user');
  }
  private camera(cause: ViewCause) {
    const board = this,
      lens = this.stage.lens;
    const map = <T extends Point | Box>(value: T, to: (point: Point) => Point, scale: number): T =>
      ({
        ...to({ x: value.x, y: value.y }),
        ...('w' in value ? { w: value.w * scale, h: value.h * scale } : {}),
      }) as T;
    return {
      fit(ids?: string[]) {
        lens.fit(board.boundsOf(ids), 96, cause);
      },
      flyTo(box: Box) {
        lens.flyTo(box, cause);
      },
      get zoom() {
        return lens.state.zoom;
      },
      set zoom(zoom: number) {
        board.zoomAt(zoom, { x: board.rect.width / 2, y: board.rect.height / 2 }, cause);
      },
      get center() {
        return lens.toPage({ x: board.rect.width / 2, y: board.rect.height / 2 });
      },
      set center(point: Point) {
        const zoom = lens.zoom;
        lens.set(
          { x: board.rect.width / 2 - point.x * zoom, y: board.rect.height / 2 - point.y * zoom },
          cause,
        );
      },
      /** Agent reveals move the camera only while true. User camera input sets it to false. */
      get follow() {
        return board.following;
      },
      set follow(value: boolean) {
        if (value === board.following) return;
        board.following = value;
        board.emit('follow', value);
        if (value && board.revealed) board.revealCreated(board.revealed);
      },
      /** The visible page-space box. */
      get viewport() {
        return lens.viewport();
      },
      /** Page coordinates to pixels from the board's top-left corner. */
      toScreen<T extends Point | Box>(value: T): T {
        return map(value, (point) => lens.toScreen(point), lens.zoom);
      },
      toPage<T extends Point | Box>(value: T): T {
        return map(value, (point) => lens.toPage(point), 1 / lens.zoom);
      },
    };
  }
  /** The portable document, the same copy `createDoc().toJSON()` returns. */
  toJSON(options?: { compact?: boolean }): AnnieDoc {
    return this.model.toJSON(options);
  }
  read(scope: Scope | { scope?: Scope; includeDrafts?: boolean } = 'doc'): AnnieDoc {
    const options = typeof scope === 'string' ? { scope } : scope;
    const doc = this.model.toJSON();
    if (options.includeDrafts && this.drawPreview)
      doc.pages.find((page) => page.id === this.pageId)?.items.push(clone(this.drawPreview));
    if (options.scope && options.scope !== 'doc')
      doc.pages = doc.pages.filter((page) => page.id === this.pageId);
    if (options.scope === 'selection' || options.scope === 'viewport') {
      const ids =
        options.scope === 'selection'
          ? new Set(this.selection)
          : new Set(this.items.filter((i) => !i.hidden && this.visible(i)).map((i) => i.id));
      const filter = (items: Item[]): Item[] =>
        items.flatMap((item) => (ids.has(item.id) ? [item] : filter(item.children ?? [])));
      for (const page of doc.pages) page.items = filter(page.items);
    }
    if (options.includeDrafts)
      for (const item of doc.pages.flatMap((page) => flattenItems(page.items))) {
        const next = applyDraft(item, this.drafts.get(item.id));
        Object.assign(item, next);
      }
    if (options.scope && options.scope !== 'doc') {
      const media = new Set(
        doc.pages.flatMap((page) => flattenItems(page.items)).map((item) => item.media),
      );
      doc.media = Object.fromEntries(Object.entries(doc.media).filter(([id]) => media.has(id)));
    }
    return doc;
  }
  get(id: string) {
    return this.model.get(id);
  }
  isLocked(id: string) {
    return this.lockedGeometry.has(id);
  }
  private lockedResult(index = 0): ApplyResult {
    return {
      ok: false,
      created: [],
      updated: [],
      removed: [],
      errors: [{ index, code: 'LOCKED', message: 'Unlock the selection before editing it.' }],
      warnings: [],
    };
  }
  query(selector: Query = {}) {
    return this.model.query(selector);
  }
  describe(options: DescribeOptions = {}) {
    return this.model.describe({
      ...options,
      page: options.page ?? (options.scope === 'doc' || !options.scope ? undefined : this.pageId),
      selection: options.selection ?? this.selection,
      ...(options.scope === 'viewport'
        ? {
            ids: this.items
              .filter((item) => !item.hidden && this.visible(item))
              .map((item) => item.id),
          }
        : {}),
    });
  }
  /** Built-in kinds added or last changed after `since`. Omit or pass 0 for the full catalog. */
  kindsSince(since = 0): KindCatalogSnapshot {
    return kindsSince(since);
  }
  boundsOf(ids?: string[]): Box {
    const idsSet = ids ? new Set(ids) : undefined;
    const visible = this.spatial.search({ x: -1e7, y: -1e7, w: 2e7, h: 2e7 });
    const selection = idsSet
      ? visible.filter((item) => idsSet.has(item.id))
      : visible.filter((item) => !isOverlay(item));
    return geometryBounds(selection, this.geometryLookup, this.outline);
  }
  apply(ops: Op[], options: ApplyOptions = {}): ApplyResult {
    const lockedOp = (op: Op) => {
      if (!op || typeof op !== 'object') return false;
      if (op.op === 'set' && op.patch?.locked === false && Object.keys(op.patch).length === 1)
        return false;
      return (
        (['set', 'remove', 'order', 'reparent'].includes(op.op) &&
          'id' in op &&
          this.isLocked(op.id)) ||
        ((op.op === 'add' || op.op === 'reparent') && !!op.parent && this.isLocked(op.parent))
      );
    };
    const origin = options.origin ?? 'api';
    let batch = Array.isArray(ops) ? ops : ops;
    const lockSkipped: ApplyIssue[] = [];
    if (origin === 'user' && Array.isArray(ops)) {
      const blocked = ops.flatMap((op, index) => (lockedOp(op) ? [index] : []));
      if (blocked.length && !options.lenient) return this.lockedResult(blocked[0]);
      if (blocked.length && options.lenient) {
        lockSkipped.push(
          ...blocked.map((index) => ({
            index,
            code: 'LOCKED',
            message: 'Unlock the selection before editing it.',
          })),
        );
        batch = ops.filter((_, index) => !blocked.includes(index));
        if (!batch.length)
          return {
            ok: false,
            created: [],
            updated: [],
            removed: [],
            errors: [],
            warnings: [],
            skipped: lockSkipped,
          };
      }
    }
    const prepare = (op: Op): Op => {
      if (!op || typeof op !== 'object') return op;
      if (op.op === 'add' && op.item) {
        let item = op.item;
        if (origin.startsWith('agent:') && item.kind === 'text' && item.autoWidth === undefined)
          item = { ...item, autoWidth: true };
        const label = typeof item.text === 'string' ? { value: item.text } : item.text;
        if (
          item.kind === 'text' &&
          item.autoWidth &&
          typeof label?.value === 'string' &&
          label.value.length <= LIMITS.maxTextLength
        )
          item = { ...item, ...measureText(this.host.ownerDocument, label) };
        return { ...op, item, ...(!op.page && !op.parent ? { page: this.pageId } : {}) };
      }
      if (op.op === 'set' && op.patch) {
        const item = this.get(op.id);
        if (
          item?.kind === 'text' &&
          (op.patch.autoWidth ?? item.autoWidth ?? origin.startsWith('agent:')) &&
          (op.patch.text || op.patch.autoWidth)
        ) {
          const patch = op.patch.text;
          const text = { ...item.text, ...(typeof patch === 'string' ? { value: patch } : patch) };
          if (typeof text.value === 'string' && text.value.length <= LIMITS.maxTextLength)
            return {
              ...op,
              patch: {
                ...op.patch,
                ...measureText(this.host.ownerDocument, text as { value: string }),
              },
            };
        }
      }
      return op;
    };
    const sent = Array.isArray(batch) ? batch.map(prepare) : batch;
    const lens = this.stage.lens;
    const result = this.model.apply(sent, {
      origin: 'api',
      // The agent layout sizes diagrams for what this board shows.
      ...(origin.startsWith('agent:') ? { viewport: { w: lens.width, h: lens.height } } : {}),
      ...options,
    });
    if (lockSkipped.length && Array.isArray(ops)) {
      const blocked = new Set(lockSkipped.map((issue) => issue.index));
      const kept = ops.map((_, index) => index).filter((index) => !blocked.has(index));
      const remap = (issues?: ApplyIssue[]) =>
        issues?.map((issue) => ({ ...issue, index: kept[issue.index] ?? issue.index }));
      result.errors = remap(result.errors) ?? result.errors;
      result.warnings = remap(result.warnings) ?? result.warnings;
      result.skipped = [...lockSkipped, ...(remap(result.skipped) ?? [])].sort(
        (a, b) => a.index - b.index,
      );
    }
    if (result.ok && !options.dryRun) {
      const agent = origin.startsWith('agent:');
      const reveal = options.reveal ?? (agent ? this.agentReveal : 'none');
      if (agent && result.created.length) {
        this.render();
        const name = (options.agentName ?? this.agentName)?.trim() || undefined;
        const ids = [...result.created];
        this.stage.present(
          ids,
          name,
          () => queueMicrotask(() => !this.destroyed && this.emit('presented', { ids, origin })),
          options.presentation?.durationMs,
        );
      }
      // An organization chart is revealed whole: the batch may have moved or resized boxes it did
      // not create.
      const chart =
        agent && reveal === 'created'
          ? chartIds(this.items, [...result.created, ...(result.moved ?? []), ...result.updated])
          : [];
      if (chart.length) this.queueReveal([...chart, ...result.created], false, true);
      else if (reveal !== 'none' && result.created.length)
        this.queueReveal(result.created, reveal === 'fit');
    }
    return result;
  }
  private queueReveal(ids: string[], fit: boolean, chart = false) {
    const pending = this.pendingReveal;
    this.pendingReveal = {
      ids: [...new Set([...(pending?.ids ?? []), ...ids])],
      fit: fit || !!pending?.fit,
      chart: chart || !!pending?.chart,
    };
    this.stage.whenPresentationIdle(() => this.flushReveal());
  }
  private flushReveal() {
    const target = this.pendingReveal;
    this.pendingReveal = undefined;
    if (!target?.ids.length || this.destroyed) return;
    this.revealed = target;
    if (this.following) this.revealCreated(target);
  }
  private revealCreated({ ids, fit, chart }: Reveal) {
    const lens = this.stage.lens,
      onPage = ids.flatMap((id) => this.geometryLookup.get(id) ?? []);
    if (!onPage.length) return;
    // The last batch alone can crop earlier work; frame everything on this page.
    if (fit) return lens.fit(this.boundsOf(), 96, 'agent');
    if (chart) return this.revealChart(onPage);
    const view = lens.viewport();
    if (
      lens.zoom <= 1 &&
      onPage.every((item) => {
        const box = itemBounds(item, this.geometryLookup, this.outline);
        return (
          box.x >= view.x &&
          box.y >= view.y &&
          box.x + box.w <= view.x + view.w &&
          box.y + box.h <= view.y + view.h
        );
      })
    )
      return;
    const near = new Set(onPage.map((item) => item.id));
    for (const item of onPage)
      for (const end of [item.from, item.to])
        if (end && 'item' in end && this.geometryLookup.has(end.item)) near.add(end.item);
    lens.flyTo(this.boundsOf([...near]), 'agent', [this.revealMinZoom, 1]);
  }
  /**
   * An organization chart is laid out for the viewport, so it is framed whole, below the reveal's
   * lowest zoom if need be. The camera stays when every box is already clear of the edges.
   */
  private revealChart(items: Item[]) {
    const lens = this.stage.lens,
      view = lens.viewport(),
      zoom = lens.zoom;
    // The same margins a fit keeps, so boxes under edge controls count as out of view.
    const mx = Math.min(96, (view.w * zoom * 0.3) / 2) / zoom,
      my = Math.min(96, (view.h * zoom * 0.35) / 2) / zoom;
    const inside = items.every((item) => {
      const box = itemBounds(item, this.geometryLookup, this.outline);
      return (
        box.x >= view.x + mx &&
        box.y >= view.y + my &&
        box.x + box.w <= view.x + view.w - mx &&
        box.y + box.h <= view.y + view.h - my
      );
    });
    if (zoom <= 1 && inside) return;
    lens.flyTo(this.boundsOf(items.map((item) => item.id)), 'agent', [0.05, 1]);
  }
  undo(options?: { origin?: string }) {
    this.cancel();
    return this.model.undo(options);
  }
  redo() {
    this.cancel();
    return this.model.redo();
  }
  load(doc: AnnieDoc) {
    this.cancel();
    this.pendingReveal = undefined;
    this.model.load(doc);
    this.document = this.model.toJSON({ compact: false });
    this.pageId = this.document.pages[0].id;
    this.refreshGeometry();
    this.select([]);
    this.render();
    this.view.fit();
  }
  clear() {
    this.cancel();
    this.pendingReveal = undefined;
    this.model.clear();
    this.document = this.model.toJSON({ compact: false });
    this.pageId = this.document.pages[0].id;
    this.refreshGeometry();
    this.select([]);
    this.render();
    this.view.fit();
  }
  select(ids: string[]) {
    const next = [...new Set(ids)].filter((id) => !!this.get(id));
    if (next.join(',') === this.selectionSignal.value.join(',')) return;
    this.selectionSignal.value = next;
    this.stage.setSelection(next);
    this.emit('select', next);
  }
  setTool(id: string) {
    this.cancel();
    this.toolSignal.value = id;
    this.updateCursor();
    this.emit('tool', id);
  }
  setTheme(theme: 'light' | 'dark' | 'auto') {
    this.themeValue = theme;
    this.stage.setTheme(theme);
  }
  setPage(id: string) {
    if (!this.document.pages.some((page) => page.id === id)) return;
    this.observedPointer = undefined;
    this.pointerInside = false;
    this.cancel();
    this.pendingReveal = undefined;
    this.pageId = id;
    this.refreshGeometry();
    this.enteredGroup = undefined;
    this.select([]);
    this.render();
    this.view.fit();
    this.emit('page', id);
  }
  setGrid(value: boolean) {
    this.grid = value;
    this.stage.root.classList.toggle('annie-no-grid', !value);
  }
  on<K extends keyof Events>(name: K, callback: (event: Events[K]) => void) {
    const set = this.listeners.get(name) ?? new Set();
    set.add(callback as (event: never) => void);
    this.listeners.set(name, set);
    return () => set.delete(callback as (event: never) => void);
  }
  emit<K extends keyof Events>(name: K, event: Events[K]) {
    this.listeners.get(name)?.forEach((fn) => fn(event as never));
  }
  async export(format: ExportFormat, options: ExportOptions = {}): Promise<string | Blob> {
    const doc = this.read(options.scope ?? 'page');
    if (format === 'json') {
      detachMissingEndpoints(
        doc.pages.flatMap((page) => page.items),
        this.geometryLookup,
        this.outline,
      );
      return exportJSON(doc);
    }
    const items = doc.pages.flatMap((page) => page.items).map((item) => this.get(item.id) ?? item);
    let source = this.document;
    // A rasterised SVG loads no external resources, so remote pictures travel as data URLs.
    if (
      (format !== 'svg' || options.embedImages) &&
      flattenItems(items).some((item) =>
        /^https?:/i.test(source.media[item.media ?? '']?.src ?? ''),
      )
    ) {
      const { inlineMedia } = await import('./porter/inline');
      source = { ...source, media: await inlineMedia(source.media, items, options.onWarning) };
    }
    const svg = exportSVG(source, items, {
      ...options,
      theme: this.stage.resolvedTheme,
      kinds: [...this.stage.kinds.values()],
      ...(options.scope === 'viewport' ? { bounds: this.stage.lens.viewport(), padding: 0 } : {}),
    });
    if (format === 'svg') return svg;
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
  destroy() {
    if (this.destroyed) return;
    this.destroyed = true;
    this.pendingReveal = undefined;
    this.cancel();
    cancelAnimationFrame(this.frame);
    this.observer.disconnect();
    this.cleanup.forEach((fn) => fn());
    this.uiCleanup?.();
    this.stage.destroy();
    this.listeners.clear();
    if (window.__anniedrawing)
      window.__anniedrawing = window.__anniedrawing.filter((b) => b !== this);
  }
  addCleanup(fn: () => void) {
    this.cleanup.push(fn);
  }
  focus() {
    this.stage.root.focus({ preventScroll: true });
  }
  add(kind: string, point?: Point) {
    const p = point ?? this.view.center;
    const [w, h] = sizeOf(kind);
    const result = this.apply(
      [
        {
          op: 'add',
          page: this.pageId,
          item: {
            kind,
            x: p.x - w / 2,
            y: p.y - h / 2,
            w,
            h,
            style: clone(this.defaultStyle),
            ...(kind === 'note'
              ? {
                  style: {
                    ...this.defaultStyle,
                    fill: 'moss',
                    stroke: 'none',
                    corner: CARD_CORNER,
                  },
                  text: { value: 'A little idea', size: 'l' },
                }
              : {}),
            ...(kind === 'text'
              ? {
                  autoWidth: true,
                  text: { value: 'Type something…', size: 'l' },
                  style: { fill: 'none', stroke: 'ink' },
                }
              : {}),
          },
        },
      ],
      { origin: 'user', label: `Add ${kind}` },
    );
    if (result.ok) {
      this.select(result.created);
      if (kind === 'text' || kind === 'note') this.editText(result.created[0]);
    }
    return result;
  }
  updateSelection(patch: Partial<Item>) {
    if (patch.locked === false && Object.keys(patch).length === 1) {
      const selected = new Set(this.selection),
        ids: string[] = [];
      const visit = (item: Item, inside = false): boolean => {
        inside ||= selected.has(item.id);
        let contains = false;
        for (const child of item.children ?? []) contains = visit(child, inside) || contains;
        if (item.locked && (inside || contains)) ids.push(item.id);
        return inside || contains;
      };
      this.document.pages.forEach((page) => page.items.forEach((item) => visit(item)));
      return this.apply(
        ids.map((id) => ({ op: 'set', id, patch })),
        {
          origin: 'user',
          label: 'Unlock selection',
        },
      );
    }
    return this.apply(
      this.selection.map((id) => ({ op: 'set', id, patch })),
      { origin: 'user', label: 'Change style' },
    );
  }
  deleteSelection() {
    if (this.selection.some((id) => this.isLocked(id))) return;
    const ids = this.topSelection();
    this.apply(
      ids.map((id) => ({ op: 'remove', id })),
      { origin: 'user', label: 'Delete' },
    );
    this.select([]);
    this.focus();
  }
  duplicate(offset = 24) {
    if (this.selection.some((id) => this.isLocked(id))) return this.lockedResult();
    const items = this.topSelection()
      .map((id) => this.get(id)!)
      .filter(Boolean);
    const copies = copyItems(items, offset);
    const result = this.apply(
      copies.map((item) => ({ op: 'add', item, page: this.pageId })),
      { origin: 'user', label: 'Duplicate' },
    );
    if (result.ok) this.select(copies.map((i) => i.id));
    return result;
  }
  group() {
    if (this.selection.length < 2 || this.selection.some((id) => this.isLocked(id))) return;
    const ids = this.topSelection(),
      box = this.boundsOf(ids),
      id = itemId();
    this.apply(
      [
        { op: 'add', page: this.pageId, item: { kind: 'group', id, ...box, children: [] } },
        ...ids.map((childId) => ({ op: 'reparent' as const, id: childId, parent: id })),
      ],
      { origin: 'user', label: 'Group' },
    );
    this.select([id]);
  }
  ungroup() {
    if (this.selection.some((id) => this.isLocked(id))) return;
    const ops: Op[] = [];
    for (const id of this.selection) {
      const item = this.get(id);
      if (item?.kind === 'group') {
        for (const child of item.children ?? [])
          ops.push({ op: 'reparent', id: child.id, parent: null });
        ops.push({ op: 'remove', id });
      }
    }
    this.apply(ops, { origin: 'user', label: 'Ungroup' });
    this.select([]);
  }
  align(
    mode: 'left' | 'center' | 'right' | 'top' | 'middle' | 'bottom' | 'horizontal' | 'vertical',
  ) {
    if (this.selection.some((id) => this.isLocked(id))) return;
    const items = this.topSelection()
        .map((id) => this.get(id)!)
        .filter((i) => i && !i.locked && i.kind !== 'connector'),
      visual = (item: Item) => itemBounds(item, this.geometryLookup, this.outline),
      box = geometryBounds(items, this.geometryLookup, this.outline);
    const sorted = [...items].sort((a, b) =>
      mode === 'horizontal' ? visual(a).x - visual(b).x : visual(a).y - visual(b).y,
    );
    let cursor = mode === 'horizontal' ? box.x : box.y;
    const gap =
      items.length > 1
        ? ((mode === 'horizontal' ? box.w : box.h) -
            items.reduce((s, i) => s + (mode === 'horizontal' ? visual(i).w : visual(i).h), 0)) /
          (items.length - 1)
        : 0;
    const ops = sorted.flatMap((i) => {
      const b = visual(i);
      let dx = 0,
        dy = 0;
      if (mode === 'left') dx = box.x - b.x;
      if (mode === 'center') dx = box.x + (box.w - b.w) / 2 - b.x;
      if (mode === 'right') dx = box.x + box.w - b.w - b.x;
      if (mode === 'top') dy = box.y - b.y;
      if (mode === 'middle') dy = box.y + (box.h - b.h) / 2 - b.y;
      if (mode === 'bottom') dy = box.y + box.h - b.h - b.y;
      if (mode === 'horizontal') {
        dx = cursor - b.x;
        cursor += b.w + gap;
      }
      if (mode === 'vertical') {
        dy = cursor - b.y;
        cursor += b.h + gap;
      }
      return this.movable([i.id]).map((child) => ({
        op: 'set' as const,
        id: child.id,
        patch: translateItem(child, dx, dy),
      }));
    });
    this.apply(ops, { origin: 'user', label: 'Align selection' });
  }
  async addImage(file: File, point?: Point) {
    if (this.readonly) return;
    if (!/^image\/(png|jpeg|gif|webp|avif)$/.test(file.type))
      throw new Error('Choose a PNG, JPEG, GIF, WebP or AVIF image.');
    if (file.size > 10 * 1024 * 1024) throw new Error('Images must be under 10 MB.');
    const src = await new Promise<string>((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => resolve(reader.result as string);
      reader.onerror = reject;
      reader.readAsDataURL(file);
    });
    const image = new Image();
    image.src = src;
    await image.decode();
    const scale = Math.min(1, 480 / image.width, 360 / image.height),
      w = image.width * scale,
      h = image.height * scale,
      p = point ?? this.view.center,
      id = mediaId();
    const result = this.apply(
      [
        { op: 'media.set', id, media: { src, mime: file.type, w: image.width, h: image.height } },
        {
          op: 'add',
          page: this.pageId,
          item: { kind: 'image', x: p.x - w / 2, y: p.y - h / 2, w, h, media: id, name: file.name },
        },
      ],
      { origin: 'user', label: 'Add image' },
    );
    if (result.ok) this.select(result.created);
  }
  /** Replace a video or link href. Editor helper; agents should `apply` a `set`. */
  setHref(id: string, href: string): Promise<ApplyResult> {
    return import('./input/urlPaste').then(({ updateHref }) =>
      updateHref(this.pasteHost(), id, href),
    );
  }
  private pasteHost(): PasteHost {
    return {
      pageId: this.pageId,
      items: this.items,
      destroyed: this.destroyed,
      unfurl: this.unfurl,
      view: this.view,
      host: this.host,
      apply: (ops, options) => this.apply(ops, options),
      select: (ids) => this.select(ids),
      get: (id) => this.get(id),
    };
  }
  /** Edit a label, or one table cell (`[row, column]`, default the first). */
  editText(id: string, cell: [number, number] = [0, 0]) {
    if (this.readonly || this.editor) return;
    this.render();
    const item = this.get(id);
    if (!item || this.isLocked(id)) return;
    const view = this.stage.world.querySelector<HTMLElement>(`[data-ad-id="${CSS.escape(id)}"]`);
    if (!view) return;
    const table = item.kind === 'table' ? tableRows(item) : undefined,
      cellKey = cell.join(',');
    let text = view.querySelector<HTMLElement>(
      table ? `[data-ad-cell="${cellKey}"]` : '.annie-text',
    );
    if (table && !text) return;
    if (!text) {
      text = document.createElement('div');
      text.className = 'annie-text';
      view.append(text);
    }
    text.contentEditable = 'plaintext-only';
    text.setAttribute('role', 'textbox');
    text.setAttribute('aria-label', table ? `Edit cell ${cellKey}` : 'Edit text');
    text.style.pointerEvents = 'auto';
    if (!table) text.style.display = 'flex';
    text.classList.add('annie-editing');
    this.editor = text;
    const before = table ? table[cell[0]][cell[1]] : (item.text?.value ?? '');
    text.textContent = before;
    text.focus();
    const range = document.createRange();
    range.selectNodeContents(text);
    const selection = window.getSelection();
    selection?.removeAllRanges();
    selection?.addRange(range);
    const finish = (save = true, refocus = true) => {
      if (this.editor !== text) return;
      this.editor = undefined;
      this.finishEditor = undefined;
      const value = text!.innerText;
      text!.contentEditable = 'false';
      text!.classList.remove('annie-editing');
      text!.removeAttribute('role');
      text!.removeAttribute('aria-label');
      text!.removeEventListener('blur', blur);
      text!.removeEventListener('keydown', key);
      if (table) {
        text!.textContent = before;
        text!.style.pointerEvents = '';
        if (save && value !== before)
          this.apply([{ op: 'set', id, patch: { cells: { [cellKey]: value } } }], {
            origin: 'user',
            label: 'Edit cell',
          });
        this.render();
        if (refocus) this.focus();
        return;
      }
      if (save && value !== before) {
        const updatedText = { ...this.get(id)?.text, value };
        const dimensions =
          item.kind === 'text' && item.autoWidth
            ? measureText(this.host.ownerDocument, updatedText)
            : {};
        this.apply([{ op: 'set', id, patch: { ...dimensions, text: { value } } }], {
          origin: 'user',
          label: 'Edit text',
        });
      }
      const saved = this.get(id);
      fillText(
        text!,
        saved?.text?.value ?? before,
        saved?.text?.format === 'md' && saved.kind !== 'connector',
      );
      text!.style.display = saved?.text ? 'flex' : 'none';
      this.render();
      if (refocus) this.focus();
    };
    this.finishEditor = finish;
    // Clicking a field outside the board keeps focus there, so its keys do not edit the board.
    const blur = (e: FocusEvent) =>
      finish(true, !(e.relatedTarget instanceof Node) || this.host.contains(e.relatedTarget));
    const key = (e: KeyboardEvent) => {
      e.stopPropagation();
      // Escape and Enter during IME composition belong to the input method, not the editor.
      if (e.isComposing || e.keyCode === 229) return;
      if (e.key === 'Escape') {
        e.preventDefault();
        finish(false);
      }
      if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) {
        e.preventDefault();
        finish();
      }
      if (table && e.key === 'Tab') {
        e.preventDefault();
        const columns = table[0].length,
          next = cell[0] * columns + cell[1] + (e.shiftKey ? -1 : 1);
        finish(true, false);
        if (next >= 0 && next < table.length * columns)
          this.editText(id, [Math.floor(next / columns), next % columns]);
        else this.focus();
      }
    };
    text.addEventListener('blur', blur);
    text.addEventListener('keydown', key);
  }
  cancel() {
    this.clearInteractive();
    this.finishEditor?.(false);
    this.cancelGesture();
  }
  /** End the pointer gesture only; an open text edit and activated embeds stay. */
  private cancelGesture() {
    clearTimeout(this.longPressTimer);
    this.lastTouchTap = undefined;
    if (this.drag) {
      this.drag = undefined;
      this.drafts.clear();
      this.drawPreview = undefined;
      this.stage.setMarquee(undefined);
      this.render();
    }
    this.pointers.clear();
    this.pinch = undefined;
    this.updateCursor();
  }
  private schedule() {
    if (!this.frame && !this.destroyed)
      this.frame = requestAnimationFrame(() => {
        this.frame = 0;
        this.render();
      });
  }
  private render() {
    if (this.destroyed) return;
    let doc = this.document;
    if (this.drawPreview) {
      if (!this.previewDocument || this.previewBase !== doc) {
        this.previewBase = doc;
        this.previewDocument = {
          ...doc,
          pages: doc.pages.map((page) =>
            page.id === this.pageId ? { ...page, items: [...page.items, this.drawPreview!] } : page,
          ),
        };
      }
      doc = this.previewDocument;
      this.drafts.set(this.drawPreview.id, { ...this.drawPreview });
    } else {
      this.previewDocument = undefined;
      this.previewBase = undefined;
    }
    this.stage.render(doc, this.pageId, this.drafts);
    this.stage.setSelection(this.selection);
  }
  private visible(item: Item) {
    if (this.hiddenGeometry.has(item.id)) return false;
    const viewport = this.stage.lens.viewport(),
      box = itemBounds(item, this.geometryLookup, this.outline);
    return (
      box.x + box.w >= viewport.x &&
      box.y + box.h >= viewport.y &&
      box.x <= viewport.x + viewport.w &&
      box.y <= viewport.y + viewport.h
    );
  }
  private isUI(target: EventTarget | null) {
    return (
      target instanceof Element &&
      !!target.closest(
        '.annie-ui, .annie-dialog, input, textarea, select, button, [contenteditable="plaintext-only"], [data-ad-interactive="true"], a',
      )
    );
  }
  private point(e: { clientX: number; clientY: number }) {
    return { x: e.clientX - this.rect.left, y: e.clientY - this.rect.top };
  }
  private updateCursor() {
    this.stage.root.style.cursor = cursorForTool(this.tool, {
      space: this.space,
      readonly: this.readonly,
      panning: this.drag?.kind === 'pan',
    });
  }
  private topSelection() {
    const selected = new Set(this.selection),
      result: string[] = [];
    const visit = (items: Item[], ancestorSelected = false) => {
      for (const item of items) {
        const included = selected.has(item.id);
        if (included && !ancestorSelected) result.push(item.id);
        if (item.children) visit(item.children, ancestorSelected || included);
      }
    };
    visit(this.pageItems());
    return result;
  }
  private pageItems() {
    return this.document.pages.find((page) => page.id === this.pageId)?.items ?? [];
  }
  private movable(ids: string[]) {
    if (ids.some((id) => this.isLocked(id))) return [];
    const all = new Map<string, Item>();
    for (const id of ids) {
      const item = this.get(id);
      if (item && !item.locked && !isOverlay(item))
        for (const child of [item, ...flattenItems(item.children ?? [])]) all.set(child.id, child);
    }
    return [...all.values()];
  }
  private outline = (item: Item) => this.stage.resolveOutline(item);
  /** Hit-testing uses committed geometry; drafts do not update this index. */
  private refreshGeometry() {
    const items = this.pageItems();
    this.geometryLookup = new Map(flattenItems(items).map((item) => [item.id, item]));
    this.lockedGeometry = lockedItems(this.document.pages.flatMap((page) => page.items));
    this.hiddenGeometry.clear();
    const walk = (nodes: Item[], hidden = false) => {
      for (const item of nodes) {
        const inherited = hidden || !!item.hidden;
        if (inherited) this.hiddenGeometry.add(item.id);
        if (item.children) walk(item.children, inherited);
      }
    };
    walk(items);
    this.spatial.set(items, this.outline);
  }
  private hit(point: Point, includeLocked = false): Item | undefined {
    const item = this.spatial.pick(point, {
      includeLocked: true,
      tolerance: 6 / this.view.zoom,
      enteredGroup: this.enteredGroup,
      outline: this.outline,
      ignore: (candidate) => this.stage.isPending(candidate.id),
    });
    if (!item || item.id === this.enteredGroup || (!includeLocked && this.isLocked(item.id)))
      return undefined;
    return item;
  }
  private zoomAt(zoom: number, screen: Point, cause: ViewCause) {
    zoom = Math.max(0.05, Math.min(8, zoom));
    const p = this.stage.lens.toPage(screen);
    this.stage.lens.set({ zoom, x: screen.x - p.x * zoom, y: screen.y - p.y * zoom }, cause);
  }
  private releasePointer = () => {
    const point = this.getPointer();
    if (point && this.observedPointer) this.observedPointer.page = { x: point.x, y: point.y };
    this.pointerInside = false;
  };
  private observePointer = (event: PointerEvent) => {
    const rect = this.stage.root.getBoundingClientRect();
    const inside =
      !this.isUI(event.target) &&
      rect.width > 0 &&
      rect.height > 0 &&
      event.clientX >= rect.left &&
      event.clientX < rect.right &&
      event.clientY >= rect.top &&
      event.clientY < rect.bottom;
    if (!inside) {
      this.releasePointer();
      return;
    }
    this.pointerInside = true;
    this.observedPointer = {
      client: { x: event.clientX, y: event.clientY },
      page: this.stage.lens.toPage({ x: event.clientX - rect.left, y: event.clientY - rect.top }),
      pageId: this.pageId,
      type: event.pointerType || 'mouse',
      at: Date.now(),
    };
  };
  private pointerDown = (e: PointerEvent) => {
    if (this.isUI(e.target) || e.button > 1) return;
    this.clearInteractive(e.target);
    clearTimeout(this.longPressTimer);
    if (e.pointerType !== 'touch') this.lastTouchTap = undefined;
    const screen = this.point(e);
    this.pointers.set(e.pointerId, screen);
    if (this.pointers.size === 2) {
      this.lastTouchTap = undefined;
      this.drag = undefined;
      this.updateCursor();
      this.drafts.clear();
      this.drawPreview = undefined;
      // Drop the first finger's marquee and draft positions before the pinch takes over.
      this.stage.setMarquee(undefined);
      this.render();
      const [a, b] = [...this.pointers.values()],
        center = { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 };
      this.pinch = {
        distance: Math.hypot(a.x - b.x, a.y - b.y),
        zoom: this.view.zoom,
        center,
        anchor: this.stage.lens.toPage(center),
      };
      return;
    }
    e.preventDefault();
    try {
      this.stage.root.setPointerCapture(e.pointerId);
    } catch {
      /* Synthetic and already-ended pointers cannot be captured. */
    }
    this.focus();
    const start = this.stage.lens.toPage(screen),
      camera = { ...this.stage.lens.state };
    const handle = (e.target as Element).closest<HTMLElement>('[data-ad-handle]')?.dataset.adHandle;
    if (this.space || this.tool === 'hand' || e.button === 1 || this.readonly) {
      this.drag = {
        kind: 'pan',
        pointer: e.pointerId,
        start,
        screen,
        last: screen,
        original: [],
        ids: [],
        camera,
        moved: false,
      };
      this.updateCursor();
      return;
    }
    if (handle && this.selection.length) {
      if (this.selection.some((id) => this.isLocked(id))) return;
      this.drag = {
        kind: handle === 'rotate' ? 'rotate' : 'resize',
        pointer: e.pointerId,
        start,
        screen,
        last: start,
        original: this.movable(this.topSelection()),
        ids: this.topSelection(),
        camera,
        handle,
        moved: false,
      };
      return;
    }
    if (this.tool === 'select') {
      const targetId = (e.target as Element).closest<HTMLElement>('[data-ad-id]')?.dataset.adId;
      const fromDom = targetId && !this.stage.isPending(targetId) ? this.get(targetId) : undefined;
      const item =
        this.hit(start, true) ?? (fromDom && !this.outline(fromDom) ? fromDom : undefined);
      if (item) {
        if (e.shiftKey) {
          this.select(
            this.selection.includes(item.id)
              ? this.selection.filter((id) => id !== item.id)
              : [...this.selection, item.id],
          );
        } else if (!this.selection.includes(item.id)) this.select([item.id]);
        const ids = this.topSelection();
        this.drag = {
          kind: 'move',
          pointer: e.pointerId,
          start,
          screen,
          last: start,
          original: this.movable(ids),
          ids,
          camera,
          moved: false,
          alt: e.altKey,
        };
      } else {
        if (!e.shiftKey) this.select([]);
        this.drag = {
          kind: 'marquee',
          pointer: e.pointerId,
          start,
          screen,
          last: start,
          original: [],
          ids: this.selection,
          camera,
          moved: false,
        };
      }
      if (e.pointerType === 'touch') {
        const drag = this.drag;
        this.longPressTimer = setTimeout(() => {
          if (this.drag !== drag || drag.moved || this.pointers.size !== 1) return;
          this.cancel();
          const targetId = (e.target as Element).closest<HTMLElement>('[data-ad-id]')?.dataset.adId;
          this.openContext(screen, targetId);
        }, 500);
      }
      return;
    }
    if (this.tool === 'eraser') {
      const item = this.hit(start);
      this.drag = {
        kind: 'erase',
        pointer: e.pointerId,
        start,
        screen,
        last: start,
        original: [],
        ids: item ? [item.id] : [],
        camera,
        moved: false,
      };
      if (item) this.drafts.set(item.id, { hidden: true });
      this.schedule();
      return;
    }
    const kind = this.tool;
    const from = this.hit(start);
    const item = {
      id: itemId(),
      kind,
      x: start.x,
      y: start.y,
      w: 0,
      h: 0,
      style: clone(this.defaultStyle),
      ...(kind === 'path' ? { points: [[0, 0, e.pressure || 0.5]] } : {}),
      ...(kind === 'connector'
        ? {
            from: from ? { item: from.id, side: 'auto' } : start,
            to: start,
            route: 'elbow',
            heads: { end: 'arrow' },
          }
        : {}),
      ...(kind === 'note'
        ? {
            style: { ...this.defaultStyle, fill: 'moss', stroke: 'none', corner: CARD_CORNER },
            text: { value: '', size: 'l' },
          }
        : {}),
      ...(kind === 'text' ? { autoWidth: true, text: { value: '', size: 'l' } } : {}),
    } as Item;
    this.drag = {
      kind: 'draw',
      pointer: e.pointerId,
      start,
      screen,
      last: start,
      original: [],
      ids: [],
      camera,
      item,
      points: kind === 'path' ? [[0, 0, e.pressure || 0.5]] : undefined,
      moved: false,
    };
    this.drawPreview = item;
    this.select([]);
    this.schedule();
  };
  private pointerMove = (e: PointerEvent) => {
    const screen = this.point(e);
    if (this.pointers.has(e.pointerId)) this.pointers.set(e.pointerId, screen);
    if (this.pinch && this.pointers.size >= 2) {
      e.preventDefault();
      const [a, b] = [...this.pointers.values()],
        center = { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 },
        zoom = Math.max(
          0.05,
          Math.min(
            8,
            (this.pinch.zoom * Math.hypot(a.x - b.x, a.y - b.y)) / Math.max(1, this.pinch.distance),
          ),
        );
      this.stage.lens.set(
        {
          zoom,
          x: center.x - this.pinch.anchor.x * zoom,
          y: center.y - this.pinch.anchor.y * zoom,
        },
        'user',
      );
      return;
    }
    const drag = this.drag;
    if (!drag || drag.pointer !== e.pointerId) return;
    const p = this.stage.lens.toPage(screen);
    const distance = Math.hypot(screen.x - drag.screen.x, screen.y - drag.screen.y);
    if (!drag.moved && distance < (e.pointerType === 'touch' ? 8 : 4)) return;
    clearTimeout(this.longPressTimer);
    this.lastTouchTap = undefined;
    drag.moved = true;
    drag.last = p;
    if (drag.kind === 'pan') {
      this.stage.lens.set(
        {
          x: drag.camera.x + screen.x - drag.screen.x,
          y: drag.camera.y + screen.y - drag.screen.y,
        },
        'user',
      );
      return;
    }
    if (drag.kind === 'move') {
      let dx = p.x - drag.start.x,
        dy = p.y - drag.start.y;
      if (e.shiftKey) {
        if (Math.abs(dx) > Math.abs(dy)) dy = 0;
        else dx = 0;
      }
      for (const item of drag.original) {
        this.drafts.set(item.id, translateItem(item, dx, dy));
      }
      this.schedule();
      return;
    }
    if (drag.kind === 'resize') {
      if (drag.handle?.startsWith('custom:')) {
        const item =
          drag.ids.length === 1 ? drag.original.find((item) => item.id === drag.ids[0]) : undefined;
        const callback = item ? this.stage.kinds.get(item.kind)?.dragHandle : undefined;
        if (item && callback) {
          const point = rotatePoint(
            p,
            { x: item.x + item.w / 2, y: item.y + item.h / 2 },
            -(item.rotation ?? 0),
          );
          try {
            this.drafts.set(
              item.id,
              callback(
                clone(item),
                drag.handle.slice(7),
                { x: point.x - item.x, y: point.y - item.y },
                { shift: e.shiftKey, alt: e.altKey },
              ),
            );
            this.schedule();
          } catch (error) {
            this.cancel();
            this.host.dispatchEvent(
              new CustomEvent('ad-error', {
                detail: error instanceof Error ? error.message : String(error),
              }),
            );
          }
        }
        return;
      }
      const selected = drag.original.filter((item) => drag.ids.includes(item.id));
      const oriented =
        selected.length === 1 && !['connector', 'line', 'path', 'group'].includes(selected[0].kind);
      const box = oriented
          ? selected[0]
          : geometryBounds(selected, this.geometryLookup, this.outline),
        handle = drag.handle ?? 'se',
        angle = oriented ? (selected[0].rotation ?? 0) : 0;
      const center = { x: box.x + box.w / 2, y: box.y + box.h / 2 };
      const localStart = rotatePoint(drag.start, center, -angle);
      const localPointer = rotatePoint(p, center, -angle);
      const dx = localPointer.x - localStart.x,
        dy = localPointer.y - localStart.y;
      const horizontal = handle.includes('e') ? 1 : handle.includes('w') ? -1 : 0,
        vertical = handle.includes('s') ? 1 : handle.includes('n') ? -1 : 0;
      let width = box.w + horizontal * dx * (e.altKey ? 2 : 1),
        height = box.h + vertical * dy * (e.altKey ? 2 : 1);
      if (e.shiftKey) {
        const sx = width / Math.max(1, box.w),
          sy = height / Math.max(1, box.h);
        const scale = Math.max(
          12 / Math.max(1, box.w),
          12 / Math.max(1, box.h),
          !horizontal ? sy : !vertical ? sx : Math.abs(sx - 1) >= Math.abs(sy - 1) ? sx : sy,
        );
        width = box.w * scale;
        height = box.h * scale;
      } else {
        width = Math.max(12, width);
        height = Math.max(12, height);
      }
      const localCenter = {
        x: center.x + (e.altKey ? 0 : (horizontal * (width - box.w)) / 2),
        y: center.y + (e.altKey ? 0 : (vertical * (height - box.h)) / 2),
      };
      const x = localCenter.x - width / 2,
        y = localCenter.y - height / 2,
        sx = width / Math.max(1, box.w),
        sy = height / Math.max(1, box.h);
      const transformPoint = (point: Point) => {
        const local = rotatePoint(point, center, -angle);
        return rotatePoint(
          { x: x + (local.x - box.x) * sx, y: y + (local.y - box.y) * sy },
          center,
          angle,
        );
      };
      for (const item of drag.original) {
        const nextCenter = transformPoint({ x: item.x + item.w / 2, y: item.y + item.h / 2 });
        const w = Math.max(1, item.w * sx),
          h = Math.max(1, item.h * sy);
        const patch: Partial<Item> = { x: nextCenter.x - w / 2, y: nextCenter.y - h / 2, w, h };
        if (item.points)
          patch.points = item.points.map((point) =>
            point.length > 2
              ? [point[0] * sx, point[1] * sy, point[2]]
              : [point[0] * sx, point[1] * sy],
          );
        if (item.kind === 'connector') {
          for (const key of ['from', 'to'] as const) {
            const endpoint = item[key];
            if (endpoint && !('item' in endpoint)) patch[key] = transformPoint(endpoint);
          }
          if (item.waypoints)
            patch.waypoints = item.waypoints.map(([x, y]) => {
              const point = transformPoint({ x, y });
              return [point.x, point.y];
            });
        }
        this.drafts.set(item.id, patch);
      }
      this.schedule();
      return;
    }
    if (drag.kind === 'rotate') {
      const selected = drag.original.filter((item) => drag.ids.includes(item.id)),
        box = geometryBounds(selected, this.geometryLookup, this.outline),
        center = { x: box.x + box.w / 2, y: box.y + box.h / 2 };
      const delta =
        ((Math.atan2(p.y - center.y, p.x - center.x) -
          Math.atan2(drag.start.y - center.y, drag.start.x - center.x)) *
          180) /
        Math.PI;
      for (const item of drag.original) {
        const nextCenter = rotatePoint(
          { x: item.x + item.w / 2, y: item.y + item.h / 2 },
          center,
          delta,
        );
        const patch: Partial<Item> = {
          x: nextCenter.x - item.w / 2,
          y: nextCenter.y - item.h / 2,
          rotation: (item.rotation ?? 0) + delta,
        };
        if (item.kind === 'connector') {
          patch.rotation = 0;
          for (const key of ['from', 'to'] as const) {
            const endpoint = item[key];
            if (endpoint && !('item' in endpoint))
              patch[key] = rotatePoint(endpoint, center, delta);
          }
          if (item.waypoints)
            patch.waypoints = item.waypoints.map(([x, y]) => {
              const point = rotatePoint({ x, y }, center, delta);
              return [point.x, point.y];
            });
        }
        this.drafts.set(item.id, patch);
      }
      this.schedule();
      return;
    }
    if (drag.kind === 'marquee') {
      this.stage.setMarquee({
        x: Math.min(p.x, drag.start.x),
        y: Math.min(p.y, drag.start.y),
        w: Math.abs(p.x - drag.start.x),
        h: Math.abs(p.y - drag.start.y),
      });
      return;
    }
    if (drag.kind === 'erase') {
      const item = this.hit(p);
      if (item && !drag.ids.includes(item.id)) {
        drag.ids.push(item.id);
        this.drafts.set(item.id, { hidden: true });
        this.schedule();
      }
      return;
    }
    if (drag.item) {
      const item = drag.item;
      if (item.kind === 'path') {
        const coalesced = e.getCoalescedEvents?.();
        const events = coalesced?.length ? coalesced : [e];
        for (const point of events) {
          const p = this.stage.lens.toPage(this.point(point));
          drag.points!.push([p.x - drag.start.x, p.y - drag.start.y, point.pressure || 0.5]);
        }
        item.points = drag.points;
        item.w = Math.max(1, ...drag.points!.map((v) => v[0]));
        item.h = Math.max(1, ...drag.points!.map((v) => v[1]));
      } else if (item.kind === 'connector') {
        const target = this.hit(p);
        item.to = target ? { item: target.id, side: 'auto' } : p;
      } else {
        let w = Math.abs(p.x - drag.start.x),
          h = Math.abs(p.y - drag.start.y);
        if (e.shiftKey) w = h = Math.max(w, h);
        item.x = p.x < drag.start.x ? drag.start.x - w : drag.start.x;
        item.y = p.y < drag.start.y ? drag.start.y - h : drag.start.y;
        item.w = w;
        item.h = h;
        if (item.kind === 'line') {
          item.points = [
            [drag.start.x - item.x, drag.start.y - item.y],
            [p.x - item.x, p.y - item.y],
          ];
        }
      }
      this.drawPreview = item;
      this.schedule();
    }
  };
  private pointerUp = (e: PointerEvent) => {
    clearTimeout(this.longPressTimer);
    this.pointers.delete(e.pointerId);
    if (this.pinch) {
      if (this.pointers.size < 2) this.pinch = undefined;
      return;
    }
    const drag = this.drag;
    if (!drag || drag.pointer !== e.pointerId) return;
    this.drag = undefined;
    this.updateCursor();
    const touchTap =
      e.pointerType === 'touch' && !drag.moved && ['move', 'marquee'].includes(drag.kind);
    const ops: Op[] = [];
    if (drag.kind === 'move' || drag.kind === 'resize' || drag.kind === 'rotate') {
      if (drag.moved && drag.original.length) {
        if (drag.kind === 'move' && drag.alt) {
          const originals = drag.ids
            .map((id) => drag.original.find((i) => i.id === id)!)
            .filter(Boolean);
          const changed = originals.map((item) => this.withDrafts(item));
          const copies = copyItems(changed, 0);
          ops.push(...copies.map((item) => ({ op: 'add' as const, item, page: this.pageId })));
          this.selectionSignal.value = copies.map((i) => i.id);
        } else
          for (const [id, patch] of this.drafts)
            // An agent may remove a dragged item mid-gesture; keep the rest of the move.
            if (this.get(id)) ops.push({ op: 'set', id, patch });
      }
    }
    if (drag.kind === 'marquee' && drag.moved) {
      const p = drag.last,
        b = {
          x: Math.min(p.x, drag.start.x),
          y: Math.min(p.y, drag.start.y),
          w: Math.abs(p.x - drag.start.x),
          h: Math.abs(p.y - drag.start.y),
        };
      this.select([
        ...drag.ids,
        ...this.spatial
          .enclosed(b, {
            enteredGroup: this.enteredGroup,
            ignore: (candidate) => this.stage.isPending(candidate.id),
          })
          .map((i) => i.id),
      ]);
    }
    if (drag.kind === 'erase')
      ops.push(
        ...drag.ids.filter((id) => this.get(id)).map((id) => ({ op: 'remove' as const, id })),
      );
    if (drag.kind === 'draw' && drag.item) {
      const item = drag.item;
      if (!drag.moved) {
        const [w, h] = sizeOf(item.kind);
        item.w = item.kind === 'path' ? 1 : w;
        item.h = item.kind === 'path' ? 1 : h;
        if (item.kind === 'connector') {
          item.to = { x: item.x + 160, y: item.y };
        }
        if (item.kind === 'line')
          item.points = [
            [0, 0],
            [w, 0],
          ];
        if (item.kind === 'path') {
          item.points = [
            [0, 0, 0.5],
            [0.1, 0.1, 0.5],
          ];
        }
      }
      if (item.kind === 'path' && item.points?.length) {
        const minX = Math.min(...item.points.map((p) => p[0])),
          minY = Math.min(...item.points.map((p) => p[1])),
          maxX = Math.max(...item.points.map((p) => p[0])),
          maxY = Math.max(...item.points.map((p) => p[1]));
        item.x += minX;
        item.y += minY;
        item.w = Math.max(1, maxX - minX);
        item.h = Math.max(1, maxY - minY);
        item.points = simplifyStroke(
          item.points.map((p) => [p[0] - minX, p[1] - minY, p[2]]),
          0.5 / this.view.zoom,
        );
      }
      if (item.kind === 'note' && !item.text?.value)
        item.text = { value: 'A little idea', size: 'l' };
      if (item.kind === 'text' && !item.text?.value)
        item.text = { value: 'Type something…', size: 'l' };
      ops.push({ op: 'add', item, page: this.pageId });
    }
    this.drafts.clear();
    this.drawPreview = undefined;
    this.stage.setMarquee(undefined);
    if (ops.length) {
      const result = this.apply(ops, {
        origin: 'user',
        label:
          drag.kind === 'draw'
            ? `Draw ${drag.item!.kind}`
            : drag.kind === 'move'
              ? 'Move'
              : drag.kind === 'resize'
                ? 'Resize'
                : drag.kind === 'rotate'
                  ? 'Rotate'
                  : 'Erase',
      });
      if (result.ok && result.created.length) {
        this.select(
          drag.alt
            ? result.created.filter(
                (id) =>
                  !this.items.some((p) => flattenItems(p.children ?? []).some((c) => c.id === id)),
              )
            : [result.created[0]],
        );
      }
      if (!result.ok)
        this.host.dispatchEvent(new CustomEvent('ad-error', { detail: result.errors[0]?.message }));
    }
    this.render();
    if (drag.kind === 'draw' && drag.item) {
      const kind = drag.item.kind;
      if (kind !== 'path') this.setTool('select');
      if (kind === 'text' || kind === 'note') this.editText(drag.item.id);
    }
    this.emit('select', this.selection);
    if (touchTap) {
      const screen = this.point(e),
        at = Date.now(),
        previous = this.lastTouchTap;
      this.lastTouchTap = { at, screen };
      if (
        previous &&
        at - previous.at < 350 &&
        Math.hypot(screen.x - previous.screen.x, screen.y - previous.screen.y) < 24
      ) {
        this.lastTouchTap = undefined;
        this.touchDoubleAt = at;
        this.activateAt(screen);
      }
    }
  };
  private pointerCancel = (e: PointerEvent) => {
    // A native text drag in the editor cancels its pointer; other pointers leave the drag alone.
    if (this.drag && this.drag.pointer !== e.pointerId) {
      this.pointers.delete(e.pointerId);
      return;
    }
    this.cancelGesture();
  };
  private wheel = (e: WheelEvent) => {
    if (this.isUI(e.target)) return;
    e.preventDefault();
    if (e.ctrlKey || e.metaKey)
      this.zoomAt(this.view.zoom * Math.exp(-e.deltaY * 0.008), this.point(e), 'user');
    else
      this.stage.lens.set(
        { x: this.stage.lens.state.x - e.deltaX, y: this.stage.lens.state.y - e.deltaY },
        'user',
      );
  };
  private doubleClick = (e: MouseEvent) => {
    if (this.isUI(e.target) || Date.now() - this.touchDoubleAt < 500) return;
    const target = e.target instanceof Element ? e.target : undefined;
    const targetId = target?.closest<HTMLElement>('[data-ad-id]')?.dataset.adId;
    this.activateAt(this.point(e), targetId);
  };
  private openContext(screen: Point, targetId?: string) {
    const item =
      this.spatial.pick(this.stage.lens.toPage(screen), {
        tolerance: 6 / this.view.zoom,
        includeLocked: true,
        enteredGroup: this.enteredGroup,
        outline: this.outline,
        ignore: (candidate) => this.stage.isPending(candidate.id),
      }) ?? (targetId && !this.stage.isPending(targetId) ? this.get(targetId) : undefined);
    if (item) {
      this.setTool('select');
      this.select([item.id]);
    }
    this.host.dispatchEvent(new CustomEvent('ad-context', { detail: { ...screen, id: item?.id } }));
  }
  private activateAt(screen: Point, targetId?: string) {
    const fromDom = targetId ? this.get(targetId) : undefined;
    const item =
      (fromDom && (fromDom.kind === 'html' || fromDom.kind === 'video') ? fromDom : undefined) ??
      this.hit(this.stage.lens.toPage(screen), true) ??
      fromDom;
    if (item && this.isLocked(item.id)) {
      this.select([item.id]);
      return;
    }
    if (item?.kind === 'group') {
      this.enteredGroup = item.id;
      this.select([]);
      return;
    }
    if (item?.kind === 'html' || item?.kind === 'video') {
      this.activateEmbedded(item);
      return;
    }
    if (item?.kind === 'table')
      this.editText(item.id, cellAt(item, this.stage.lens.toPage(screen)));
    else if (item && !['image', 'path', 'line', 'link', 'mark'].includes(item.kind))
      this.editText(item.id);
    else if (!item && !this.readonly) this.add('text', this.stage.lens.toPage(screen));
  }
  private activateEmbedded(item: Item) {
    const view = this.stage.world.querySelector<HTMLElement>(
      `[data-ad-id="${CSS.escape(item.id)}"]`,
    );
    if (!view) return;
    this.clearInteractive();
    view.dataset.adInteractive = 'true';
    if (item.kind !== 'html') return;
    const content = view.querySelector<HTMLElement>('.annie-html-content');
    if (!content) return;
    content.tabIndex = 0;
    content.focus();
    const close = (event: FocusEvent) => {
      if (event.relatedTarget instanceof Node && content.contains(event.relatedTarget)) return;
      delete view.dataset.adInteractive;
      content.tabIndex = -1;
      content.removeEventListener('focusout', close);
    };
    content.addEventListener('focusout', close);
  }
  private clearInteractive(inside?: EventTarget | null) {
    for (const node of this.stage.world.querySelectorAll<HTMLElement>('[data-ad-interactive]')) {
      if (inside instanceof Node && node.contains(inside)) continue;
      delete node.dataset.adInteractive;
    }
  }
  private keyDown = (e: KeyboardEvent) => {
    if (this.isUI(e.target)) return;
    const mod = e.metaKey || e.ctrlKey,
      key = e.key.toLowerCase();
    if (key === 'contextmenu' || (key === 'f10' && e.shiftKey)) {
      e.preventDefault();
      const item = this.selection.length === 1 ? this.get(this.selection[0]) : undefined;
      if (item) {
        const box = itemBounds(item, this.geometryLookup, this.outline);
        const screen = this.stage.lens.toScreen({ x: box.x + box.w / 2, y: box.y + box.h / 2 });
        this.host.dispatchEvent(
          new CustomEvent('ad-context', { detail: { ...screen, id: item.id } }),
        );
      }
      return;
    }
    if (e.code === 'Space') {
      e.preventDefault();
      this.space = true;
      this.updateCursor();
      return;
    }
    if (key === 'escape') {
      this.cancel();
      this.enteredGroup = undefined;
      this.select([]);
      this.setTool('select');
      return;
    }
    if (mod && key === 'a') {
      e.preventDefault();
      this.select(
        this.items
          .filter((i) => !i.hidden && !i.locked && !this.stage.isPending(i.id))
          .map((i) => i.id),
      );
      return;
    }
    if (key === '1' && !mod) {
      this.userView.zoom = 1;
      return;
    }
    if (key === '2' && !mod) {
      this.userView.fit();
      return;
    }
    if (key === '+' || key === '=') {
      this.userView.zoom *= 1.2;
      return;
    }
    if (key === '-') {
      this.userView.zoom /= 1.2;
      return;
    }
    if (this.readonly) return;
    if (mod && key === 'z') {
      e.preventDefault();
      if (e.shiftKey) this.redo();
      else this.undo();
      return;
    }
    if (mod && key === 'y') {
      e.preventDefault();
      this.redo();
      return;
    }
    if (mod && key === 'd') {
      e.preventDefault();
      this.duplicate();
      return;
    }
    if (mod && key === 'g') {
      e.preventDefault();
      if (e.shiftKey) this.ungroup();
      else this.group();
      return;
    }
    if (key === 'delete' || key === 'backspace') {
      e.preventDefault();
      this.deleteSelection();
      return;
    }
    if (key === 'enter' && this.selection.length === 1) {
      e.preventDefault();
      const selected = this.get(this.selection[0]);
      if (selected?.kind === 'html' || selected?.kind === 'video') this.activateEmbedded(selected);
      else if (selected && !['image', 'path', 'line', 'link', 'mark'].includes(selected.kind))
        this.editText(selected.id);
      return;
    }
    if (key === '[' || key === ']') {
      e.preventDefault();
      this.apply(
        this.selection.map((id) => ({
          op: 'order',
          id,
          to: key === ']' ? (e.shiftKey ? 'front' : 'forward') : e.shiftKey ? 'back' : 'backward',
        })),
        { origin: 'user', label: 'Reorder' },
      );
      return;
    }
    if (key.startsWith('arrow')) {
      e.preventDefault();
      const delta = e.shiftKey ? 10 : 1,
        dx = key === 'arrowleft' ? -delta : key === 'arrowright' ? delta : 0,
        dy = key === 'arrowup' ? -delta : key === 'arrowdown' ? delta : 0;
      this.apply(
        this.movable(this.topSelection()).map((i) => ({
          op: 'set',
          id: i.id,
          patch: translateItem(i, dx, dy),
        })),
        { origin: 'user', label: 'Nudge' },
      );
      return;
    }
    if (!mod && shortcuts[key]) {
      e.preventDefault();
      this.setTool(shortcuts[key]);
    }
  };
  private withDrafts(item: Item): Item {
    const next = applyDraft(item, this.drafts.get(item.id));
    return next.children
      ? { ...next, children: next.children.map((child) => this.withDrafts(child)) }
      : next;
  }
  private copyEvent = (e: ClipboardEvent) => {
    if (this.isUI(e.target) || !this.selection.length) return;
    e.preventDefault();
    this.clipboard = this.topSelection()
      .map((id) => this.get(id)!)
      .filter(Boolean);
    const media: AnnieDoc['media'] = {};
    for (const item of flattenItems(this.clipboard))
      if (item.media && this.document.media[item.media])
        media[item.media] = clone(this.document.media[item.media]);
    detachMissingEndpoints(this.clipboard, this.geometryLookup, this.outline);
    const value = JSON.stringify({
      format: 'anniedrawing-clipboard',
      items: this.clipboard,
      media,
    });
    e.clipboardData?.setData(ANNIE_MIME, value);
    e.clipboardData?.setData('text/plain', value);
  };
  private cutEvent = (e: ClipboardEvent) => {
    if (this.readonly || this.isUI(e.target)) return;
    this.copyEvent(e);
    this.deleteSelection();
  };
  private pasteEvent = (e: ClipboardEvent) => {
    if (this.readonly || this.isUI(e.target)) return;
    const files = [...(e.clipboardData?.files ?? [])];
    if (files.length) {
      e.preventDefault();
      files.forEach(
        (file) =>
          void this.addImage(file).catch((error) =>
            this.host.dispatchEvent(new CustomEvent('ad-error', { detail: String(error) })),
          ),
      );
      return;
    }
    if (!e.clipboardData) return;
    e.preventDefault();
    void this.pasteFrom(e.clipboardData);
  };
  private pasteFrom(data: DataTransfer | null, point?: Point) {
    const text =
      data?.getData(ANNIE_MIME) || clipboardText(data) || data?.getData('text/html') || '';
    if (!text) return;
    try {
      const parsed = JSON.parse(text);
      if (!parsed || typeof parsed !== 'object' || !Array.isArray(parsed.items))
        throw new Error('not clipboard json');
      const copies = copyItems(parsed.items, 24),
        mediaIds = new Map(Object.keys(parsed.media ?? {}).map((id) => [id, mediaId()])),
        ops: Op[] = Object.entries(parsed.media ?? {}).map(([id, media]) => ({
          op: 'media.set',
          id: mediaIds.get(id)!,
          media: media as AnnieDoc['media'][string],
        }));
      for (const item of flattenItems(copies))
        if (item.media && mediaIds.has(item.media)) item.media = mediaIds.get(item.media);
      ops.push(...copies.map((item) => ({ op: 'add' as const, item, page: this.pageId })));
      const result = this.apply(ops, { origin: 'user', label: 'Paste' });
      if (result.ok) this.select(copies.map((i) => i.id));
      else
        this.host.dispatchEvent(new CustomEvent('ad-error', { detail: result.errors[0]?.message }));
    } catch {
      void import('./input/urlPaste').then(({ pastePlain }) =>
        pastePlain(this.pasteHost(), text, point),
      );
    }
  }
  private drop = (e: DragEvent) => {
    // Drops on controls or into the text editor keep their native behavior.
    if (this.readonly || this.isUI(e.target)) return;
    e.preventDefault();
    const p = this.stage.lens.toPage(this.point(e));
    const files = [...(e.dataTransfer?.files ?? [])];
    if (files.length) {
      for (const file of files)
        void (async () => {
          try {
            if (file.name.endsWith('.annie') || file.type === 'application/json')
              this.load(JSON.parse(await file.text()));
            else await this.addImage(file, p);
          } catch (error) {
            this.host.dispatchEvent(new CustomEvent('ad-error', { detail: String(error) }));
          }
        })();
      return;
    }
    if (e.dataTransfer) void this.pasteFrom(e.dataTransfer, p);
  };
}
/** Mount a board in `host`. See `BoardOptions` for theme, chrome, and export. */
export function createBoard(host: HTMLElement, options?: BoardOptions) {
  return new Board(host, options);
}
declare global {
  interface Window {
    __anniedrawing?: Board[];
  }
}
