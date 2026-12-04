// HTTP API tests: lobby -> join -> start -> draw -> mark -> claim, on a random port.
// Run with: npm test  (Node's built-in test runner, zero dependencies)

const test = require('node:test');
const assert = require('node:assert/strict');
const { server } = require('../server');

let base;

test.before(async () => {
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  base = `http://127.0.0.1:${server.address().port}`;
});

test.after(async () => {
  server.closeAllConnections();
  await new Promise((resolve) => server.close(resolve));
});

async function api(method, path, body) {
  const res = await fetch(base + path, {
    method,
    headers: body ? { 'Content-Type': 'application/json' } : undefined,
    body: body ? JSON.stringify(body) : undefined,
  });
  const text = await res.text();
  let json;
  try {
    json = JSON.parse(text);
  } catch {
    // Keep the status visible instead of failing with a JSON SyntaxError.
    json = { nonJson: text.slice(0, 200) };
  }
  return { status: res.status, json };
}

async function openLobby() {
  await api('POST', '/api/game/reset');
  const { json } = await api('POST', '/api/game/open');
  return json.joinCode;
}

// Draw until every number in the given cells has been called.
async function drawUntilCalled(ticket, cells) {
  const needed = new Set(cells.map(([r, c]) => ticket[r][c]).filter((v) => v !== 'FREE'));
  const { json: state } = await api('GET', '/api/game/state');
  for (const n of state.drawn) needed.delete(n);
  for (let i = 0; i < 75 && needed.size; i++) {
    const { json } = await api('POST', '/api/draw');
    needed.delete(json.number);
  }
  assert.equal(needed.size, 0, 'all needed numbers were drawn');
}

async function markAll(playerId, cells) {
  for (const [row, col] of cells) {
    const { status } = await api('POST', '/api/mark', { playerId, row, col });
    assert.equal(status, 200);
  }
}

const ROW0 = [[0, 0], [0, 1], [0, 2], [0, 3], [0, 4]];
const ROW1 = [[1, 0], [1, 1], [1, 2], [1, 3], [1, 4]];

test('opening a lobby gives a 6-character code without ambiguous characters', async () => {
  const code = await openLobby();
  assert.match(code, /^[A-HJ-NP-Z2-9]{6}$/);
  const { json } = await api('GET', '/api/game/state');
  assert.equal(json.status, 'lobby');
  assert.equal(json.active, false);
});

test('joining checks the code, the name, and duplicate names', async () => {
  const code = await openLobby();
  assert.equal((await api('POST', '/api/join', { code: 'WRONG1', name: 'Ann' })).status, 403);
  assert.equal((await api('POST', '/api/join', { code, name: '  ' })).status, 400);

  const ok = await api('POST', '/api/join', { code: code.toLowerCase(), name: 'Ann' });
  assert.equal(ok.status, 200);
  assert.equal(ok.json.name, 'Ann');
  assert.equal(ok.json.ticket[2][2], 'FREE');

  assert.equal((await api('POST', '/api/join', { code, name: 'ann' })).status, 409);
});

test('the game cannot start empty, and nobody can join once it has started', async () => {
  const code = await openLobby();
  assert.equal((await api('POST', '/api/game/start')).status, 400);
  await api('POST', '/api/join', { code, name: 'Ann' });
  assert.equal((await api('POST', '/api/game/start')).status, 200);
  assert.equal((await api('POST', '/api/join', { code, name: 'Bob' })).status, 400);
});

test('drawing gives unique numbers 1-75 and stops after 75', async () => {
  const code = await openLobby();
  await api('POST', '/api/join', { code, name: 'Ann' });
  await api('POST', '/api/game/start');
  const seen = new Set();
  for (let i = 0; i < 75; i++) {
    const { json } = await api('POST', '/api/draw');
    assert.ok(json.number >= 1 && json.number <= 75);
    assert.ok(!seen.has(json.number), `duplicate draw ${json.number}`);
    seen.add(json.number);
  }
  const { json } = await api('POST', '/api/draw');
  assert.equal(json.number, null);
  assert.equal(json.state.remainingCount, 0);
});

test('a number can only be marked after it has been called', async () => {
  const code = await openLobby();
  const { json: ann } = await api('POST', '/api/join', { code, name: 'Ann' });
  await api('POST', '/api/game/start');
  const res = await api('POST', '/api/mark', { playerId: ann.playerId, row: 0, col: 0 });
  assert.equal(res.status, 400);
});

