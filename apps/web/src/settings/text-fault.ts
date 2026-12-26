/** What is wrong with a text that a person edits, and on which line. `whole`: no line in particular. */
export type TextFault =
  { readonly kind: 'syntax' | 'refused'; readonly line: number } | { readonly kind: 'whole' };

/** A text that is not sent, because it cannot be read. */
export class TextFaultError extends Error {
  override name = 'TextFaultError';
  readonly fault: TextFault;

  constructor(fault: TextFault) {
    super('The text cannot be read');
    this.fault = fault;
  }
}
