// Virtual Bingo sounds: every sound is synthesized with the Web Audio API.
// No audio files, no dependencies. Exposes window.Sound.
//
// Phones block audio until the user taps, so each page calls Sound.unlock() from a
// tap handler. Until then (and while muted) every call is a silent no-op.
(function () {
  const MUTE_KEY = 'bingoMuted';
  let ctx = null;
  let master = null;
  const unlockListeners = [];
  const stateWatchers = [];

  // localStorage can throw (private mode, blocked storage): treat that as "not muted".
  function readStore(key) {
    try {
      return window.localStorage.getItem(key);
    } catch {
      return null;
    }
  }
  function writeStore(key, value) {
    try {
      window.localStorage.setItem(key, value);
    } catch {
      /* ignore */
    }
  }

  function running() {
    return !!ctx && ctx.state === 'running';
  }

  // Runs whenever the audio state changes: on unlock, and when iOS pauses audio
  // ("interrupted"/"suspended") after a screen lock, a call or switching apps.
  function stateChanged() {
    if (running()) while (unlockListeners.length) unlockListeners.shift()();
    stateWatchers.forEach((fn) => fn(running()));
  }

  function audioContext() {
    if (ctx) return ctx;
    const AC = window.AudioContext || window.webkitAudioContext;
    if (!AC) return null;
    ctx = new AC();
    if (ctx.addEventListener) ctx.addEventListener('statechange', stateChanged);
    // iOS 17+: play through the ring/silent switch like a game, not like a ringtone.
    try {
      if (navigator.audioSession) navigator.audioSession.type = 'playback';
    } catch {
      /* ignore */
    }
    master = ctx.createGain();
    master.gain.value = 0.5;
    master.connect(ctx.destination);
    return ctx;
  }

  // Note name -> frequency (A4 = 440 Hz). Accepts e.g. 'C5', 'G4'.
  const SEMITONES = { C: -9, D: -7, E: -5, F: -4, G: -2, A: 0, B: 2 };
  function freq(note) {
    const n = SEMITONES[note[0]] + (note[1] === '#' ? 1 : 0);
    const octave = Number(note[note.length - 1]);
    return 440 * Math.pow(2, (n + (octave - 4) * 12) / 12);
  }

  // One enveloped oscillator note. `at` is seconds from now.
  function tone(f, at, dur, { type = 'triangle', vol = 0.6, slideTo = null } = {}) {
    const t = ctx.currentTime + at;
    const osc = ctx.createOscillator();
    const g = ctx.createGain();
    osc.type = type;
    osc.frequency.setValueAtTime(f, t);
    if (slideTo) osc.frequency.exponentialRampToValueAtTime(slideTo, t + dur);
    g.gain.setValueAtTime(0.0001, t);
    g.gain.exponentialRampToValueAtTime(vol, t + 0.015);
    g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
    osc.connect(g);
    g.connect(master);
    osc.start(t);
    osc.stop(t + dur + 0.05);
  }

  function melody(notes, step, opts) {
    notes.forEach((n, i) => n && tone(freq(n), i * step, step * 1.6, opts));
  }

  // Short white-noise burst for drum hits.
  function noise(at, dur, vol = 0.3) {
    const t = ctx.currentTime + at;
    const buf = ctx.createBuffer(1, Math.ceil(ctx.sampleRate * dur), ctx.sampleRate);
    const data = buf.getChannelData(0);
    for (let i = 0; i < data.length; i++) data[i] = Math.random() * 2 - 1;
    const src = ctx.createBufferSource();
    const g = ctx.createGain();
    src.buffer = buf;
    g.gain.setValueAtTime(vol, t);
    g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
    src.connect(g);
    g.connect(master);
    src.start(t);
  }

  // Sound names match the game's events and prize tiers.
  const SOUNDS = {
    join: () => tone(freq('G5'), 0, 0.12, { type: 'sine', slideTo: freq('C6') }),
    start: () => {
      tone(freq('C4'), 0, 0.5, { type: 'sawtooth', vol: 0.25, slideTo: freq('C6') });
      melody([null, null, null, 'C5', 'E5', 'G5'], 0.09);
    },
    number: () => tone(freq('E6'), 0, 0.25, { type: 'sine', vol: 0.4 }),
    line1: () => melody(['C5', 'E5', 'G5'], 0.12),
    line2: () => melody(['C5', 'E5', 'G5', 'C6'], 0.12),
    fullHouse: () => {
      for (let i = 0; i < 8; i++) noise(i * 0.06, 0.05, 0.15 + i * 0.03);
      melody([null, null, null, null, null, null, null, null, 'C5', 'E5', 'G5', 'C6', null, 'G5', 'C6'], 0.11, { vol: 0.7 });
    },
  };

  function muted() {
    return readStore(MUTE_KEY) === '1';
  }

  const Sound = {
    // Call from inside a tap/click handler. Safe to call many times.
    // Returns a promise that settles once the browser has (or has not) allowed audio.
    unlock() {
      const c = audioContext();
      if (!c) return Promise.resolve(false);
      // A silent blip finishes the unlock on older iOS Safari.
      tone(440, 0, 0.01, { vol: 0.0002 });
      if (c.state === 'running') return Promise.resolve(true);
      return Promise.resolve(c.resume())
        .catch(() => {})
        .then(() => {
          stateChanged();
          return running();
        });
    },
    get unlocked() {
      return running();
    },
    // fn runs once, the first time audio is actually running.
    onUnlock(fn) {
      if (running()) fn();
      else unlockListeners.push(fn);
    },
    // Show a "tap for sound" element while audio is off; hide it while audio runs.
    bindChip(el) {
      const render = (on) => {
        el.style.display = on ? 'none' : '';
      };
      stateWatchers.push(render);
      render(running());
    },
    play(name) {
      if (muted() || !running() || !SOUNDS[name]) return;
      try {
        SOUNDS[name]();
      } catch (e) {
        // Audio is a nice-to-have: never let it break the game.
        console.warn('sound failed', name, e);
      }
    },
    vibrate(pattern = 120) {
      // Android only; iOS Safari has no vibration API.
      if (!muted() && navigator.vibrate) navigator.vibrate(pattern);
    },
    get muted() {
      return muted();
    },
    setMuted(on) {
      writeStore(MUTE_KEY, on ? '1' : '0');
    },
    // Wire a button that toggles mute and shows 🔊 / 🔇.
    bindMuteButton(btn) {
      const render = () => {
        btn.textContent = muted() ? '🔇' : '🔊';
        btn.title = muted() ? 'Sound off (tap to turn on)' : 'Sound on (tap to mute)';
        btn.setAttribute('aria-label', btn.title);
      };
      btn.addEventListener('click', () => {
        Sound.setMuted(!muted());
        if (!muted()) Sound.unlock();
        render();
      });
      render();
    },
  };

  window.Sound = Sound;
})();
