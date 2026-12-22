/**
 * Compares drawn icons by their shape (the SVG child elements and their attributes), so a
 * test never depends on the class names or the size of the `<svg>` element.
 */
import type { LucideIcon } from 'lucide-react';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';

function shapeOf(svg: Element): string {
  return Array.from(svg.children, (child) => {
    const attributes = Array.from(child.attributes, ({ name, value }) => `${name}=${value}`);
    return `${child.localName}(${attributes.sort().join(' ')})`;
  }).join(' ');
}

/** The shape of every icon drawn inside `root`, in document order. */
export function shapesIn(root: Element): string[] {
  return Array.from(root.querySelectorAll('svg'), shapeOf);
}

/** The shape that `icon` of `lucide-react` draws. */
export function shapeOfIcon(icon: LucideIcon): string {
  const markup = renderToStaticMarkup(createElement(icon));
  const svg = new DOMParser().parseFromString(markup, 'text/html').querySelector('svg');
  if (svg === null) throw new Error('The icon drew no svg element');
  return shapeOf(svg);
}
