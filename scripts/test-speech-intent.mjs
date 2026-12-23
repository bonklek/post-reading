import assert from "node:assert/strict";
import { test } from "node:test";
import { build } from "esbuild";

const bundle = await build({
  stdin: {
    contents: 'export { SpeechController } from "./src/features/post-reading/speech.ts"; export { DEFAULT_SETTINGS } from "./src/features/post-reading/shared/defaults.ts";',
    resolveDir: process.cwd(),
  },
  bundle: true, format: "esm", platform: "node", write: false,
});
const { SpeechController, DEFAULT_SETTINGS } = await import(`data:text/javascript;base64,${Buffer.from(bundle.outputFiles[0].text).toString("base64")}`);
globalThis.window = globalThis;
let pending = [];
let audio = [];
let delayPlay = false;
let completePlay;
globalThis.fetch = () => new Promise((resolve) => pending.push(resolve));
globalThis.Audio = class extends EventTarget {
  constructor() { super(); this.plays = 0; this.pauses = 0; this.currentTime = 0; audio.push(this); }
  async play() {
    this.plays += 1;
    if (delayPlay) await new Promise((resolve) => { completePlay = resolve; });
  }
  pause() { this.pauses += 1; }
  removeAttribute() {}
  load() {}
};
const settings = { ...DEFAULT_SETTINGS, ttsEngine: "custom-http", customTtsEndpoint: "https://example.test/tts" };
const tick = () => new Promise((resolve) => setImmediate(resolve));
function reset() { pending = []; audio = []; delayPlay = false; completePlay = undefined; }
function plays() { return audio.reduce((sum, entry) => sum + entry.plays, 0); }
function pauses() { return audio.reduce((sum, entry) => sum + entry.pauses, 0); }

async function release() {
  const respond = pending.shift();
  assert.ok(respond, "expected modeled pending endpoint");
  respond({ ok: true, json: async () => ({ audioUrl: "https://example.test/audio", boundaries: [] }) });
  await tick();
}

test("pause before the HTTP response prevents audio from starting; resume starts it", async () => {
  reset();
  const controller = new SpeechController(settings);
  try {
    controller.speak("synthetic delayed speech", "test");
    controller.pauseOrResume();
    assert.equal(controller.getState().status, "paused");
    await release();
    assert.equal(plays(), 0);
    assert.equal(controller.getState().status, "paused");
    controller.pauseOrResume();
    assert.equal(plays(), 1);
  } finally { controller.stop(); }
});

test("stop before the HTTP response does not start obsolete audio", async () => {
  reset();
  const controller = new SpeechController(settings);
  try {
    controller.speak("synthetic canceled speech", "test");
    controller.stop();
    await release();
    assert.equal(plays(), 0);
    assert.equal(controller.getState().status, "idle");
  } finally { controller.stop(); }
});

test("resume before a paused settings restart completes follows the latest intent", async () => {
  reset();
  const controller = new SpeechController(settings);
  try {
    controller.speak("synthetic speech while changing settings", "test");
    controller.pauseOrResume();
    controller.applySettings({ ...settings, speed: 1.1 });
    controller.pauseOrResume();
    await release(); // old generation
    await release(); // current generation
    assert.equal(controller.getState().status, "speaking");
    assert.equal(plays(), 1);
    assert.equal(pauses(), 0);
  } finally { controller.stop(); }
});

test("pause during a pending audio.play is reconciled when it settles", async () => {
  reset();
  delayPlay = true;
  const controller = new SpeechController(settings);
  try {
    controller.speak("synthetic pending audio start", "test");
    await release();
    assert.equal(plays(), 1);
    controller.pauseOrResume();
    assert.equal(controller.getState().status, "paused");
    assert.ok(completePlay);
    completePlay();
    await tick();
    assert.ok(pauses() > 0);
    assert.equal(controller.getState().status, "paused");
  } finally { controller.stop(); }
});

test("ordinary playback and pause/resume remain available", async () => {
  reset();
  const controller = new SpeechController(settings);
  try {
    controller.speak("synthetic ordinary speech", "test");
    await release();
    assert.equal(controller.getState().status, "speaking");
    assert.equal(plays(), 1);
    controller.pauseOrResume();
    assert.equal(controller.getState().status, "paused");
    assert.equal(pauses(), 1);
    controller.pauseOrResume();
    assert.equal(controller.getState().status, "speaking");
    assert.equal(plays(), 2);
  } finally { controller.stop(); }
});