test('claims follow the order 1 Line -> 2 Lines -> Full House and are validated', async () => {
  const code = await openLobby();
  const { json: ann } = await api('POST', '/api/join', { code, name: 'Ann' });
  await api('POST', '/api/game/start');
  const id = ann.playerId;

  // Nothing marked yet: no claim is valid.
  assert.equal((await api('POST', '/api/claim', { playerId: id, tier: 'line1' })).status, 400);
  assert.equal((await api('POST', '/api/claim', { playerId: id, tier: 'bogus' })).status, 400);

  await drawUntilCalled(ann.ticket, ROW0);
  await markAll(id, ROW0);
  // One line is not enough for 2 Lines.
  assert.equal((await api('POST', '/api/claim', { playerId: id, tier: 'line2' })).status, 400);
  const line1 = await api('POST', '/api/claim', { playerId: id, tier: 'line1' });
  assert.equal(line1.status, 200);
  assert.equal(line1.json.state.winners.line1.name, 'Ann');
  // A prize can only be claimed once.
  assert.equal((await api('POST', '/api/claim', { playerId: id, tier: 'line1' })).status, 400);

  await drawUntilCalled(ann.ticket, ROW1);
  await markAll(id, ROW1);
  assert.equal((await api('POST', '/api/claim', { playerId: id, tier: 'line2' })).status, 200);
  assert.equal((await api('POST', '/api/claim', { playerId: id, tier: 'fullHouse' })).status, 400);

  const all = [];
  for (let r = 0; r < 5; r++) for (let c = 0; c < 5; c++) if (r > 1) all.push([r, c]);
  await drawUntilCalled(ann.ticket, all);
  await markAll(id, all.filter(([r, c]) => !(r === 2 && c === 2)));
  const full = await api('POST', '/api/claim', { playerId: id, tier: 'fullHouse' });
  assert.equal(full.status, 200);
  assert.equal(full.json.state.winners.fullHouse.name, 'Ann');
});

test('public state does not include tickets or marks', async () => {
  const code = await openLobby();
  await api('POST', '/api/join', { code, name: 'Ann' });
  const { json } = await api('GET', '/api/game/state');
  const p = json.players[0];
  assert.equal(p.name, 'Ann');
  assert.equal(p.ticket, undefined);
  assert.equal(p.marks, undefined);
  assert.equal(json.joinCode, undefined);
});

test('2 Lines cannot be claimed before 1 Line, even with two full lines', async () => {
  const code = await openLobby();
  const { json: ann } = await api('POST', '/api/join', { code, name: 'Ann' });
  await api('POST', '/api/game/start');
  const id = ann.playerId;
  await drawUntilCalled(ann.ticket, [...ROW0, ...ROW1]);
  await markAll(id, [...ROW0, ...ROW1]);
  assert.equal((await api('POST', '/api/claim', { playerId: id, tier: 'line2' })).status, 400);
  assert.equal((await api('POST', '/api/claim', { playerId: id, tier: 'line1' })).status, 200);
  assert.equal((await api('POST', '/api/claim', { playerId: id, tier: 'line2' })).status, 200);
});

test('mark: unknown player, before start, FREE cell, toggle off, and bad coordinates', async () => {
  const code = await openLobby();
  const { json: ann } = await api('POST', '/api/join', { code, name: 'Ann' });
  const id = ann.playerId;
  assert.equal((await api('POST', '/api/mark', { playerId: id, row: 0, col: 0 })).status, 400, 'before start');
  await api('POST', '/api/game/start');
  assert.equal((await api('POST', '/api/mark', { playerId: 'nobody', row: 0, col: 0 })).status, 404);

  const free = await api('POST', '/api/mark', { playerId: id, row: 2, col: 2 });
  assert.equal(free.status, 200);
  assert.deepEqual(free.json.marks, ['2-2']);

  await drawUntilCalled(ann.ticket, [[0, 0]]);
  assert.ok((await api('POST', '/api/mark', { playerId: id, row: 0, col: 0 })).json.marks.includes('0-0'));
  assert.ok(!(await api('POST', '/api/mark', { playerId: id, row: 0, col: 0 })).json.marks.includes('0-0'), 'second tap unmarks');

  for (const [row, col] of [[9, 0], [-1, 0], [0, 5], [undefined, 0], ['0', 0], [1.5, 0]]) {
    const res = await api('POST', '/api/mark', { playerId: id, row, col });
    assert.equal(res.status, 400, `row=${row} col=${col}`);
  }
});

