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

// A link that opens in a new tab, or plain text if there is no web address.
function link(text, url) {
  if (!/^https?:\/\//i.test(url)) return text;
  return element('a', { href: url, textContent: text, target: '_blank', rel: 'noopener noreferrer' });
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

export function mount(container, { data, selected, view, onSelect, onView }) {
  let records = readRecords(data);
  let current; // the record being shown
  let currentPart; // id of the selected part in it
  let loading; // AbortController of the load in progress
  let partButtons = new Map();
  let zoom = view?.zoom ?? startZoom;

  const title = element('h1');
  const picker = element('select', { ariaLabel: 'Model' });
  const selection = element('p', { className: 'model-selection', role: 'status' });
  const search = element('input', { type: 'search', placeholder: 'Find a part', ariaLabel: 'Find a part' });
  const partList = element('ul', { className: 'model-parts', ariaLabel: 'Model parts' });
  const noMatch = element('p', { textContent: 'No matching parts', hidden: true });
  const credits = element('p', { className: 'model-credits' });
  const rotate = button('Rotate', () => setPanning(false));
  const pan = button('Pan', () => setPanning(true));
  const fade = button('Fade selected', () => { scene.toggleFade(currentPart); updateTools(); });
  fade.title = 'Make the selected part transparent and click through it';
  const restore = button('Restore all', () => { scene.restoreAll(); updateTools(); });
  const tools = element('div', { className: 'model-tools', role: 'group', ariaLabel: 'Model controls' },
    rotate, pan, fade, restore);
  const notice = element('div', { className: 'model-notice' });
  const stage = element('div', { className: 'model-stage' });
  const scene = createScene(stage, selectPart, showZoom);
  stage.append(notice, tools);
  container.replaceChildren(element('div', { className: 'model-viewer' },
    element('div', { className: 'model-panel' }, title, picker, selection, search, noMatch, partList, credits),
    stage));

  picker.addEventListener('change', () => {
    show(records.find(record => record.id === picker.value));
    onSelect?.(current.id);
  });
  search.addEventListener('input', filterParts);
  setPanning(false);
  showZoom(zoom);
  update({ selected });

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
    fade.disabled = !currentPart;
    fade.textContent = scene.isFaded(currentPart) ? 'Restore selected' : 'Fade selected';
    restore.disabled = !scene.hasFaded();
  }

  function filterParts() {
    const query = search.value.trim().toLowerCase();
    let matches = 0;
    for (const control of partButtons.values()) {
      const match = control.textContent.toLowerCase().includes(query);
      control.parentElement.hidden = !match;
      if (match) matches++;
    }
    noMatch.hidden = matches > 0;
  }

  function selectPart(id) {
    if (currentPart) partButtons.get(currentPart).ariaPressed = 'false';
    currentPart = id;
    const control = partButtons.get(id);
    control.ariaPressed = 'true';
    if (control.parentElement.hidden) {
      search.value = '';
      filterParts();
    }
    control.scrollIntoView({ block: 'nearest' });
    selection.textContent = control.textContent;
    scene.select(id);
    updateTools();
  }

  function setNotice(...children) {
    notice.replaceChildren(...children);
    notice.hidden = !children.length;
  }

  function showCredits({ source }) {
    credits.hidden = !source;
    if (!source) return;
    const { title, creator, version, url, release, license, licenseUrl, modified } = source;
    const items = [
      title && link([title, version].filter(Boolean).join(' '), release ?? url),
      creator && link(creator, url),
      license && link(license, licenseUrl),
      modified && 'Modified',
    ].filter(Boolean);
    credits.replaceChildren(...items.flatMap((item, index) => index ? [' · ', item] : [item]));
  }

  function show(record) {
    current = record;
    picker.value = record.id;
    title.textContent = record.name;
    showCredits(record);
    loading?.abort();
    scene.clear();
    currentPart = undefined;
    search.value = '';
    listParts([]);
    updateTools();
    selection.textContent = '';
    if (isLarge(record)) askToLoad(record, `${record.name} is a ${megabytes(record.bytes)} download.`);
    else load(record, AUTO_LOAD_LIMIT);
  }

  function askToLoad(record, message) {
    setNotice(element('p', { textContent: message }), button('Load model', () => load(record, Infinity)));
  }

  function listParts(parts) {
    partButtons = new Map(parts.map(({ id, label }) => {
      const control = button(label, () => selectPart(id));
      control.ariaPressed = 'false';
      return [id, control];
    }));
    partList.replaceChildren(...[...partButtons.values()].map(control => element('li', {}, control)));
    search.disabled = !parts.length;
    noMatch.hidden = true;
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
      listParts(record.parts);
      selection.textContent = 'Select a part';
      setNotice();
    } catch (error) {
      if (signal.aborted) return;
      setNotice(element('p', { textContent: `${record.name} could not be shown. ${error.message}`, role: 'alert' }),
        button('Try again', () => load(record, limit)));
    }
  }

  function update({ data, selected, view }) {
    if (view) {
      showZoom(view.zoom);
      scene.zoomTo(zoom);
      if (!data && selected === undefined) return;
    }
    if (data) records = readRecords(data);
    picker.replaceChildren(...records.map(({ id, name }) => new Option(name, id)));
    picker.hidden = records.length < 2;
    title.hidden = !picker.hidden;
    const byId = id => records.find(record => record.id === id);
    const next = byId(selected) ?? byId(current?.id) ?? records.find(record => !isLarge(record)) ?? records[0];
    if (JSON.stringify(next) === JSON.stringify(current)) picker.value = current.id;
    else show(next);
  }

  return { update };
}
