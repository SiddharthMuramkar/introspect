/**
 * Canonical Architect Foundations Mock Exam scenario archetype codes.
 *
 * Kept in a zero-dependency, client-safe module so `'use client'` UI components
 * (via `src/lib/assessments/scenario-labels.ts`) never pull server-side content
 * schemas, exam registries, or exam contracts into browser bundles.
 */
export const SCENARIO_ARCHETYPES = ['A1', 'A2', 'A3', 'A4', 'A5', 'A6'] as const;

export type ScenarioArchetype = (typeof SCENARIO_ARCHETYPES)[number];
