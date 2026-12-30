import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import {
  AGENT_REPORT,
  type AgentReport,
  type Artifact,
  agentCost,
  MEASURED_TASKS,
  markdown,
} from '../browser/bench-3d-report.js';

const artifacts = fileURLToPath(new URL('../../docs/artifacts/', import.meta.url));
const read = (name: string) => readFileSync(`${artifacts}${name}`, 'utf8');
const report = JSON.parse(read(AGENT_REPORT)) as AgentReport;
const baseline = JSON.parse(read('benchmark-3d.json')) as Artifact;

describe('3D benchmark report', () => {
  it('commits the agent cost the live-model report gives', () => {
    for (const { fixture, agent } of baseline.fixtures) {
      expect(agent, fixture).toEqual(agentCost(fixture, agent.specBytes, report));
    }
    const measured = baseline.fixtures.filter((f) => f.agent.source === 'measured');
    expect(measured.map((f) => f.fixture).sort()).toEqual(Object.keys(MEASURED_TASKS).sort());
  });

  it('commits the Markdown its JSON renders to', () => {
    expect(read('benchmark-3d.md')).toBe(markdown(baseline));
  });

  it('keeps the labelled estimate where no task was measured', () => {
    expect(agentCost('scene-3d-basic', 1276, report)).toEqual({
      specBytes: 1276,
      specTokensEstimate: 319,
      roundTrips: 2,
      source: 'assumed',
    });
  });
});
