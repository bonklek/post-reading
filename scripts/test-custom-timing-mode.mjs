import assert from "node:assert/strict";
import { test } from "node:test";
import { build } from "esbuild";

const bundle = await build({
  stdin: {
    contents: 'export { CustomHttpTtsEngine } from "./src/features/post-reading/ttsEngines.ts"; export { DEFAULT_SETTINGS } from "./src/features/post-reading/shared/defaults.ts";',
    resolveDir: process.cwd(),
  },
  bundle: true, format: "esm", platform: "node", write: false,
});
const { CustomHttpTtsEngine, DEFAULT_SETTINGS } = await import(
  `data:text/javascript;base64,${Buffer.from(bundle.outputFiles[0].text).toString("base64")}`
);

function modeledBrowser() {
  const timers = new Map();
  let nextTimer = 0;
  let audio;
  globalThis.window = {
    setTimeout(callback) { const id = ++nextTimer; timers.set(id, callback); return id; },
    clearTimeout(id) { timers.delete(id); },
  };
  globalThis.Audio = class extends EventTarget {
    duration = 10;
    currentTime = 0;
    plays = 0;
    constructor() { super(); audio = this; }
    async play() { this.plays += 1; }
    pause() {}
    removeAttribute() {}
    load() {}
  };
  globalThis.fetch = async () => ({
    ok: true,
    json: async () => ({
      audioUrl: "https://example.test/audio",
      boundaries: [
        { charIndex: 0, charLength: 4, elapsedTime: 0 },
        { charIndex: 5, charLength: 4, elapsedTime: 2 },
      ],
    }),
  });
  return {
    timers,
    audio: () => audio,
    fireTimers() { for (const callback of [...timers.values()]) callback(); },
  };
}

async function start(mode) {
  const browser = modeledBrowser();
  const events = [];
  const session = await new CustomHttpTtsEngine().speak({
    text: "test text",
    settings: { ...DEFAULT_SETTINGS, ttsEngine: "custom-http", customTtsEndpoint: "https://example.test/tts", customTtsTimingMode: mode },
    onBoundary: (event) => events.push(event.charIndex),
    onEnd() {},
    onError(message) { assert.fail(message); },
  });
  return { browser, events, session };
}

test("audio-only mode ignores endpoint timing during playback, resume and seek", async () => {
  const { browser, events, session } = await start("off");
  try {
    assert.equal(browser.audio().plays, 1);
    assert.equal(session.hasSyncedBoundaries, false);
    browser.fireTimers();
    assert.deepEqual(events, []);
    session.pause();
    session.resume();
    assert.equal(browser.audio().plays, 2);
    browser.fireTimers();
    session.seekToCharIndex?.(5);
    browser.fireTimers();
    assert.deepEqual(events, []);
    assert.equal(browser.audio().currentTime, 0);
    assert.equal(browser.timers.size, 0);
  } finally { session.stop(); }
});

test("engine timing mode still delivers boundaries and seeks", async () => {
  const { browser, events, session } = await start("engine");
  try {
    assert.equal(session.hasSyncedBoundaries, true);
    browser.fireTimers();
    assert.deepEqual(events, [0, 5]);
    session.seekToCharIndex?.(5);
    assert.equal(browser.audio().currentTime, 2);
    assert.equal(events.at(-1), 5);
  } finally { session.stop(); }
});
