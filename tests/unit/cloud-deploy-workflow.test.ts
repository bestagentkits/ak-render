import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { parse } from 'yaml';

const read = (path: string) => readFileSync(new URL(`../../${path}`, import.meta.url), 'utf8');

interface Workflow {
  on: { workflow_dispatch: { inputs: Record<string, { options?: string[]; default?: unknown }> } };
  jobs: { deploy: { steps: { name?: string; run?: string }[] } };
}

describe('the cloud deploy workflow', () => {
  const workflow = parse(read('.github/workflows/cloud-deploy.yml')) as Workflow;
  const input = workflow.on.workflow_dispatch.inputs['base-url'];
  const smoke = workflow.jobs.deploy.steps.find((step) => step.name === 'Live smoke test')?.run;

  it('sends its smoke token only to the hosts a run can choose', () => {
    const allowed = /^\s*(https:\S+)\) ;;$/m.exec(smoke ?? '')?.[1]?.split('|');
    expect(allowed).toEqual(input?.options);
    expect(input?.options).toContain(input?.default);
  });

  it('only applies expiry rules to temporary storage', () => {
    const commands = workflow.jobs.deploy.steps.flatMap((step) =>
      [...(step.run ?? '').matchAll(/bucket lifecycle set (\S+) --file (\S+)/g)].map(
        ([, bucket, rules]) => [bucket, rules],
      ),
    );
    expect(commands).toEqual([
      ['ak-render-shares', 'r2-lifecycle.json'],
      ['ak-render-live-media', 'r2-live-media-lifecycle.json'],
    ]);
  });

  it('names one workers.dev subdomain, the same one the README uses', () => {
    const subdomains = (text: string) =>
      [...text.matchAll(/ak-render-cloud\.([a-z0-9-]+)\.workers\.dev/g)].map((match) => match[1]);
    const named = new Set([
      ...subdomains(read('.github/workflows/cloud-deploy.yml')),
      ...subdomains(read('apps/cloud/README.md')),
    ]);
    expect([...named]).toEqual(['digitop']);
  });
});
