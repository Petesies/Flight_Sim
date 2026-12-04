// Audio preview: drives createAudio() with a hand-made state built from the controls on the page.
// Serve with `node server/serve.mjs` and open http://localhost:8080/tools/audio-preview.html
import { AIRCRAFT } from '/src/core/aircraft/aircraft.js';
import { createAudio } from '/src/audio/audio.js';

const $ = (id) => document.getElementById(id);
const ui = {
  start: $('start'), aircraft: $('aircraft'), view: $('view'), status: $('status'),
  running: $('running'), spool: $('spool'), spoolLabel: $('spoolLabel'), spoolOut: $('spoolOut'),
  power: $('power'), powerOut: $('powerOut'), tas: $('tas'), tasOut: $('tasOut'), gs: $('gs'), gsOut: $('gsOut'),
  onGround: $('onGround'), surface: $('surface'), stall: $('stall'),
  flapsMoving: $('flapsMoving'), gearMoving: $('gearMoving'),
  sink: $('sink'), sinkOut: $('sinkOut'), crashSpeed: $('crashSpeed'), crashSpeedOut: $('crashSpeedOut'),
  scrapeSpeed: $('scrapeSpeed'), scrapeSpeedOut: $('scrapeSpeedOut'), scrape: $('scrape'), splash: $('splash'), touchdown: $('touchdown'), crash: $('crash'), reset: $('reset'),
  paused: $('paused'), volume: $('volume'), volumeOut: $('volumeOut'),
};

let def = AIRCRAFT[ui.aircraft.value];
let audio = createAudio(def);
let started = false;
let crashed = false;

/** The subset of sim.state (src/core/state.md) that the audio reads. Updated in place. */
const state = {
  tas: 0, groundSpeed: 0, onGround: false, surface: null, stallWarning: false, crashed: false,
  controls: { flaps: 0, flapsTarget: 0, gear: 1, gearDown: true },
  engine: { type: 'piston', running: true, rpm: 0, n1: 0, thrust: 0, power: 0 },
};

function readControls() {
  const e = def.engine;
  const spool = Number(ui.spool.value), power = Number(ui.power.value);
  state.engine.type = e.type;
  state.engine.running = ui.running.checked;
  if (e.type === 'piston') {
    state.engine.rpm = spool * e.maxRpm;
    state.engine.n1 = 0;
    state.engine.thrust = power * e.staticThrust;
    ui.spoolLabel.textContent = 'rpm';
    ui.spoolOut.textContent = `${Math.round(state.engine.rpm)}`;
  } else {
    state.engine.rpm = 0;
    state.engine.n1 = spool * 1.05;
    state.engine.thrust = ui.running.checked ? power * e.maxThrust : 0;
    ui.spoolLabel.textContent = 'n1';
    ui.spoolOut.textContent = state.engine.n1.toFixed(2);
  }
  state.engine.power = ui.running.checked ? power : 0;
  state.tas = Number(ui.tas.value);
  state.groundSpeed = Number(ui.gs.value);
  state.onGround = ui.onGround.checked;
  state.surface = ui.onGround.checked ? ui.surface.value : null;
  state.stallWarning = ui.stall.checked;
  state.crashed = crashed;
  state.controls.flaps = ui.flapsMoving.checked ? 0.5 : 0;
  state.controls.flapsTarget = ui.flapsMoving.checked ? 1 : 0;
  state.controls.gearDown = true;
  state.controls.gear = ui.gearMoving.checked ? 0.5 : 1;

  ui.powerOut.textContent = power.toFixed(2);
  ui.tasOut.textContent = `${state.tas}`;
  ui.gsOut.textContent = `${state.groundSpeed}`;
  ui.sinkOut.textContent = Number(ui.sink.value).toFixed(1);
  ui.crashSpeedOut.textContent = `${ui.crashSpeed.value}`;
  ui.scrapeSpeedOut.textContent = Number(ui.scrapeSpeed.value).toFixed(1);
  ui.volumeOut.textContent = Number(ui.volume.value).toFixed(2);
}

function setStatus() {
  ui.status.textContent = !started ? 'stopped' : crashed ? 'crashed' : ui.paused.checked ? 'paused' : 'playing';
}

ui.start.addEventListener('click', () => {
  audio.start();
  audio.setVolume(Number(ui.volume.value));
  audio.setPaused(ui.paused.checked);
  started = true;
  setStatus();
});

ui.aircraft.addEventListener('change', () => {
  audio.dispose();
  def = AIRCRAFT[ui.aircraft.value];
  audio = createAudio(def);
  crashed = false;
  if (started) {
    audio.start();
    audio.setVolume(Number(ui.volume.value));
    audio.setPaused(ui.paused.checked);
  }
  setStatus();
});

ui.touchdown.addEventListener('click', () => {
  audio.onEvent({ type: 'touchdown', wheel: 'left main', sinkRate: Number(ui.sink.value) });
});
ui.crash.addEventListener('click', () => {
  crashed = true;
  audio.onEvent({ type: 'crash', reason: 'Preview crash', speed: Number(ui.crashSpeed.value) });
  setStatus();
});
ui.scrape.addEventListener('click', () => {
  audio.onEvent({ type: 'scrape', part: 'tail', speed: Number(ui.scrapeSpeed.value) });
});
ui.splash.addEventListener('click', () => {
  crashed = true;
  audio.onEvent({ type: 'crash', reason: 'Ditched in the water', speed: Number(ui.crashSpeed.value) });
  setStatus();
});
ui.reset.addEventListener('click', () => { crashed = false; setStatus(); });
ui.paused.addEventListener('change', () => { audio.setPaused(ui.paused.checked); setStatus(); });
ui.volume.addEventListener('input', () => audio.setVolume(Number(ui.volume.value)));

let lastT = performance.now();
function frame(t) {
  const dt = Math.min(0.1, (t - lastT) / 1000);
  lastT = t;
  readControls();
  audio.update(state, dt, ui.view.value);
  requestAnimationFrame(frame);
}
readControls();
requestAnimationFrame(frame);
