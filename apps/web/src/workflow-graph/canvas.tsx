/**
 * The drawing of a graph (008 design D2, D7), for the editor and for a run. It is for who uses a
 * mouse: a screen reader and a keyboard have the list beside it, which says and does the same, so
 * nothing here takes the focus. It is a chunk of its own.
 */
import '@xyflow/react/dist/base.css';

import './canvas.css';

import {
  type Connection,
  type Edge,
  Handle,
  MarkerType,
  type Node,
  type NodeProps,
  Position,
  ReactFlow,
  ReactFlowProvider,
  useReactFlow,
} from '@xyflow/react';
import { useEffect, useMemo } from 'react';
import { useTranslation } from 'react-i18next';

import { Button } from '@/components/ui/button';
import { cn } from '@/lib/utils';

import type { Outlet } from './changes.js';
import { placeSteps, STEP_HEIGHT, STEP_WIDTH } from './place.js';

export interface CanvasStep {
  readonly identifier: string;
  readonly title: string;
  /** What it is, or how it went. */
  readonly detail: string;
  /** The ways that go out of it. One without a name when there is nothing to choose. */
  readonly ways: readonly Outlet[];
  readonly isStart: boolean;
  readonly look?: 'error' | 'faded' | 'active' | undefined;
  readonly isOpen?: boolean;
}

export interface CanvasConnection {
  readonly index: number;
  readonly source: string;
  readonly target: string;
  readonly by: Outlet;
  readonly label: string | null;
  readonly isFaded?: boolean;
}

export interface CanvasProps {
  readonly steps: readonly CanvasStep[];
  readonly connections: readonly CanvasConnection[];
  readonly onOpen: (identifier: string) => void;
  /** With it, a line can be drawn from a step to another one. */
  readonly connecting?: {
    readonly isAllowed: (source: string, target: string, by: Outlet) => boolean;
    readonly connect: (source: string, target: string, by: Outlet) => void;
  };
}

/** The id of a handle, and what it means. */
function idOfWay(by: Outlet): string {
  if (by === undefined) return 'next';
  return 'outlet' in by ? `outlet:${by.outlet}` : 'fallback';
}

function wayOfId(id: string | null | undefined): Outlet {
  if (id === 'fallback') return { fallback: true };
  return id?.startsWith('outlet:') === true ? { outlet: id.slice('outlet:'.length) } : undefined;
}

type StepNode = Node<{ readonly step: CanvasStep; readonly canConnect: boolean }, 'step'>;

function DrawnStep({ data: { step, canConnect } }: NodeProps<StepNode>): React.JSX.Element {
  const { title, detail, ways, isStart, look, isOpen } = step;
  const handle = cn('size-2.5! rounded-full border-2 border-background bg-muted-foreground', {
    'opacity-0': !canConnect,
  });
  return (
    <div
      className={cn(
        'flex size-full cursor-pointer flex-col justify-center rounded-lg border border-muted-foreground/60 bg-background px-3',
        isStart && 'border-dashed',
        look === 'error' && 'border-destructive',
        look === 'active' && 'border-ring',
        look === 'faded' && 'opacity-60',
        isOpen === true && 'ring-3 ring-ring/50',
      )}
    >
      {!isStart && (
        <Handle
          type="target"
          position={Position.Left}
          isConnectable={canConnect}
          className={handle}
        />
      )}
      <span className="truncate text-base font-medium">{title}</span>
      <span
        className={cn('truncate text-sm text-muted-foreground', {
          'text-destructive': look === 'error',
        })}
      >
        {detail}
      </span>
      {ways.map((by, index) => (
        <Handle
          key={idOfWay(by)}
          id={idOfWay(by)}
          type="source"
          position={Position.Right}
          isConnectable={canConnect}
          className={handle}
          style={{ top: `${String(((index + 1) * 100) / (ways.length + 1))}%` }}
        />
      ))}
    </div>
  );
}

const NODE_TYPES = { step: DrawnStep };
const FIT = { padding: '24px', maxZoom: 1 } as const;

function Drawing({ steps, connections, onOpen, connecting }: CanvasProps): React.JSX.Element {
  const { t } = useTranslation('workflows');
  const { fitView, zoomIn, zoomOut } = useReactFlow();
  const places = useMemo(() => placeSteps({ steps, connections }), [steps, connections]);
  // Only another step or connection moves the others.
  const shape = JSON.stringify([...places]);
  useEffect(() => {
    void fitView(FIT);
  }, [fitView, shape]);

  const nodes = steps.map((step): StepNode => ({
    id: step.identifier,
    type: 'step',
    position: places.get(step.identifier) ?? { x: 0, y: 0 },
    width: STEP_WIDTH,
    height: STEP_HEIGHT,
    data: { step, canConnect: connecting !== undefined },
  }));
  const edges = connections.map(({ index, source, target, by, label, isFaded }): Edge => ({
    id: String(index),
    source,
    target,
    sourceHandle: idOfWay(by),
    ...(label !== null && { label }),
    markerEnd: { type: MarkerType.ArrowClosed, color: 'var(--muted-foreground)' },
    ...(isFaded === true && { className: 'is-faded' }),
  }));
  const connectionOf = ({ source, target, sourceHandle }: Connection | Edge) =>
    [source, target, wayOfId(sourceHandle)] as const;

  return (
    <div className="flex flex-col gap-2">
      <div className="h-80 overflow-hidden rounded-lg border bg-muted/30" aria-hidden="true">
        <ReactFlow
          nodes={nodes}
          edges={edges}
          nodeTypes={NODE_TYPES}
          fitView
          fitViewOptions={FIT}
          minZoom={0.1}
          maxZoom={2}
          nodesDraggable={false}
          nodesFocusable={false}
          edgesFocusable={false}
          elementsSelectable={false}
          nodesConnectable={connecting !== undefined}
          disableKeyboardA11y
          // The page keeps its own scroll.
          zoomOnScroll={false}
          preventScrolling={false}
          deleteKeyCode={null}
          // It is a link to another site, inside something that nobody can focus. It is named below.
          proOptions={{ hideAttribution: true }}
          // By default it writes identifiers of a tenant in the console, in development.
          onError={() => undefined}
          onNodeClick={(_event, { id }) => {
            onOpen(id);
          }}
          isValidConnection={(connection) =>
            connecting?.isAllowed(...connectionOf(connection)) === true
          }
          onConnect={(connection) => connecting?.connect(...connectionOf(connection))}
        />
      </div>
      <div className="flex flex-wrap gap-2">
        <Button type="button" variant="outline" size="sm" onClick={() => void zoomIn()}>
          {t('graph.zoomIn')}
        </Button>
        <Button type="button" variant="outline" size="sm" onClick={() => void zoomOut()}>
          {t('graph.zoomOut')}
        </Button>
        <Button type="button" variant="outline" size="sm" onClick={() => void fitView(FIT)}>
          {t('graph.fit')}
        </Button>
        <span className="ml-auto self-center text-xs text-muted-foreground">React Flow</span>
      </div>
    </div>
  );
}

export function Canvas(props: CanvasProps): React.JSX.Element {
  return (
    <ReactFlowProvider>
      <Drawing {...props} />
    </ReactFlowProvider>
  );
}
