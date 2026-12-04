// Game-rule tests: ticket generation and line / full-house detection.
// Run with: npm test  (Node's built-in test runner, zero dependencies)

const test = require('node:test');
const assert = require('node:assert/strict');
const { generateTicket, countCompleteLines, isFullHouse } = require('../server');

const RANGES = [
  [1, 15], // B
  [16, 30], // I
  [31, 45], // N
  [46, 60], // G
  [61, 75], // O
];

function playerWith(marks) {
  return { ticket: generateTicket(), marks: new Set(['2-2', ...marks]) };
}

test('ticket is a 5x5 grid with a FREE centre', () => {
  const t = generateTicket();
  assert.equal(t.length, 5);
  for (const row of t) assert.equal(row.length, 5);
  assert.equal(t[2][2], 'FREE');
});

test('each column stays inside its B-I-N-G-O range, without duplicates', () => {
  for (let run = 0; run < 50; run++) {
    const t = generateTicket();
    for (let c = 0; c < 5; c++) {
      const [min, max] = RANGES[c];
      const col = t.map((row) => row[c]).filter((v) => v !== 'FREE');
      assert.equal(col.length, c === 2 ? 4 : 5);
      assert.equal(new Set(col).size, col.length, `duplicate in column ${c}`);
      for (const n of col) {
        assert.ok(Number.isInteger(n) && n >= min && n <= max, `column ${c} has ${n}`);
      }
    }
  }
});

test('no lines with only the FREE centre marked', () => {
  assert.equal(countCompleteLines(playerWith([])), 0);
});

test('a full row counts as one line', () => {
  const p = playerWith(['0-0', '0-1', '0-2', '0-3', '0-4']);
  assert.equal(countCompleteLines(p), 1);
});

test('a full column counts as one line', () => {
  const p = playerWith(['0-3', '1-3', '2-3', '3-3', '4-3']);
  assert.equal(countCompleteLines(p), 1);
});

test('both diagonals count, using the FREE centre', () => {
  const p = playerWith(['0-0', '1-1', '3-3', '4-4', '0-4', '1-3', '3-1', '4-0']);
  assert.equal(countCompleteLines(p), 2);
});

test('the middle row is complete with the FREE centre plus four marks', () => {
  const p = playerWith(['2-0', '2-1', '2-3', '2-4']);
  assert.equal(countCompleteLines(p), 1);
});

test('an incomplete line does not count', () => {
  const p = playerWith(['0-0', '0-1', '0-2', '0-3']);
  assert.equal(countCompleteLines(p), 0);
});

test('full house needs all 25 cells; it also completes all 12 lines', () => {
  const all = [];
  for (let r = 0; r < 5; r++) for (let c = 0; c < 5; c++) all.push(`${r}-${c}`);
  const full = playerWith(all);
  assert.equal(isFullHouse(full), true);
  assert.equal(countCompleteLines(full), 12);

  const almost = playerWith(all.filter((k) => k !== '4-4'));
  assert.equal(isFullHouse(almost), false);
});
