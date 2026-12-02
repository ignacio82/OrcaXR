import assert from 'node:assert/strict';
import test from 'node:test';
import { PlateQueueStore, type PlateQueueStorage } from '../PlateQueueStore';

class MemoryStorage implements PlateQueueStorage {
  private readonly map = new Map<string, string>();
  getItem(key: string): string | null {
    return this.map.get(key) ?? null;
  }
  setItem(key: string, value: string): void {
    this.map.set(key, value);
  }
}

void test('PlateQueueStore persists transitions and hands off to next queued plate without mutating project state', () => {
  const storage = new MemoryStorage();
  let now = 1_000;
  const store = new PlateQueueStore(storage, () => now);

  store.enqueue('proj-1', 'plate-1', 'Plate 1', 'sha256:aaa');
  now = 2_000;
  store.enqueue('proj-1', 'plate-2', 'Plate 2', 'sha256:bbb');
  now = 3_000;
  store.markPrinting('proj-1', 'plate-1', 'Plate 1', 'sha256:aaa', 'plate1.gcode', 'printer-u1');

  const reloaded = new PlateQueueStore(storage, () => now);
  assert.equal(reloaded.entriesForProject('proj-1').length, 2);
  assert.equal(reloaded.statusFor('proj-1', 'plate-1', 'sha256:aaa')?.status, 'printing');

  now = 4_000;
  const next = reloaded.onPrinterJobState('printer-u1', 'plate1.gcode', 'complete');
  assert.equal(next?.plateId, 'plate-2');
  assert.equal(reloaded.statusFor('proj-1', 'plate-1', 'sha256:aaa')?.status, 'completed');
});
