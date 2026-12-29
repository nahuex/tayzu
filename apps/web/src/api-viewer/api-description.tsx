/**
 * The viewer of an OpenAPI description (060 design D6): its operations by group, and for each one
 * what it needs, what it answers and the shape of its data. It calls nothing.
 *
 * What is closed is not drawn, so a description with thousands of parts opens fast.
 */
import { ChevronRightIcon } from 'lucide-react';
import { useId, useMemo, useState, type JSX, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';

import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table';
import { cn } from '@/lib/utils';

import { Markdown } from '../lib/markdown.js';
import { SafeLink } from '../lib/safe-link.js';
import {
  readApi,
  type Answer,
  type ApiDescription,
  type Content,
  type Operation,
  type OperationGroup,
  type Parameter,
  type Property,
  type RequestBody,
  type Shape,
} from './read-api.js';

/** The levels of a shape that are open at first. */
const OPEN_LEVELS = 2;

const PLACES = ['path', 'query', 'header', 'cookie'] as const;

function Description({ source }: { readonly source: string | undefined }): JSX.Element | null {
  if (source === undefined) return null;
  return (
    <div className="flex min-w-0 flex-col gap-2 text-sm wrap-anywhere text-muted-foreground [&_a]:underline [&_a]:underline-offset-4 [&_ol]:list-decimal [&_ol]:pl-5 [&_pre]:whitespace-pre-wrap [&_ul]:list-disc [&_ul]:pl-5">
      <Markdown source={source} />
    </div>
  );
}

function Tag({ children }: { readonly children: ReactNode }): JSX.Element {
  return <span className="rounded-md border px-1.5 py-0.5 text-xs font-medium">{children}</span>;
}

/** A button that shows and hides what follows it. */
function Disclosure(props: {
  readonly label: ReactNode;
  readonly className?: string;
  /** Puts the button in the heading of what it opens. */
  readonly heading?: (button: JSX.Element) => JSX.Element;
  readonly children: ReactNode;
}): JSX.Element {
  const [isOpen, setIsOpen] = useState(false);
  const id = useId();
  const button = (
    <button
      type="button"
      aria-expanded={isOpen}
      aria-controls={isOpen ? id : undefined}
      className={cn(
        'flex max-w-full items-start gap-2 rounded-md text-left text-sm outline-none focus-visible:ring-3 focus-visible:ring-ring/50',
        props.className,
      )}
      onClick={() => {
        setIsOpen(!isOpen);
      }}
    >
      <ChevronRightIcon
        aria-hidden="true"
        className={cn('mt-0.5 size-4 shrink-0 text-muted-foreground', isOpen && 'rotate-90')}
      />
      {props.label}
    </button>
  );
  return (
    <>
      {props.heading?.(button) ?? button}
      {isOpen && <div id={id}>{props.children}</div>}
    </>
  );
}

/** Why a shape stops, or `null`. The `$ref` is text, never a link. */
function StopNote({ shape }: { readonly shape: Shape }): JSX.Element | null {
  const { t } = useTranslation('api');
  const { stopped, ref } = shape;
  if (stopped === undefined) return null;
  return (
    <span className="wrap-anywhere text-muted-foreground">
      {stopped === 'elsewhere' ? t('elsewhere', { ref }) : t(`shape.${stopped}`, { ref })}
    </span>
  );
}

/** The type of a shape in one line. */
function ShapeType({ shape }: { readonly shape: Shape }): JSX.Element {
  const { t } = useTranslation('api');
  return (
    <>
      <span className="font-mono text-xs wrap-anywhere">{shape.label}</span>
      {shape.isNullable === true && (
        <span className="text-muted-foreground">{t('shape.nullable')}</span>
      )}
      {shape.enum !== undefined && (
        <span className="wrap-anywhere text-muted-foreground">
          {t('shape.values', { values: shape.enum.join(', ') })}
        </span>
      )}
      <StopNote shape={shape} />
    </>
  );
}

const LINE = 'flex min-w-0 flex-wrap items-baseline gap-x-2 gap-y-1';
const NESTED = 'flex min-w-0 flex-col gap-2 border-l pl-3';

function PropertyItem(props: { readonly property: Property; readonly level: number }): JSX.Element {
  const { t } = useTranslation('api');
  const { name, isRequired, shape } = props.property;
  return (
    <li className="flex min-w-0 flex-col gap-1">
      <div className={LINE}>
        <span className="font-mono font-medium wrap-anywhere">{name}</span>
        <ShapeType shape={shape} />
        {isRequired && <Tag>{t('required')}</Tag>}
      </div>
      <Description source={shape.description} />
      <ShapeInside shape={shape} level={props.level} />
    </li>
  );
}

function hasInside(shape: Shape): boolean {
  return shape.properties !== undefined || shape.items !== undefined || shape.anyOf !== undefined;
}

function InsideParts({ shape, level }: ShapeProps): JSX.Element {
  const { t } = useTranslation('api');
  return (
    <div className="flex min-w-0 flex-col gap-2 pt-1">
      {shape.properties !== undefined && (
        <ul className={NESTED}>
          {shape.properties.map((property) => (
            <PropertyItem key={property.name} property={property} level={level + 1} />
          ))}
        </ul>
      )}
      {shape.items !== undefined && (
        <div className={NESTED}>
          <p className="text-muted-foreground">{t('shape.items')}</p>
          <ShapeView shape={shape.items} level={level + 1} />
        </div>
      )}
      {shape.anyOf !== undefined && (
        <div className={NESTED}>
          <p className="text-muted-foreground">{t('shape.choices')}</p>
          <ol className="flex min-w-0 list-decimal flex-col gap-2 pl-5">
            {shape.anyOf.map((choice, index) => (
              // The choices have no name, and they never change their order.
              <li key={index}>
                <ShapeView shape={choice} level={level + 1} />
              </li>
            ))}
          </ol>
        </div>
      )}
    </div>
  );
}

interface ShapeProps {
  readonly shape: Shape;
  /** How many levels are above it. */
  readonly level: number;
}

/** What a shape has inside: open in the first levels, behind a button in the others. */
function ShapeInside({ shape, level }: ShapeProps): JSX.Element | null {
  const { t } = useTranslation('api');
  if (!hasInside(shape)) return null;
  if (level < OPEN_LEVELS) return <InsideParts shape={shape} level={level} />;
  return (
    <div className="min-w-0">
      <Disclosure label={t('shape.more')} className="text-muted-foreground">
        <InsideParts shape={shape} level={level} />
      </Disclosure>
    </div>
  );
}

function ShapeView({ shape, level }: ShapeProps): JSX.Element {
  return (
    <div className="flex min-w-0 flex-col gap-1 text-sm">
      <div className={LINE}>
        <ShapeType shape={shape} />
      </div>
      <Description source={shape.description} />
      <ShapeInside shape={shape} level={level} />
    </div>
  );
}

function placeText(t: (key: string) => string, place: string | undefined): string {
  const known = PLACES.find((candidate) => candidate === place);
  return known === undefined ? (place ?? '') : t(`place.${known}`);
}

const CELL = 'align-top whitespace-normal @max-xl:block @max-xl:h-auto @max-xl:px-0 @max-xl:py-0.5';

function ParameterRow({ parameter }: { readonly parameter: Parameter }): JSX.Element {
  const { t } = useTranslation('api');
  return (
    <TableRow role="row" className="@max-xl:block @max-xl:py-2">
      <TableHead role="rowheader" scope="row" className={cn(CELL, 'py-2 font-mono wrap-anywhere')}>
        {parameter.name}
      </TableHead>
      <TableCell role="cell" className={CELL}>
        {placeText(t, parameter.in)}
      </TableCell>
      <TableCell role="cell" className={CELL}>
        {parameter.isRequired ? t('required') : t('optional')}
      </TableCell>
      <TableCell role="cell" className={CELL}>
        {parameter.schema !== undefined && (
          <ShapeView shape={parameter.schema} level={OPEN_LEVELS} />
        )}
      </TableCell>
      <TableCell role="cell" className={CELL}>
        <Description source={parameter.description} />
      </TableCell>
    </TableRow>
  );
}

/**
 * The parameters. With little room each row is a block, so nothing scrolls sideways. The roles are
 * written because a table that is drawn as blocks loses them in some browsers.
 */
function Parameters(props: { readonly parameters: readonly Parameter[] }): JSX.Element {
  const { t } = useTranslation('api');
  const columns = ['name', 'in', 'need', 'type', 'description'] as const;
  return (
    <div className="@container min-w-0">
      <Table role="table" aria-label={t('operation.parameters')} className="@max-xl:block">
        <TableHeader className="@max-xl:sr-only">
          <TableRow role="row">
            {columns.map((column) => (
              <TableHead key={column} role="columnheader" scope="col">
                {t(`parameter.${column}`)}
              </TableHead>
            ))}
          </TableRow>
        </TableHeader>
        <TableBody className="@max-xl:block">
          {props.parameters.map((parameter) => (
            <ParameterRow key={`${parameter.in ?? ''} ${parameter.name}`} parameter={parameter} />
          ))}
        </TableBody>
      </Table>
    </div>
  );
}

function Contents({ contents }: { readonly contents: readonly Content[] }): JSX.Element {
  return (
    <>
      {contents.map(({ type, schema }) => (
        <div key={type} className="flex min-w-0 flex-col gap-1">
          <p className="font-mono text-xs wrap-anywhere text-muted-foreground">{type}</p>
          {schema !== undefined && <ShapeView shape={schema} level={0} />}
        </div>
      ))}
    </>
  );
}

function Elsewhere({ at }: { readonly at: string | undefined }): JSX.Element | null {
  const { t } = useTranslation('api');
  if (at === undefined) return null;
  return (
    <p className="text-sm wrap-anywhere text-muted-foreground">{t('elsewhere', { ref: at })}</p>
  );
}

function Request({ request }: { readonly request: RequestBody }): JSX.Element {
  const { t } = useTranslation('api');
  return (
    <>
      {request.isRequired && (
        <div>
          <Tag>{t('required')}</Tag>
        </div>
      )}
      <Description source={request.description} />
      <Elsewhere at={request.ref} />
      <Contents contents={request.contents} />
    </>
  );
}

function Answers({ answers }: { readonly answers: readonly Answer[] }): JSX.Element {
  return (
    <ul className="flex min-w-0 flex-col gap-3">
      {answers.map(({ status, description, contents, ref }) => (
        <li key={status} className="flex min-w-0 flex-col gap-1">
          <span className="font-mono text-sm font-medium wrap-anywhere">{status}</span>
          <Description source={description} />
          <Elsewhere at={ref} />
          <Contents contents={contents} />
        </li>
      ))}
    </ul>
  );
}

function OperationPart(props: {
  readonly title: string;
  readonly children: ReactNode;
}): JSX.Element {
  return (
    <div className="flex min-w-0 flex-col gap-2">
      <h5 className="text-sm font-medium">{props.title}</h5>
      {props.children}
    </div>
  );
}

function OperationDetails({ operation }: { readonly operation: Operation }): JSX.Element {
  const { t } = useTranslation('api');
  const { description, parameters, request, responses } = operation;
  const isEmpty =
    description === undefined &&
    parameters.length === 0 &&
    request === undefined &&
    responses.length === 0;
  return (
    <div className="flex min-w-0 flex-col gap-4 border-t p-3">
      {isEmpty && <p className="text-sm text-muted-foreground">{t('operation.nothing')}</p>}
      <Description source={description} />
      {parameters.length > 0 && (
        <OperationPart title={t('operation.parameters')}>
          <Parameters parameters={parameters} />
        </OperationPart>
      )}
      {request !== undefined && (
        <OperationPart title={t('operation.request')}>
          <Request request={request} />
        </OperationPart>
      )}
      {responses.length > 0 && (
        <OperationPart title={t('operation.responses')}>
          <Answers answers={responses} />
        </OperationPart>
      )}
    </div>
  );
}

function OperationLabel({ operation }: { readonly operation: Operation }): JSX.Element {
  const { t } = useTranslation('api');
  return (
    <span className={LINE}>
      <span className="rounded-md border bg-muted px-1.5 py-0.5 font-mono text-xs font-medium">
        {operation.method.toUpperCase()}
      </span>{' '}
      <span className="font-mono wrap-anywhere">{operation.path}</span>{' '}
      {operation.summary !== undefined && (
        <span className="font-normal wrap-anywhere text-muted-foreground">{operation.summary}</span>
      )}{' '}
      {operation.isDeprecated && <Tag>{t('deprecated')}</Tag>}
    </span>
  );
}

function Group({ group }: { readonly group: OperationGroup }): JSX.Element {
  const { t } = useTranslation('api');
  const id = useId();
  return (
    <section aria-labelledby={id} className="flex min-w-0 flex-col gap-2">
      <h3 id={id} className="font-medium wrap-anywhere">
        {group.name ?? t('otherOperations')}
      </h3>
      <div className="flex min-w-0 flex-col divide-y rounded-lg border">
        {group.operations.map((operation) => (
          <div key={operation.id} className="min-w-0">
            <Disclosure
              label={<OperationLabel operation={operation} />}
              className="w-full p-3 hover:bg-muted/50"
              heading={(button) => <h4>{button}</h4>}
            >
              <OperationDetails operation={operation} />
            </Disclosure>
          </div>
        ))}
      </div>
    </section>
  );
}

function Servers({ servers }: { readonly servers: readonly string[] }): JSX.Element | null {
  const { t } = useTranslation('api');
  const id = useId();
  if (servers.length === 0) return null;
  return (
    <div className="flex min-w-0 flex-col gap-1 text-sm">
      <p id={id} className="font-medium">
        {t('servers')}
      </p>
      <ul
        aria-labelledby={id}
        className="flex min-w-0 flex-col gap-1 wrap-anywhere [&_a]:underline [&_a]:underline-offset-4"
      >
        {[...new Set(servers)].map((server) => (
          <li key={server}>
            <SafeLink href={server} />
          </li>
        ))}
      </ul>
    </div>
  );
}

function Notice({ children }: { readonly children: ReactNode }): JSX.Element {
  return <p className="rounded-lg border bg-card px-3 py-2 text-sm">{children}</p>;
}

function ReadDescription({ api }: { readonly api: ApiDescription }): JSX.Element {
  const { t } = useTranslation('api');
  return (
    <div className="flex min-w-0 flex-col gap-6">
      <div className="flex min-w-0 flex-col gap-3">
        <div className={LINE}>
          <h2 className="text-lg font-medium wrap-anywhere">{api.title ?? t('untitled')}</h2>
          {api.version !== undefined && (
            <span className="text-sm wrap-anywhere text-muted-foreground">
              {t('version', { version: api.version })}
            </span>
          )}
        </div>
        <Description source={api.description} />
        <Servers servers={api.servers} />
        {api.isCut && <Notice>{t('cut')}</Notice>}
      </div>
      {api.groups.length === 0 && (
        <p className="text-sm text-muted-foreground">{t('noOperations')}</p>
      )}
      {api.groups.map((group) => (
        <Group key={group.name === null ? 'none' : `tag ${group.name}`} group={group} />
      ))}
    </div>
  );
}

/** A value that is not a description that Tayzu reads: why, and its text. */
function SourceText({ source }: { readonly source: string | object }): JSX.Element {
  const { t } = useTranslation('api');
  return (
    <div className="flex min-w-0 flex-col gap-3">
      <Notice>{t('notRead')}</Notice>
      <pre className="min-w-0 rounded-lg border p-3 text-sm">
        <code className="font-mono wrap-anywhere whitespace-pre-wrap">
          {typeof source === 'string' ? source : JSON.stringify(source, null, 2)}
        </code>
      </pre>
    </div>
  );
}

/** The description of an API, from its YAML or JSON text or from its object. */
export function ApiDescriptionView({ source }: { readonly source: string | object }): JSX.Element {
  const result = useMemo(() => readApi(source), [source]);
  return result.ok ? <ReadDescription api={result.api} /> : <SourceText source={source} />;
}
