/** A text or an object of an entity, whole and as code. */
export function CodeText({ source }: { readonly source: string | object }): React.JSX.Element {
  return (
    <pre className="min-w-0 rounded-lg border p-3 text-sm">
      <code className="font-mono wrap-anywhere whitespace-pre-wrap">
        {typeof source === 'string' ? source : JSON.stringify(source, null, 2)}
      </code>
    </pre>
  );
}
