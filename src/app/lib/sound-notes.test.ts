/**
 * The sounds themselves, rendered and measured: gentle, short, clean, and
 * different enough to tell apart without looking. Run with `pnpm test:ui`.
 */
import assert from "node:assert/strict";
import test from "node:test";
import { SOUNDS } from "./sound-notes.ts";
import { RINGING, type SoundName } from "./sound-rules.ts";
import { renderSound } from "./sound-synth.ts";

const RATE = 22_050;
const names = Object.keys(SOUNDS) as SoundName[];
const made = new Map(names.map((n) => [n, renderSound(SOUNDS[n], RATE)]));

test("every sound is clean, and nothing is loud", () => {
  for (const [name, channels] of made) {
    let top = 0;
    for (const c of channels) for (const v of c) top = Math.max(top, Number.isFinite(v) ? Math.abs(v) : Infinity);
    assert.ok(top > 0.01, `${name} is silent`);
    assert.ok(top < 0.6, `${name} peaks at ${top.toFixed(2)}`);
    // Ends quietly, so it doesn't click.
    assert.ok(Math.abs(channels[0].at(-1)!) < 0.005, `${name} is cut off`);
  }
});

test("only ringing is long", () => {
  for (const name of names) {
    if (RINGING.includes(name)) continue;
    assert.ok(Math.max(...SOUNDS[name].layers.map((l) => l.at)) <= 0.5, `${name} starts a note late`);
    assert.ok(Math.max(...SOUNDS[name].layers.map((l) => l.at + l.length)) <= 1.2, `${name} goes on`);
  }
});

/** A coarse picture of a sound: how much there is of each pitch band, every 40 ms. */
function picture([left, right]: [Float32Array, Float32Array]): number[] {
  const out: number[] = [];
  const step = Math.floor(RATE * 0.04);
  for (let s = 0; s < 24; s++) {
    for (let b = 0; b < 12; b++) {
      const turn = (2 * Math.PI * 90 * 2 ** (b * 0.62)) / RATE;
      let x = 0;
      let y = 0;
      for (let i = s * step; i < Math.min((s + 1) * step, left.length); i++) {
        const v = (left[i]! + right[i]!) * Math.sin((Math.PI * (i - s * step)) / step);
        x += v * Math.cos(turn * i);
        y += v * Math.sin(turn * i);
      }
      out.push(Math.hypot(x, y) ** 0.5);
    }
  }
  return out;
}

const alike = (a: number[], b: number[]) => {
  const dot = (p: number[], q: number[]) => p.reduce((sum, v, i) => sum + v * q[i]!, 0);
  return dot(a, b) / Math.sqrt(dot(a, a) * dot(b, b));
};

test("sounds for different things don't sound alike", () => {
  // Meant to be close: one is the other with a note more, or the same switch.
  const kin = new Set(["mention/message", "pttOff/pttOn"]);
  const pictures = names.map((n) => [n, picture(made.get(n)!)] as const);
  const close: string[] = [];
  for (const [i, [a, pa]] of pictures.entries()) {
    for (const [b, pb] of pictures.slice(0, i)) {
      if (kin.has([a, b].sort().join("/"))) continue;
      const score = alike(pa, pb);
      if (score >= 0.85) close.push(`${a} and ${b} (${Math.round(score * 100)}%)`);
    }
  }
  assert.deepEqual(close, []);
});
