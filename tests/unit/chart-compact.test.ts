import { describe, expect, it } from 'vitest';
import { compactHeatmap } from '../../src/render/chart-compact.js';

const DAYS = ['Thứ Hai', 'Thứ Ba', 'Thứ Tư', 'Thứ Năm', 'Thứ Sáu', 'Thứ Bảy', 'Chủ nhật'];
const TIMES = ['Buổi sáng sớm', 'Buổi trưa', 'Đêm khuya'];

describe('the narrow heatmap', () => {
  it('keeps the last column label whole inside the drawing', () => {
    const { body, viewBox } = compactHeatmap(TIMES, DAYS, []);
    const labels = [
      ...body.matchAll(/<text class="ak-chart-label" x="([\d.]+)"[^>]*>([^<]*)<\/text>/gu),
    ].map((match) => ({ x: Number(match[1]), text: match[2] ?? '' }));
    const last = labels.at(-1);
    expect(last?.text).toBe('Chủ nhật');
    // Eight units is the advance the drawing allows for one character.
    expect((last?.x ?? 0) + ([...(last?.text ?? '')].length * 8) / 2).toBeLessThanOrEqual(
      viewBox.width,
    );
  });
});
