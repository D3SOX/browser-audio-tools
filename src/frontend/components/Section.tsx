import type { ReactNode } from 'react';

type SectionProps = {
  title: ReactNode;
  children: ReactNode;
};

/** A numbered step. CSS counters number the visible ones. */
export function Section({ title, children }: SectionProps) {
  return (
    <section className="section">
      <h2 className="section-title">
        <span className="step-number" />
        {title}
      </h2>
      {children}
    </section>
  );
}
