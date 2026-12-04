// Tests for public/sounds.js, loaded into a fake browser window with a stub Web Audio API.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const SRC = fs.readFileSync(path.join(__dirname, '..', 'public', 'sounds.js'), 'utf8');

function load({ withAudio = true } = {}) {
  const started = [];
  const store = {};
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
    }
    resume() {
      this.state = 'running';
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
  const window = {
    localStorage: {
      getItem: (k) => (k in store ? store[k] : null),
      setItem: (k, v) => (store[k] = String(v)),
    },
    navigator: { vibrate: (p) => vibrations.push(p) },
    console: { warn() {} },
  };
  if (withAudio) window.AudioContext = FakeAudioContext;
  window.window = window;
  vm.runInNewContext(SRC, window);
  return { Sound: window.Sound, started, store, vibrations };
}

test('sounds are silent until unlocked by a tap', () => {
  const { Sound, started } = load();
  Sound.play('line1');
  assert.equal(started.length, 0);
  assert.equal(Sound.unlocked, false);
  Sound.unlock();
  assert.equal(Sound.unlocked, true);
  const before = started.length;
  Sound.play('line1');
  assert.ok(started.length > before, 'line1 started oscillators');
});

test('every game sound plays without throwing', () => {
  const { Sound, started } = load();
  Sound.unlock();
  for (const name of ['join', 'start', 'number', 'line1', 'line2', 'fullHouse']) {
    const before = started.length;
    Sound.play(name);
    assert.ok(started.length > before, `${name} made a sound`);
  }
  Sound.play('no-such-sound'); // ignored
});

test('mute is remembered and silences sounds and vibration', () => {
  const { Sound, started, store, vibrations } = load();
  Sound.unlock();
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

test('onUnlock runs callbacks once, at unlock or immediately if already unlocked', () => {
  const { Sound } = load();
  const calls = [];
  Sound.onUnlock(() => calls.push('a'));
  assert.deepEqual(calls, []);
  Sound.unlock();
  Sound.unlock();
  assert.deepEqual(calls, ['a']);
  Sound.onUnlock(() => calls.push('b'));
  assert.deepEqual(calls, ['a', 'b']);
});

test('browsers without Web Audio get a silent no-op, not an error', () => {
  const { Sound } = load({ withAudio: false });
  Sound.unlock();
  Sound.play('line1');
  assert.equal(Sound.unlocked, false);
});