test('player list needs the join code (any case)', async () => {
  const code = await openLobby();
  await api('POST', '/api/join', { code, name: 'Ann' });
  assert.equal((await api('GET', '/api/game/players')).status, 403);
  assert.equal((await api('GET', '/api/game/players?code=WRONG1')).status, 403);
  const ok = await api('GET', `/api/game/players?code=${code.toLowerCase()}`);
  assert.equal(ok.status, 200);
  assert.deepEqual(ok.json.players.map((p) => p.name), ['Ann']);
});

test('no game: join is 404, draw is 400; unknown player cannot claim', async () => {
  await api('POST', '/api/game/reset');
  assert.equal((await api('POST', '/api/join', { code: 'ABCDEF', name: 'Ann' })).status, 404);
  assert.equal((await api('POST', '/api/draw')).status, 400);

  const code = await openLobby();
  await api('POST', '/api/join', { code, name: 'Ann' });
  assert.equal((await api('POST', '/api/draw')).status, 400, 'draw before start');
  await api('POST', '/api/game/start');
  assert.equal((await api('POST', '/api/claim', { playerId: 'nobody', tier: 'line1' })).status, 404);
});

test('a game holds at most 50 players', async () => {
  const code = await openLobby();
  for (let i = 1; i <= 50; i++) {
    assert.equal((await api('POST', '/api/join', { code, name: `P${i}` })).status, 200);
  }
  const full = await api('POST', '/api/join', { code, name: 'P51' });
  assert.equal(full.status, 400);
  assert.match(full.json.error, /full/i);
});

test('pages are served, and paths outside public/ are not', async () => {
  for (const page of ['/', '/admin', '/join', '/player', '/spectate', '/guide']) {
    const res = await fetch(base + page);
    assert.equal(res.status, 200, page);
    assert.match(res.headers.get('content-type'), /text\/html/);
  }
  for (const evil of ['/..%2fserver.js', '/../server.js', '/%2e%2e/server.js']) {
    const res = await fetch(base + evil);
    const body = await res.text();
    assert.ok(!body.includes('require(\'http\')'), `${evil} leaked server.js`);
  }
});

test('sound mode: defaults to room, can be set when opening, and changed in the lobby or game', async () => {
  await api('POST', '/api/game/reset');
  await api('POST', '/api/game/open');
  assert.equal((await api('GET', '/api/game/state')).json.soundMode, 'room');

  await api('POST', '/api/game/reset');
  await api('POST', '/api/game/open', { soundMode: 'remote' });
  assert.equal((await api('GET', '/api/game/state')).json.soundMode, 'remote');

  const set = await api('POST', '/api/game/sound-mode', { soundMode: 'room' });
  assert.equal(set.status, 200);
  assert.equal(set.json.state.soundMode, 'room');

  assert.equal((await api('POST', '/api/game/sound-mode', { soundMode: 'loud' })).status, 400);
  await api('POST', '/api/game/open', { soundMode: 'party' });
  assert.equal((await api('GET', '/api/game/state')).json.soundMode, 'room', 'unknown mode falls back to room');

  await api('POST', '/api/game/reset');
  assert.equal((await api('POST', '/api/game/sound-mode', { soundMode: 'room' })).status, 409, 'no game');
});

test('bad or null JSON bodies never cause a 500 on open or sound-mode', async () => {
  async function raw(path, body) {
    const res = await fetch(base + path, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body });
    return res.status;
  }
  await api('POST', '/api/game/reset');
  assert.equal(await raw('/api/game/open', 'null'), 200, 'open with null body still opens a lobby');
  assert.equal(await raw('/api/game/open', '{not json'), 200, 'open with broken JSON still opens a lobby');
  assert.equal((await api('GET', '/api/game/state')).json.soundMode, 'room');
  await api('POST', '/api/game/open');
  assert.equal(await raw('/api/game/sound-mode', 'null'), 400);
  assert.equal(await raw('/api/game/sound-mode', '{not json'), 400);
});

test('names longer than 30 characters are refused (the join form already limits to 30)', async () => {
  const code = await openLobby();
  assert.equal((await api('POST', '/api/join', { code, name: 'x'.repeat(31) })).status, 400);
  assert.equal((await api('POST', '/api/join', { code, name: 'y'.repeat(30) })).status, 200);
});
