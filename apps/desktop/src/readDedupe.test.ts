import { describe, expect, it, vi } from 'vitest';

import { dedupeInFlightRead } from './readDedupe';

describe('in-flight read dedupe', () => {
  it('shares one pending read for the same key and forgets it after settling', async () => {
    let release!: (value: string) => void;
    const pending = new Promise<string>((resolve) => {
      release = resolve;
    });
    const start = vi.fn(() => pending);
    const first = dedupeInFlightRead('listAgents:[]', start);
    const second = dedupeInFlightRead('listAgents:[]', start);
    expect(second).toBe(first);
    expect(start).toHaveBeenCalledTimes(1);

    release('loaded');
    await expect(first).resolves.toBe('loaded');
    await expect(dedupeInFlightRead('listAgents:[]', async () => 'fresh')).resolves.toBe('fresh');
    expect(start).toHaveBeenCalledTimes(1);
  });

  it('does not share different keys and drops a failed read so it can be retried', async () => {
    const first = dedupeInFlightRead('listSources:[]', async () => 'a');
    const second = dedupeInFlightRead('listProjects:[]', async () => 'b');
    await expect(Promise.all([first, second])).resolves.toEqual(['a', 'b']);

    await expect(
      dedupeInFlightRead('listAgents:[]', async () => {
        throw new Error('database busy');
      }),
    ).rejects.toThrow('database busy');
    await expect(dedupeInFlightRead('listAgents:[]', async () => 'retried')).resolves.toBe(
      'retried',
    );
  });
});
