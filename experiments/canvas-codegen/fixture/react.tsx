import type { PropsWithChildren } from 'react';

type Base = PropsWithChildren<{ className: string; lang?: string }>;
export function Panel({ variant, ...rest }: Base & { variant: 'ink' | 'paper' }) {
  return <section data-variant={variant} {...rest} />;
}
export function Heading({ level, ...rest }: Base & { level: 1 | 2 | 3 }) {
  const Tag = level === 1 ? 'h1' : level === 2 ? 'h2' : 'h3';
  return <Tag {...rest} />;
}
export function Label({ tone, ...rest }: Base & { tone: 'accent' | 'muted' }) {
  return <span data-tone={tone} {...rest} />;
}
