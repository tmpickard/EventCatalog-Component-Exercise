import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { createEventService } from '../services/eventService.js';
import type { Event } from '../types/event.js';

const seed: Event[] = [
  {
    id: 17,
    name: 'Seattle Trainer League',
    city: 'Seattle',
    state: 'WA',
    date: '2026-11-14',
    capacity: 32,
    registered: 20,
    format: 'League',
    organizerId: 'user_alice',
  },
];

describe('event service', () => {
  it('can be tested independently and allocates stable unique identifiers', async () => {
    const service = createEventService(seed);
    const input = {
      name: 'New Event',
      city: 'Seattle',
      state: 'WA',
      date: '2026-11-14',
      capacity: 32,
      format: 'League' as const,
    };

    const first = await service.createEvent(input, 'user_bob');
    const second = await service.createEvent(input, 'user_bob');
    assert.equal(first.status, 'created');
    assert.equal(second.status, 'created');
    if (first.status !== 'created' || second.status !== 'created') return;
    assert.equal(first.event.id, 18);
    assert.equal(second.event.id, 19);
    assert.equal((await service.getEventById(18)).status, 'ok');
    const retrieved = await service.getEventById(18);
    assert.equal(retrieved.status === 'ok' ? retrieved.value?.organizerId : undefined, 'user_bob');
    const original = await service.getEventById(17);
    assert.equal(original.status === 'ok' ? original.value?.name : undefined, 'Seattle Trainer League');
  });

  it('reports state-dependent capacity conflicts without mutating the event', async () => {
    const service = createEventService(seed);

    assert.deepEqual(await service.updateEvent(17, 'user_alice', { capacity: 19 }), {
      status: 'capacity-conflict',
    });
    const unchanged = await service.getEventById(17);
    assert.equal(unchanged.status === 'ok' ? unchanged.value?.capacity : undefined, 32);
    assert.equal((await service.updateEvent(17, 'user_alice', { capacity: 20 })).status, 'updated');
  });

  it('enforces ownership and leaves rejected events unchanged', async () => {
    const service = createEventService(seed);

    assert.deepEqual(await service.updateEvent(17, 'user_bob', { name: 'Unauthorized' }), {
      status: 'forbidden',
    });
    const unchanged = await service.getEventById(17);
    assert.equal(
      unchanged.status === 'ok' ? unchanged.value?.name : undefined,
      'Seattle Trainer League',
    );
  });

  it('never applies organizerId from a direct service update', async () => {
    const service = createEventService(seed);
    const changes = Object.assign({ name: 'Updated by owner' }, { organizerId: 'user_bob' });

    const result = await service.updateEvent(17, 'user_alice', changes);
    assert.equal(result.status, 'updated');
    const updated = await service.getEventById(17);
    assert.equal(updated.status === 'ok' ? updated.value?.name : undefined, 'Updated by owner');
    assert.equal(updated.status === 'ok' ? updated.value?.organizerId : undefined, 'user_alice');
  });

  it('filters events by organizer', async () => {
    const service = createEventService([
      seed[0]!,
      { ...seed[0]!, id: 18, organizerId: 'user_bob' },
    ]);

    const result = await service.getEvents(undefined, 'user_alice');
    assert.equal(result.status, 'ok');
    assert.deepEqual(result.status === 'ok' ? result.value.map((event) => event.id) : [], [17]);
  });

  it('deletes an event without changing the IDs of remaining events', async () => {
    const service = createEventService([
      ...seed,
      { ...seed[0]!, id: 18, name: 'Second Event', organizerId: 'user_bob' },
    ]);

    assert.equal(await service.deleteEvent(17, 'user_alice'), 'deleted');
    assert.equal((await service.getEventById(17)).status, 'ok');
    const missing = await service.getEventById(17);
    assert.equal(missing.status === 'ok' ? missing.value : undefined, undefined);
    const remaining = await service.getEventById(18);
    assert.equal(remaining.status === 'ok' ? remaining.value?.id : undefined, 18);
    assert.equal(await service.deleteEvent(18, 'user_alice'), 'forbidden');
    const stillThere = await service.getEventById(18);
    assert.equal(stillThere.status === 'ok' ? stillThere.value?.id : undefined, 18);
  });
});
