/**
 * Counter sounds for the sell screen (docs/22 §4.5): a short tick when a line is added, a two-note chime when a token
 * turns ready, and an optional spoken total / change through the browser's speech synthesis. Web Audio only, no files.
 * Nothing plays until `setSoundPrefs` turns it on; a browser that blocks audio before the first tap simply stays silent.
 */
let prefs = { sound: false, speak: false, speech: "en-IN" };
let ctx: AudioContext | null = null;

export function setSoundPrefs(p: { sound: boolean; speak: boolean; speech: string }) { prefs = p; }

function tone(freq: number, at: number, dur: number, gain = 0.12) {
  if (!ctx) return;
  const o = ctx.createOscillator();
  const g = ctx.createGain();
  o.type = "sine";
  o.frequency.value = freq;
  g.gain.setValueAtTime(0, at);
  g.gain.linearRampToValueAtTime(gain, at + 0.01);
  g.gain.exponentialRampToValueAtTime(0.0001, at + dur);
  o.connect(g).connect(ctx.destination);
  o.start(at);
  o.stop(at + dur + 0.02);
}
function audio(): AudioContext | null {
  if (typeof window === "undefined") return null;
  try {
    const Ctor = window.AudioContext ?? (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
    if (!Ctor) return null;
    ctx ??= new Ctor();
    if (ctx.state === "suspended") void ctx.resume();
    return ctx;
  } catch { return null; }
}

/** Line added to the cart. */
export function playTick() {
  if (!prefs.sound || !audio()) return;
  tone(880, ctx!.currentTime, 0.08, 0.08);
}
/** A token is ready to collect. */
export function playChime() {
  if (!prefs.sound || !audio()) return;
  const t = ctx!.currentTime;
  tone(784, t, 0.25);
  tone(1047, t + 0.18, 0.4);
}
/** Say the change or the total after a bill (the text is already in the screen's language). */
export function speak(text: string) {
  if (!prefs.speak || typeof window === "undefined" || !("speechSynthesis" in window)) return;
  try {
    const u = new SpeechSynthesisUtterance(text);
    u.lang = prefs.speech;
    u.rate = 0.95;
    window.speechSynthesis.cancel();
    window.speechSynthesis.speak(u);
  } catch {}
}
