import type { Metadata } from 'next';
import './globals.css';

export const metadata: Metadata = {
  title: 'Introspect · CCA-F Topic 1.3 Prototype',
  description:
    'Throwaway Issue #12 A2UI v1.0 Tutor + Stage workbench for Topic 1.3 Lesson 3 (Multi-Tool Support Agent with Hooks & Escalation).',
};

export default function RootLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  return (
    <html lang="en" className="dark a2ui-dark">
      <body className="min-h-screen bg-slate-950 text-slate-100 antialiased selection:bg-indigo-500/30 selection:text-indigo-100">
        {children}
      </body>
    </html>
  );
}
