import { test } from 'node:test';
import assert from 'node:assert/strict';
import { lineBridges } from '../src/engine/bridges.js';

const line = (...xy) => {
  const points = [];
  for (let i = 0; i < xy.length; i += 2) points.push({ x: xy[i], y: xy[i + 1] });
  return { kind: 'poly', points, poly: points };
};

test('a horizontal link hops over the vertical one it crosses, whichever is drawn first', () => {
  const across = line(0, 100, 200, 100), down = line(80, 0, 80, 200);
  for (const routes of [[across, down], [down, across]]) {
    const bridges = lineBridges(routes);
    assert.deepEqual([...bridges.get(across)], [[0, [{ from: 80, to: 80 }]]]);
    assert.equal(bridges.has(down), false);
  }
});

test('the hop is on the segment that crosses, measured from where that segment starts', () => {
  const stepped = line(0, 0, 0, 100, 200, 100), down = line(150, 0, 150, 200);
  assert.deepEqual([...lineBridges([stepped, down]).get(stepped)], [[1, [{ from: 150, to: 150 }]]]);
});

test('lines crossed close together share one bridge, and those further apart get their own', () => {
  const across = line(0, 100, 300, 100);
  const bridges = lineBridges([across, line(80, 0, 80, 200), line(88, 0, 88, 200), line(200, 0, 200, 200)]);
  assert.deepEqual(bridges.get(across).get(0), [{ from: 80, to: 88 }, { from: 200, to: 200 }]);
});

test('links that only meet at an end, share a corridor or miss each other get no bridge', () => {
  const across = line(0, 100, 200, 100);
  assert.equal(lineBridges([across, line(100, 100, 100, 300)]).size, 0, 'a T junction');
  assert.equal(lineBridges([across, line(50, 100, 150, 100)]).size, 0, 'collinear');
  assert.equal(lineBridges([across, line(300, 0, 300, 200)]).size, 0, 'apart');
  assert.equal(lineBridges([line(0, 0, 0, 100, 200, 100)]).size, 0, 'a link never hops over itself');
});

test('no hop inside a rounded bend or under an arrowhead: the other link hops instead', () => {
  // Crossing 8 from the horizontal link's end, where its arrowhead is: the vertical link takes the hop.
  const across = line(0, 100, 200, 100), down = line(192, 0, 192, 200);
  const bridges = lineBridges([across, down]);
  assert.equal(bridges.has(across), false);
  assert.deepEqual(bridges.get(down).get(0), [{ from: 100, to: 100 }]);
});

test('between two slanted links, the one drawn later hops', () => {
  const rising = line(0, 200, 200, 0), falling = line(0, 0, 200, 200);
  const bridges = lineBridges([rising, falling]);
  assert.equal(bridges.has(rising), false);
  assert.equal(bridges.get(falling).get(0).length, 1);
});

test('a curved link never hops: the straight one hops over it', () => {
  const sampled = [];
  for (let x = 0; x <= 200; x += 10) sampled.push({ x, y: 100 + Math.sin(x / 40) });
  const curve = { kind: 'bezier', points: [sampled[0], sampled[5], sampled[15], sampled[20]], poly: sampled };
  const down = line(95, 0, 95, 200);
  const bridges = lineBridges([curve, down]);
  assert.equal(bridges.has(curve), false);
  assert.equal(bridges.get(down).get(0).length, 1);
});
