import assert from 'node:assert/strict';
import test from 'node:test';
import { createJobQueue } from '../src/queue.js';

/** A job that finishes only when release() is called. */
function deferredJob(log, name) {
  let release;
  const gate = new Promise((resolve) => {
    release = resolve;
  });
  const task = async () => {
    log.push(`start ${name}`);
    await gate;
    log.push(`end ${name}`);
  };
  return { task, release };
}

test('jobs run one at a time in arrival order and report how many are ahead', async () => {
  const q = createJobQueue({ maxPerUser: 5 });
  const log = [];
  const a = deferredJob(log, 'a');
  const b = deferredJob(log, 'b');
  const c = deferredJob(log, 'c');

  const ja = q.add('u1', a.task);
  const jb = q.add('u2', b.task);
  const jc = q.add('u3', c.task);
  assert.deepEqual([ja.ahead, jb.ahead, jc.ahead], [0, 1, 2]);
  assert.equal(q.size, 3);

  await new Promise((r) => setImmediate(r));
  assert.deepEqual(log, ['start a']);

  a.release();
  await ja.done;
  await new Promise((r) => setImmediate(r));
  assert.deepEqual(log, ['start a', 'end a', 'start b']);

  b.release();
  c.release();
  await jc.done;
  assert.deepEqual(log, ['start a', 'end a', 'start b', 'end b', 'start c', 'end c']);
  assert.equal(q.size, 0);
});

test('per-user limit rejects extra jobs and frees the slot when one finishes', async () => {
  const q = createJobQueue({ maxPerUser: 2 });
  const log = [];
  const a = deferredJob(log, 'a');
  const b = deferredJob(log, 'b');

  const ja = q.add('u1', a.task);
  q.add('u1', b.task);
  const rejected = q.add('u1', async () => {});
  assert.equal(rejected.accepted, false);
  assert.equal(rejected.userPending, 2);

  // Other people are not affected by u1's limit.
  const other = q.add('u2', async () => {});
  assert.equal(other.accepted, true);
  assert.equal(other.ahead, 2);

  a.release();
  await ja.done;
  const again = q.add('u1', async () => {});
  assert.equal(again.accepted, true);

  b.release();
  await again.done;
  assert.equal(q.size, 0);
});

test('a failing job does not block the jobs behind it', async () => {
  const q = createJobQueue({ maxPerUser: 3 });
  const failing = q.add('u1', async () => {
    throw new Error('boom');
  });
  const next = q.add('u1', async () => 'ok');

  await assert.rejects(failing.done, /boom/);
  assert.equal(await next.done, 'ok');
  assert.equal(q.size, 0);
});
