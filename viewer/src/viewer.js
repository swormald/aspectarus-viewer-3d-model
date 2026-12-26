import { createScene, startZoom } from './scene.js';

const FORMAT = 'aspectarus.glb-model.v1';
const marks = ['Model', 'Part', 'Detail']; // the zoom, from one end to the other
const MB = 1e6;
const AUTO_LOAD_LIMIT = 20 * MB; // Larger models load only when the user asks for them.

const isLarge = record => record.bytes > AUTO_LOAD_LIMIT;
const megabytes = bytes => `${Math.ceil(bytes / MB)} MB`;

function element(tag, properties = {}, ...children) {
  const node = Object.assign(document.createElement(tag), properties);
  node.append(...children);
  return node;
}

function button(label, onclick) {
  return element('button', { type: 'button', textContent: label, onclick });
}

function readRecords(data) {
  const records = data.filter(({ format }) => format === FORMAT).flatMap(({ url, records }) =>
    records.map(record => ({ ...record, model: new URL(record.model, url).href })));
  if (!records.length) throw new Error('There are no 3D models to show.');
  return records;
}

// Downloads a model. Returns undefined if it turns out to be larger than `limit`.
async function download(url, limit, signal, onProgress) {
  const response = await fetch(url, { credentials: 'omit', signal });
  if (!response.ok) throw new Error(`Model download failed (HTTP ${response.status}).`);
  const chunks = [];
  let received = 0;
  const reader = response.body.getReader();
  for (let part = await reader.read(); !part.done; part = await reader.read()) {
    chunks.push(part.value);
    received += part.value.length;
    if (received > limit) {
      reader.cancel();
      return undefined;
    }
    onProgress(received);
  }
  return new Blob(chunks).arrayBuffer();
}

export function mount(container, { data, selected, part, view, onSelect, onView }) {
  let records = readRecords(data);
  let current; // the record being shown
  let currentPart; // id of the selected part in it
  let loaded = false;
  let loading; // AbortController of the load in progress
  let zoom = view?.zoom ?? startZoom;

  const rotate = button('Rotate', () => setPanning(false));
  const pan = button('Pan', () => setPanning(true));
  const fade = button('Fade selected', () => { scene.toggleFade(currentPart); updateTools(); });
  fade.title = 'Make the selected part transparent and click through it';
  const restore = button('Restore all', () => { scene.restoreAll(); updateTools(); });
  const tools = element('div', { className: 'model-tools', role: 'group', ariaLabel: 'Model controls' },
    rotate, pan, fade, restore);
  const notice = element('div', { className: 'model-notice' });
  const root = element('div', { className: 'model-viewer' });
  const scene = createScene(root, id => {
    selectPart(id);
    onSelect?.(current.id, id);
  }, showZoom);
  root.append(notice, tools);
  container.replaceChildren(root);

  setPanning(false);
  showZoom(zoom);
  update({ selected, part });
  if (current.id !== selected) onSelect?.(current.id);

  function showZoom(next) {
    zoom = next;
    onView?.({ zoom, marks });
  }

  function setPanning(panning) {
    scene.setPanning(panning);
    rotate.ariaPressed = String(!panning);
    pan.ariaPressed = String(panning);
  }

  function updateTools() {
    fade.disabled = !loaded || !currentPart;
    fade.textContent = scene.isFaded(currentPart) ? 'Restore selected' : 'Fade selected';
    restore.disabled = !scene.hasFaded();
  }

  // A part that is chosen before its model has loaded is selected once it has.
  function selectPart(id) {
    currentPart = current.parts.some(entry => entry.id === id) ? id : undefined;
    if (loaded) scene.select(currentPart);
    updateTools();
  }

  function setNotice(...children) {
    notice.replaceChildren(...children);
    notice.hidden = !children.length;
  }

  function show(record) {
    current = record;
    loading?.abort();
    scene.clear();
    loaded = false;
    selectPart();
    if (isLarge(record)) askToLoad(record, `${record.name} is a ${megabytes(record.bytes)} download.`);
    else load(record, AUTO_LOAD_LIMIT);
  }

  function askToLoad(record, message) {
    setNotice(element('p', { textContent: message }), button('Load model', () => load(record, Infinity)));
  }

  async function load(record, limit) {
    loading = new AbortController();
    const { signal } = loading;
    const progress = element('progress', { ariaLabel: 'Download progress' });
    if (record.bytes) progress.max = record.bytes;
    setNotice(element('p', { textContent: `Loading ${record.name}…`, role: 'status' }), progress);
    try {
      const bytes = await download(record.model, limit, signal, received => {
        if (record.bytes) progress.value = received;
      });
      if (!bytes) {
        askToLoad(record, `${record.name} is larger than ${megabytes(limit)}.`);
        return;
      }
      await scene.show(bytes, record, zoom, signal);
      if (signal.aborted) return;
      loaded = true;
      if (currentPart) selectPart(currentPart);
      setNotice();
    } catch (error) {
      if (signal.aborted) return;
      setNotice(element('p', { textContent: `${record.name} could not be shown. ${error.message}`, role: 'alert' }),
        button('Try again', () => load(record, limit)));
    }
  }

  function update(changes) {
    if (changes.view) {
      showZoom(changes.view.zoom);
      scene.zoomTo(zoom);
    }
    if (changes.data) records = readRecords(changes.data);
    const byId = id => records.find(record => record.id === id);
    const next = byId(changes.selected) ?? byId(current?.id) ?? records.find(record => !isLarge(record)) ?? records[0];
    if (JSON.stringify(next) !== JSON.stringify(current)) show(next);
    if ('part' in changes && changes.part !== currentPart) selectPart(changes.part);
  }

  return { update };
}
