// Effetti sonori sintetizzati (nessun file audio)
let ctx = null;
function tone(freq, start, dur, type = 'sine', vol = 0.18) {
  if (!ctx) return;
  const t = ctx.currentTime + start;
  const o = ctx.createOscillator(), g = ctx.createGain();
  o.type = type; o.frequency.setValueAtTime(freq, t);
  g.gain.setValueAtTime(0.0001, t);
  g.gain.exponentialRampToValueAtTime(vol, t + 0.02);
  g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
  o.connect(g).connect(ctx.destination);
  o.start(t); o.stop(t + dur + 0.05);
}
export const sfx = {
  unlock() {
    if (!ctx) { try { ctx = new (window.AudioContext || window.webkitAudioContext)(); } catch { return; } }
    if (ctx.state === 'suspended') ctx.resume();
  },
  newMission() { tone(392, 0, .25, 'triangle'); tone(523, .12, .25, 'triangle'); tone(784, .24, .5, 'triangle', .2); },
  passed() {
    [523, 659, 784, 1046].forEach((f, i) => tone(f, i * .11, .45, 'square', .07));
    tone(1046, .5, 1.2, 'triangle', .2); tone(784, .5, 1.2, 'triangle', .12); tone(659, .5, 1.2, 'triangle', .1);
  },
  fail() { tone(392, 0, .4, 'sawtooth', .08); tone(330, .25, .4, 'sawtooth', .08); tone(262, .5, .9, 'sawtooth', .09); },
  cash() { tone(1318, 0, .12, 'square', .06); tone(1760, .08, .35, 'square', .06); },
  near() { tone(880, 0, .18, 'sine', .25); tone(880, .25, .18, 'sine', .25); tone(1175, .5, .4, 'sine', .25); },
};
