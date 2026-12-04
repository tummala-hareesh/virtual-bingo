// Tests for public/sounds.js, loaded into a fake browser window with a stub Web Audio API.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const SRC = fs.readFileSync(path.join(__dirname, '..', 'public', 'sounds.js'), 'utf8');

function load({ withAudio = true, store = {}, blockStorage = false, speech = null } = {}) {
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
  // Fake timers: tests fire them by hand with clock.run().
  const timers = new Map();
  let nextTimer = 1;
  const add = (fn, ms, every) => {
    const id = nextTimer++;
    timers.set(id, { fn, ms, every });
    return id;
  };
  window.setTimeout = (fn, ms) => add(fn, ms, false);
  window.setInterval = (fn, ms) => add(fn, ms, true);
  window.clearTimeout = window.clearInterval = (id) => timers.delete(id);
  const clock = {
    get pending() {
      return timers.size;
    },
    run() {
      for (const [id, t] of [...timers]) {
        if (!t.every) timers.delete(id);
        t.fn();
      }
    },
  };
  if (withAudio) window.AudioContext = FakeAudioContext;
  if (speech) {
    window.speechSynthesis = speech.synth;
    window.SpeechSynthesisUtterance = speech.Utterance;
  }
  window.window = window;
  vm.runInNewContext(SRC, window);
  return { Sound: window.Sound, started, store, vibrations, contexts, clock };
}

// A stub speechSynthesis. `starts: false` simulates a browser that silently never speaks.
function fakeSpeech({ starts = true, voices = [] } = {}) {
  const spoken = [];
  let cancelled = 0;
  class Utterance {
    constructor(text) {
      this.text = text;
    }
  }
  const synth = {
    getVoices: () => voices,
    addEventListener() {},
    speak(u) {
      spoken.push(u);
      if (starts && u.onstart) u.onstart();
    },
    cancel() {
      cancelled++;
    },
  };
  return {
    synth,
    Utterance,
    spoken,
    get cancelled() {
      return cancelled;
    },
  };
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

test('callText says the letter, a pause, then the number', () => {
  const { Sound } = load();
  assert.equal(Sound.callText(7), 'B, 7');
  assert.equal(Sound.callText(16), 'I, 16');
  assert.equal(Sound.callText(42), 'N, 42');
  assert.equal(Sound.callText(60), 'G, 60');
  assert.equal(Sound.callText(75), 'O, 75');
});

test('the caller voice speaks the number with an English voice, no ding when speech starts', async () => {
  const speech = fakeSpeech({
    voices: [
      { lang: 'fr-FR', name: 'Amelie' },
      { lang: 'en-GB', name: 'Daniel' },
    ],
  });
  const { Sound, started, clock } = load({ speech });
  await Sound.unlock();
  const before = started.length;
  Sound.callNumber(7);
  assert.equal(speech.spoken.length, 1);
  assert.equal(speech.spoken[0].text, 'B, 7');
  assert.equal(speech.spoken[0].voice.name, 'Daniel');
  clock.run();
  assert.equal(started.length, before, 'no fallback ding');
});

test('speech that never starts falls back to the number ding after 1 s', async () => {
  const speech = fakeSpeech({ starts: false });
  const { Sound, started, clock } = load({ speech });
  await Sound.unlock();
  const before = started.length;
  Sound.say('B, 7');
  assert.equal(started.length, before, 'waits for onstart first');
  clock.run();
  assert.ok(started.length > before, 'ding played');
  assert.ok(speech.cancelled > 0, 'stuck speech is cancelled');
  const after = started.length;
  if (speech.spoken[0].onerror) speech.spoken[0].onerror({ error: 'canceled' });
  assert.equal(started.length, after, 'only one fallback per call');
});

test('a speech error falls back to the ding right away', async () => {
  const speech = fakeSpeech({ starts: false });
  const { Sound, started } = load({ speech });
  await Sound.unlock();
  const before = started.length;
  Sound.say('N, 42');
  speech.spoken[0].onerror({ error: 'synthesis-failed' });
  assert.ok(started.length > before);
});

test('browsers without speechSynthesis get the ding instead', async () => {
  const { Sound, started } = load();
  await Sound.unlock();
  const before = started.length;
  Sound.callNumber(70);
  assert.ok(started.length > before);
});

test('muted devices neither speak nor ding', async () => {
  const speech = fakeSpeech({ starts: false });
  const { Sound, started, clock } = load({ speech });
  await Sound.unlock();
  Sound.setMuted(true);
  const before = started.length;
  Sound.callNumber(7);
  clock.run();
  assert.equal(speech.spoken.length, 0);
  assert.equal(started.length, before);
});

test('caller voice toggle: per-page default, remembered per page, labelled', () => {
  const store = {};
  const { Sound } = load({ store });
  let onClick;
  const btn = { textContent: '', title: '', setAttribute() {}, addEventListener: (t, fn) => (onClick = fn) };
  const changes = [];
  Sound.bindVoiceToggle(btn, { page: 'spectate', defaultOn: false, onChange: (on) => changes.push(on) });
  assert.equal(Sound.voiceOn, false);
  assert.match(btn.textContent, /off/i);
  onClick();
  assert.equal(Sound.voiceOn, true);
  assert.match(btn.textContent, /on/i);
  assert.deepEqual(changes, [true]);
  assert.equal(store['bingoCallerVoice:spectate'], '1');
  // A different page on the same browser keeps its own setting and default.
  const admin = load({ store }).Sound;
  admin.bindVoiceToggle({ ...btn, addEventListener() {} }, { page: 'admin', defaultOn: true });
  assert.equal(admin.voiceOn, true);
  // The spectate choice survives a reload.
  const again = load({ store }).Sound;
  again.bindVoiceToggle({ ...btn, addEventListener() {} }, { page: 'spectate', defaultOn: false });
  assert.equal(again.voiceOn, true);
});

test('lobby music loops only while started, unlocked and unmuted', async () => {
  const { Sound, started, clock } = load();
  Sound.music.start();
  assert.equal(Sound.music.playing, true);
  clock.run();
  assert.equal(started.length, 0, 'silent before unlock');
  await Sound.unlock();
  let before = started.length;
  clock.run();
  assert.ok(started.length > before, 'plays a bar once unlocked');
  Sound.setMuted(true);
  before = started.length;
  clock.run();
  assert.equal(started.length, before, 'muted: no new bars');
  Sound.setMuted(false);
  Sound.music.start(); // idempotent
  Sound.music.stop();
  assert.equal(Sound.music.playing, false);
  assert.equal(clock.pending, 0, 'loop timer cleared');
  before = started.length;
  clock.run();
  assert.equal(started.length, before);
});
