// Tests for public/sounds.js, loaded into a fake browser window with a stub Web Audio API.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const SRC = fs.readFileSync(path.join(__dirname, '..', 'public', 'sounds.js'), 'utf8');

function load({ withAudio = true, store = {}, blockStorage = false } = {}) {
  const started = [];
  const contexts = [];
  class FakeParam {
    setValueAtTime() {}
    exponentialRampToValueAtTime() {}
  }
  class FakeNode {
    constructor() {
      this.gain = new FakeParam();
      this.frequency = new FakeParam();
    }
    connect() {}
    start() {
      started.push(this.type || 'node');
    }
    stop() {}
  }
  class FakeAudioContext {
    constructor() {
      this.state = 'suspended';
      this.currentTime = 0;
      this.sampleRate = 8000;
      this.destination = {};
      this.listeners = [];
      contexts.push(this);
    }
    // Like real browsers: resume() is async and the state changes later.
    resume() {
      return Promise.resolve().then(() => this.setState('running'));
    }
    setState(st) {
      this.state = st;
      this.listeners.forEach((fn) => fn());
    }
    addEventListener(type, fn) {
      if (type === 'statechange') this.listeners.push(fn);
    }
    createGain() {
      return new FakeNode();
    }
    createOscillator() {
      return new FakeNode();
    }
    createBufferSource() {
      return new FakeNode();
    }
    createBuffer(_ch, len) {
      return { getChannelData: () => new Float32Array(len) };
    }
  }
  const vibrations = [];
  const blocked = () => {
    throw new Error('SecurityError: storage blocked');
  };
  const window = {
    localStorage: blockStorage
      ? { getItem: blocked, setItem: blocked }
      : {
          getItem: (k) => (k in store ? store[k] : null),
          setItem: (k, v) => (store[k] = String(v)),
        },
    navigator: { vibrate: (p) => vibrations.push(p) },
    console: { warn() {} },
  };
  if (withAudio) window.AudioContext = FakeAudioContext;
  window.window = window;
  vm.runInNewContext(SRC, window);
  return { Sound: window.Sound, started, store, vibrations, contexts };
}

const tick = () => new Promise((r) => setTimeout(r, 0));

test('sounds are silent until unlocked by a tap', async () => {
  const { Sound, started } = load();
  Sound.play('line1');
  assert.equal(started.length, 0);
  assert.equal(Sound.unlocked, false);
  await Sound.unlock();
  assert.equal(Sound.unlocked, true);
  const before = started.length;
  Sound.play('line1');
  assert.ok(started.length > before, 'line1 started oscillators');
});

test('every game sound plays without throwing', async () => {
  const { Sound, started } = load();
  await Sound.unlock();
  for (const name of ['join', 'start', 'number', 'line1', 'line2', 'fullHouse']) {
    const before = started.length;
    Sound.play(name);
    assert.ok(started.length > before, `${name} made a sound`);
  }
  Sound.play('no-such-sound'); // ignored
});

test('mute is remembered and silences sounds and vibration', async () => {
  const { Sound, started, store, vibrations } = load();
  await Sound.unlock();
  Sound.setMuted(true);
  assert.equal(store.bingoMuted, '1');
  const before = started.length;
  Sound.play('fullHouse');
  Sound.vibrate();
  assert.equal(started.length, before);
  assert.equal(vibrations.length, 0);
  Sound.setMuted(false);
  Sound.vibrate(50);
  assert.deepEqual(vibrations, [50]);
});

test('the tap-for-sound chip hides only once audio is really running, and comes back if iOS interrupts it', async () => {
  const { Sound, contexts } = load();
  const chip = { style: { display: '' } };
  Sound.bindChip(chip);
  assert.equal(chip.style.display, '', 'visible before any tap');
  const pending = Sound.unlock();
  assert.equal(chip.style.display, '', 'still visible while resume() is pending');
  await pending;
  assert.equal(chip.style.display, 'none');
  contexts[0].setState('interrupted'); // e.g. screen lock or a phone call on iOS
  assert.equal(chip.style.display, '', 'chip returns so someone can tap again');
  await Sound.unlock();
  assert.equal(chip.style.display, 'none');
});

test('mute persists across page loads (same storage)', () => {
  const store = {};
  load({ store }).Sound.setMuted(true);
  assert.equal(load({ store }).Sound.muted, true);
});

test('mute button toggles, labels itself, and unlocks audio when turned back on', async () => {
  const { Sound, contexts } = load();
  const attrs = {};
  let onClick;
  const btn = {
    textContent: '',
    title: '',
    setAttribute: (k, v) => (attrs[k] = v),
    addEventListener: (type, fn) => (onClick = fn),
  };
  Sound.bindMuteButton(btn);
  assert.equal(btn.textContent, '🔊');
  onClick();
  assert.equal(Sound.muted, true);
  assert.equal(btn.textContent, '🔇');
  assert.match(attrs['aria-label'], /off/i);
  onClick();
  await tick();
  assert.equal(Sound.muted, false);
  assert.equal(btn.textContent, '🔊');
  assert.equal(contexts[0].state, 'running', 'unmuting is a tap, so it unlocks audio');
});

test('blocked storage (private mode) does not break the page', async () => {
  const { Sound } = load({ blockStorage: true });
  assert.equal(Sound.muted, false);
  Sound.setMuted(true); // ignored, no throw
  await Sound.unlock();
  Sound.play('line1');
});

test('browsers without Web Audio get a silent no-op, not an error', async () => {
  const { Sound } = load({ withAudio: false });
  await Sound.unlock();
  Sound.play('line1');
  assert.equal(Sound.unlocked, false);
});
