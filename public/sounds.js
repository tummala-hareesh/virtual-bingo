// Virtual Bingo sounds: every sound is synthesized with the Web Audio API.
// No audio files, no dependencies. Exposes window.Sound.
//
// Phones block audio until the user taps, so each page calls Sound.unlock() from a
// tap handler. Until then (and while muted) every call is a silent no-op.
(function () {
  const MUTE_KEY = 'bingoMuted';
  // "Caller voice & music on this device", one setting per page (admin / spectate) so a
  // laptop showing both pages can still have only one of them talk.
  const VOICE_KEY = 'bingoCallerVoice';
  let voicePage = 'admin';
  let voiceDefault = true;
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
  function tone(f, at, dur, { type = 'triangle', vol = 0.6, slideTo = null, dest = null } = {}) {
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
    g.connect(dest || master);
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

  function voiceOn() {
    const v = readStore(VOICE_KEY + ':' + voicePage);
    return v === null ? voiceDefault : v === '1';
  }

  // ---------- Caller voice (speechSynthesis) ----------
  const LETTERS = ['B', 'I', 'N', 'G', 'O'];
  function callText(n) {
    return LETTERS[Math.min(4, Math.floor((n - 1) / 15))] + ', ' + n;
  }

  let voice = null;
  let voicesWatched = false;
  function pickVoice(synth) {
    if (!voicesWatched && synth.addEventListener) {
      voicesWatched = true;
      // Voices load late in Chrome: pick again once they arrive.
      synth.addEventListener('voiceschanged', () => (voice = null));
    }
    if (voice) return voice;
    const voices = (synth.getVoices && synth.getVoices()) || [];
    const english = voices.filter((v) => /^en\b/i.test(v.lang || ''));
    voice = english.find((v) => v.default) || english.find((v) => /en[-_]US/i.test(v.lang)) || english[0] || null;
    return voice;
  }

  const SPEECH_TIMEOUT_MS = 1000;
  function say(text) {
    if (muted()) return;
    const synth = window.speechSynthesis;
    const Utterance = window.SpeechSynthesisUtterance;
    if (!synth || !Utterance) {
      Sound.play('number');
      return;
    }
    let settled = false;
    let timer = null;
    // Called at most once per say(): speech started (ok) or failed (ding instead).
    const settle = (ok) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      if (!ok) Sound.play('number');
    };
    try {
      const u = new Utterance(text);
      u.lang = 'en-US';
      u.rate = 0.9;
      const v = pickVoice(synth);
      if (v) u.voice = v;
      u.onstart = () => settle(true);
      u.onerror = (e) => {
        // Cancelling an older call (the next number came in) is not a failure.
        if (e && (e.error === 'interrupted' || e.error === 'canceled') && settled) return;
        settle(false);
      };
      timer = setTimeout(() => {
        if (settled) return;
        try {
          synth.cancel();
        } catch {
          /* ignore */
        }
        settle(false);
      }, SPEECH_TIMEOUT_MS);
      synth.cancel(); // drop a call still queued from the previous number
      synth.speak(u);
    } catch (e) {
      console.warn('speech failed', e);
      settle(false);
    }
  }

  // ---------- Lobby music ----------
  // A cheerful 16-step loop (C major pentatonic) over a simple bass line.
  const TUNE = ['C5', 'E5', 'G5', 'E5', 'A5', 'G5', 'E5', 'D5', 'C5', 'D5', 'E5', 'G5', 'A5', 'G5', 'E5', 'C5'];
  const BASS = ['C3', 'A2', 'F2', 'G2'];
  const STEP = 0.25;
  const LOOP_MS = TUNE.length * STEP * 1000;
  let musicTimer = null;
  let musicBus = null;

  function playBar() {
    if (muted() || !running()) return;
    try {
      if (!musicBus) {
        musicBus = ctx.createGain();
        musicBus.gain.value = 0.35;
        musicBus.connect(master);
      }
      const dest = musicBus;
      TUNE.forEach((n, i) => tone(freq(n), i * STEP, STEP * 0.9, { type: 'triangle', vol: 0.25, dest }));
      BASS.forEach((n, i) => tone(freq(n), i * STEP * 4, STEP * 3.6, { type: 'sine', vol: 0.3, dest }));
    } catch (e) {
      console.warn('music failed', e);
    }
  }

  const music = {
    start() {
      if (musicTimer) return;
      playBar();
      musicTimer = setInterval(playBar, LOOP_MS);
    },
    stop() {
      if (musicTimer) clearInterval(musicTimer);
      musicTimer = null;
      // Silence notes already scheduled for the rest of this bar.
      if (musicBus) {
        try {
          musicBus.gain.setValueAtTime(0.0001, ctx.currentTime);
          if (musicBus.disconnect) musicBus.disconnect();
        } catch {
          /* ignore */
        }
        musicBus = null;
      }
    },
    get playing() {
      return !!musicTimer;
    },
  };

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
    callText,
    say,
    // Speak a drawn number ("B, 7"); a ding if speech is missing or fails.
    callNumber(n) {
      say(callText(n));
    },
    music,
    get voiceOn() {
      return voiceOn();
    },
    // Wire the "Caller voice & music on this device" button. `page` keeps admin and
    // spectate settings apart; `defaultOn` applies until the button is first used.
    bindVoiceToggle(btn, { page = 'admin', defaultOn = true, onChange = null } = {}) {
      voicePage = page;
      voiceDefault = defaultOn;
      const render = () => {
        const on = voiceOn();
        btn.textContent = on ? '🎙️ Caller voice & music: on' : '🎙️ Caller voice & music: off';
        btn.title = on
          ? 'This device calls the numbers and plays lobby music (tap to turn off)'
          : 'Tap to call the numbers and play lobby music on this device';
        btn.setAttribute('aria-pressed', on ? 'true' : 'false');
      };
      btn.addEventListener('click', () => {
        const on = !voiceOn();
        writeStore(VOICE_KEY + ':' + voicePage, on ? '1' : '0');
        if (on) Sound.unlock();
        render();
        if (onChange) onChange(on);
      });
      render();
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
