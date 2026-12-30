import type { ComponentChildren } from 'preact';

export function SectionTitle({ children }: { children: ComponentChildren }) {
  return <h2 class="text-xs font-semibold uppercase tracking-wide opacity-70">{children}</h2>;
}

export function Card({ title, class: extra = '', children }: { title?: string; class?: string; children: ComponentChildren }) {
  return (
    <section class={`card flex flex-col gap-3 rounded-box border border-base-300 bg-base-100 p-4 ${extra}`}>
      {title && <SectionTitle>{title}</SectionTitle>}
      {children}
    </section>
  );
}
