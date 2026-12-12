import * as v from 'valibot';
import inputSchemas from './toolInputSchemas.generated.json';
import { toolSchemas } from './toolSchemas';
export { toolSchemas } from './toolSchemas';
import type {
  AnnieDoc,
  ApplyOptions,
  DescribeOptions,
  DocModel,
  ExportOptions,
  Op,
  Query,
  Scope,
} from '../core/types';
import { assertSafeJSON, issueMessage } from '../core/schema';
const descriptions: Record<keyof typeof toolSchemas, string> = {
  board_describe:
    'Read the board before editing. The summary includes IDs, connections, marks and layout. "by agent" identifies items created by agents in this session. Tables show columns × rows and the first row.',
  board_read: 'Read a deep JSON copy of the drawing. Use item IDs in subsequent operations.',
  board_query:
    'Find items by kind, text, bounds, parent, metadata, or connected endpoint. Filters combine with AND.',
  board_apply: [
    'Apply one atomic batch. Supply IDs for items referenced later in the batch. Use dryRun to validate. Read again after STALE_CONTEXT or STALE_REVISION.',
    'Send nodes and arrows together without coordinates for automatic layout. An unconnected first text item titles the diagram. Use place for relative positioning. A place beside another new node is a hint.',
    'For an organization chart pass layout { shape: "org" } and arrows from manager to report. Managers share a trunk per team. Dashed arrows show second reporting lines.',
    'Omit dimensions for automatic label sizing. Rectangles, ellipses, diamonds, notes and text accept text { value, format: "md" } for emphasis, lists and headings. Omitted fills use palette tints and connectors default to elbow routes.',
    'Use { kind: "table", rows: [[...]], header: true } and edit zero-based cells with set { cells: { "row,column": "text" } }. An image takes its media size. Resolve a pending image with media.set and set { media, pending: false }.',
    'Use { kind: "mark", target, mark, match? } to emphasize a target or phrase. Marks follow their targets and are removed with them.',
    'Check errors and warnings, then use the returned created, updated, removed and moved IDs. Use reveal "created" to frame new items and presentation.durationMs to pace their arrival.',
  ].join(' '),
  board_snapshot:
    'Export a labeled PNG of a live browser board for vision models. Defaults to the viewport, item ID labels, a 32-color indexed PNG, and a 240 KiB budget. Requires a board with export support.',
  board_view_fit:
    'Fit the live board camera to all content or the supplied item IDs. Requires a live browser board.',
};
export interface ToolDefinition {
  name: string;
  description: string;
  inputSchema: Record<string, unknown>;
}
export const toolDefs: ToolDefinition[] = Object.keys(toolSchemas).map((name) => {
  const key = name as keyof typeof toolSchemas;
  return {
    name,
    description:
      descriptions[key] +
      ('withContext' in toolSchemas[key].entries
        ? ' Set withContext to true for { result, context }. Pass context as expectedContext on board_apply.'
        : ''),
    inputSchema: inputSchemas[key],
  };
});
export interface AgentBoard {
  readonly context?: DocModel['context'];
  get: DocModel['get'];
  query: DocModel['query'];
  describe: DocModel['describe'];
  apply: DocModel['apply'];
  agentName?: string;
  toJSON?: () => AnnieDoc;
  read?: (scope?: Scope) => AnnieDoc;
  export?: (
    format: 'png' | 'jpeg' | 'webp',
    options?: ExportOptions,
  ) => Promise<Blob | string> | Blob | string;
  view?: {
    fit: (ids?: string[]) => unknown;
  };
}
export async function runTool(
  board: AgentBoard,
  name: string,
  input: unknown = {},
): Promise<unknown> {
  if (!Object.hasOwn(toolSchemas, name))
    return {
      ok: false,
      error: {
        code: 'UNKNOWN_TOOL',
        message: `Unknown tool ${name}. Available tools: ${toolDefs.map((t) => t.name).join(', ')}.`,
      },
    };
  try {
    assertSafeJSON(input);
  } catch (error) {
    return { ok: false, error: { code: 'INVALID_INPUT', message: (error as Error).message } };
  }
  const schema = toolSchemas[name as keyof typeof toolSchemas],
    result = v.safeParse(schema, input);
  if (!result.success)
    return {
      ok: false,
      error: {
        code: 'INVALID_INPUT',
        message: issueMessage(result.issues),
      },
    };
  const { withContext, ...args } = result.output as Record<string, unknown>;
  try {
    const guarded = withContext || args.expectedContext;
    const context = guarded ? board.context : undefined;
    if (guarded && !context)
      return {
        ok: false,
        error: {
          code: 'UNSUPPORTED_CONTEXT',
          message: 'This host does not provide an edit context.',
        },
      };
    const read = (result: unknown) => (withContext ? { result, context } : result);
    if (name === 'board_describe')
      return read(board.describe({ overflowHint: true, ...args } as DescribeOptions));
    if (name === 'board_read') {
      if (board.read) return read(board.read(args.scope as Scope | undefined));
      if (args.scope && args.scope !== 'doc')
        return {
          ok: false,
          error: {
            code: 'UNSUPPORTED_SCOPE',
            message:
              'Headless documents support doc scope. Use query with page or inside for narrower results.',
          },
        };
      return read(board.toJSON?.());
    }
    if (name === 'board_query') return read(board.query(args as Query));
    if (name === 'board_apply') {
      const { ops, origin, agentName, ...options } = args;
      return board.apply(
        ops as Op[],
        {
          ...options,
          origin: typeof origin === 'string' && origin.startsWith('agent:') ? origin : 'agent:tool',
          ...(board.agentName ? {} : { agentName }),
        } as ApplyOptions,
      );
    }
    if (name === 'board_snapshot') {
      if (!board.export)
        return {
          ok: false,
          error: {
            code: 'BROWSER_REQUIRED',
            message:
              'PNG snapshots require a live browser board. Use board_read or board_describe for a headless document.',
          },
        };
      return await board.export('png', args as ExportOptions);
    }
    if (name === 'board_view_fit') {
      if (!board.view)
        return {
          ok: false,
          error: {
            code: 'BROWSER_REQUIRED',
            message: 'Camera controls require a live browser board.',
          },
        };
      board.view.fit(args.ids as string[] | undefined);
      return { ok: true };
    }
  } catch (error) {
    return {
      ok: false,
      error: {
        code: 'TOOL_FAILED',
        message: error instanceof Error ? error.message : String(error),
      },
    };
  }
}
