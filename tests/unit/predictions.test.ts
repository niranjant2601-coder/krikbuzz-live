import { describe, expect, it } from 'vitest';
import { getRunsBucket, scorePredictionBucket } from '@krikbuzz/shared';

describe('Prediction bucketing and scoring', () => {
  it('maps over runs (including extras) to the correct bucket', () => {
    expect(getRunsBucket(0)).toBe('0-5');
    expect(getRunsBucket(5)).toBe('0-5');
    expect(getRunsBucket(6)).toBe('6-10');
    expect(getRunsBucket(10)).toBe('6-10');
    expect(getRunsBucket(11)).toBe('11+');
    expect(getRunsBucket(24)).toBe('11+');
  });

  it('scores exact = 10, adjacent = 3, non-adjacent = 0', () => {
    expect(scorePredictionBucket('0-5', '0-5')).toBe(10);
    expect(scorePredictionBucket('6-10', '6-10')).toBe(10);
    expect(scorePredictionBucket('11+', '11+')).toBe(10);

    expect(scorePredictionBucket('0-5', '6-10')).toBe(3);
    expect(scorePredictionBucket('6-10', '0-5')).toBe(3);
    expect(scorePredictionBucket('6-10', '11+')).toBe(3);
    expect(scorePredictionBucket('11+', '6-10')).toBe(3);

    expect(scorePredictionBucket('0-5', '11+')).toBe(0);
    expect(scorePredictionBucket('11+', '0-5')).toBe(0);
  });
});
