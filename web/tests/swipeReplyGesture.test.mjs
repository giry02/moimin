import assert from 'node:assert/strict';
import test from 'node:test';
import { beginSwipeReplyGesture, finishSwipeReplyGesture, moveSwipeReplyGesture, SWIPE_REPLY_THRESHOLD } from '../src/together/swipeReplyGesture.ts';

const start = () => beginSwipeReplyGesture({ pointerId: 1, x: 30, y: 60, enabled: true, targetAllowed: true, pointerType: 'touch', isPrimary: true, button: 0 });
const move = (gesture, dx, dy = 0) => moveSwipeReplyGesture(gesture, { pointerId: 1, x: 30 + dx, y: 60 + dy });

test('right swipe follows the finger to the threshold and resists further movement', () => {
  const active = move(start(), SWIPE_REPLY_THRESHOLD - 8);
  assert.equal(active.offset, SWIPE_REPLY_THRESHOLD - 8);
  const ready = move(active, SWIPE_REPLY_THRESHOLD + 20, 12);
  assert.ok(ready.offset >= SWIPE_REPLY_THRESHOLD && ready.offset < SWIPE_REPLY_THRESHOLD + 20);
  assert.deepEqual(finishSwipeReplyGesture(ready, 1), { gesture: null, reply: true, suppressClick: true });
});

test('a short or withdrawn drag leaves the reply unset but skips the bubble click', () => {
  const short = move(start(), 20);
  assert.deepEqual(finishSwipeReplyGesture(short, 1), { gesture: null, reply: false, suppressClick: true });
  const withdrawn = move(move(start(), SWIPE_REPLY_THRESHOLD + 12), -3);
  assert.deepEqual(finishSwipeReplyGesture(withdrawn, 1), { gesture: null, reply: false, suppressClick: true });
});

test('vertical scrolling and a leftward drag do not become right-swipe replies', () => {
  for (const blocked of [move(start(), 7, 20), move(start(), -15)]) {
    assert.equal(blocked.phase, 'BLOCKED');
    assert.equal(finishSwipeReplyGesture(move(blocked, 90), 1).reply, false);
  }
});
