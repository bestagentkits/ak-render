import { describe, expect, it } from 'vitest';
import {
  briefsEstimate,
  listEstimate,
  planFrontPage,
  storyEstimate,
} from '../../src/compose/publication-balance.js';

const text = (length: number) => 'x'.repeat(length);
const story = (title: number, summary = 0, body = 0) => ({
  title: text(title),
  ...(summary === 0 ? {} : { summary: text(summary) }),
  ...(body === 0 ? {} : { body: text(body) }),
});

describe('front-page balance', () => {
  it('leaves a page that is already even as it is', () => {
    const plan = planFrontPage(
      [storyEstimate(story(80, 120, 300), true)],
      [storyEstimate(story(60, 100), false)],
      undefined,
      undefined,
    );
    expect(plan).toEqual({ toLead: 0, toRail: 0, insights: 'rail' });
  });

  it('runs the first top story under a short lead and keeps the order', () => {
    const plan = planFrontPage(
      [storyEstimate(story(40), true)],
      [1, 2, 3, 4].map(() => storyEstimate(story(70, 120), false)),
      undefined,
      undefined,
    );
    expect(plan.toLead).toBeGreaterThan(0);
    expect(plan.toRail).toBe(0);
  });

  it('never empties the secondary column and moves no story to a missing rail', () => {
    const plan = planFrontPage(
      [storyEstimate(story(10), true)],
      [storyEstimate(story(90, 200, 800), false)],
      undefined,
      listEstimate(['a takeaway']),
    );
    expect(plan.toLead + plan.toRail).toBe(0);
    expect(plan.insights).not.toBe('rail');
  });

  it('is deterministic for the same content', () => {
    const args = [
      [storyEstimate(story(96, 121, 475), true)],
      [storyEstimate(story(70, 95), false), storyEstimate(story(70, 101), false)],
      briefsEstimate([story(58, 78), story(44, 77)]),
      listEstimate([text(78), text(133)]),
    ] as const;
    expect(planFrontPage(...args)).toEqual(planFrontPage(...args));
  });

  it('counts a picture as column height', () => {
    expect(storyEstimate({ ...story(40), image: { src: 'a.png', alt: 'a' } }, false).picture).toBe(
      true,
    );
  });
});
