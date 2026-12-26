/** A value as JSON, closed until the person opens it. All of it is text: no link comes from it. */
export function JsonDetails(props: {
  readonly summary: string;
  readonly value: unknown;
}): React.JSX.Element {
  return (
    <details>
      <summary className="cursor-pointer rounded-md outline-none focus-visible:ring-3 focus-visible:ring-ring/50">
        {props.summary}
      </summary>
      {/* Its lines wrap, so that nothing scrolls to the side. */}
      <pre className="mt-2 rounded-lg border bg-muted/50 p-3 font-mono text-xs wrap-anywhere whitespace-pre-wrap">
        {JSON.stringify(props.value, null, 2)}
      </pre>
    </details>
  );
}
