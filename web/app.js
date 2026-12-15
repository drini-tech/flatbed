// Flatbed web app. Photos are decoded by the browser (JPEG, PNG, WebP...) and scanned in a worker in this tab.

const $ = (id) => document.getElementById(id);
const els = {
  files: $('files'),
  mode: $('mode'),
  paper: $('paper'),
  exportBtn: $('export'),
  status: $('status'),
  hint: $('hint'),
  pages: $('pages'),
  editor: $('editor'),
  photo: $('photo'),
  result: $('result'),
  info: $('info'),
  rotate: $('rotate'),
  redetect: $('redetect'),
  remove: $('remove'),
};

// ----- worker calls -----
const worker = new Worker(new URL('./worker.js', import.meta.url), { type: 'module' });
const pending = new Map();
let callId = 0;
worker.addEventListener('message', (e) => {
  const { id, ok, result, error } = e.data;
  const p = pending.get(id);
  if (!p) return;
  pending.delete(id);
  if (ok) p.resolve(result);
  else p.reject(new Error(error));
});
worker.addEventListener('error', (e) => setStatus(`The scanning worker failed: ${e.message}`, true));
function call(type, payload, transfer = []) {
  const id = ++callId;
  return new Promise((resolve, reject) => {
    pending.set(id, { resolve, reject });
    worker.postMessage({ id, type, payload }, transfer);
  });
}

// ----- state -----
const state = { pages: [], current: null, drag: null, selectedCorner: 0, scale: 1 };
let pageSeq = 0;

function setStatus(text, isError = false) {
  els.status.textContent = text;
  els.status.classList.toggle('error', isError);
}

const frame = (w, h) => [
  { x: 0, y: 0 },
  { x: w - 1, y: 0 },
  { x: w - 1, y: h - 1 },
  { x: 0, y: h - 1 },
];

function summary() {
  const n = state.pages.length;
  return n ? `${n} page${n === 1 ? '' : 's'}. Drag the corners if the outline is off, then export.` : 'No pages yet.';
}

async function addFiles(fileList) {
  const files = [...fileList].filter((f) => f.type.startsWith('image/'));
  if (!files.length) {
    setStatus('None of those files is an image.', true);
    return;
  }
  for (const file of files) {
    setStatus(`Reading ${file.name}...`);
    let bitmap;
    try {
      bitmap = await createImageBitmap(file);
    } catch {
      setStatus(`${file.name} could not be read as an image.`, true);
      continue;
    }
    const canvas = new OffscreenCanvas(bitmap.width, bitmap.height);
    const ctx = canvas.getContext('2d');
    ctx.drawImage(bitmap, 0, 0);
    const img = ctx.getImageData(0, 0, bitmap.width, bitmap.height);
    const id = `p${++pageSeq}`;
    setStatus(`Finding the page in ${file.name}...`);
    try {
      const det = await call('load', { id, width: img.width, height: img.height, data: img.data }, [img.data.buffer]);
      const page = {
        id,
        name: file.name,
        bitmap,
        width: bitmap.width,
        height: bitmap.height,
        corners: det.corners ?? frame(bitmap.width, bitmap.height),
        found: !!det.corners,
        confidence: det.confidence,
        rotation: 0,
        result: null,
        thumb: null,
        version: 0,
        pending: null,
      };
      state.pages.push(page);
      select(page);
      await rescan(page);
    } catch (err) {
      setStatus(`${file.name}: ${err.message}`, true);
      return;
    }
  }
  setStatus(summary());
}

function rescan(page) {
  const version = ++page.version;
  page.pending = call('scan', {
    id: page.id,
    corners: page.corners,
    mode: els.mode.value,
    paper: els.paper.value,
    rotation: page.rotation,
  })
    .then((res) => {
      if (version !== page.version || !state.pages.includes(page)) return;
      page.result = res;
      page.thumb = null;
      if (page === state.current) drawResult();
      renderList();
      updateButtons();
    })
    .catch((err) => setStatus(`${page.name}: ${err.message}`, true));
  return page.pending;
}

function select(page) {
  state.current = page;
  state.selectedCorner = 0;
  const any = state.pages.length > 0;
  els.hint.classList.toggle('hidden', any);
  els.pages.classList.toggle('hidden', !any);
  els.editor.classList.toggle('hidden', !any);
  drawPhoto();
  drawResult();
  renderList();
  updateButtons();
}

function updateButtons() {
  const has = !!state.current;
  els.rotate.disabled = !has;
  els.redetect.disabled = !has;
  els.remove.disabled = !has;
  els.exportBtn.disabled = !state.pages.length || state.pages.some((p) => !p.result);
}

// ----- drawing -----
function fit(width, height, pane) {
  const avail = Math.max(120, pane.clientWidth - 22);
  const maxH = Math.max(240, window.innerHeight - 200);
  return Math.min(avail / width, maxH / height);
}

function drawPhoto() {
  const c = els.photo;
  const page = state.current;
  if (!page) {
    c.width = c.height = 0;
    return;
  }
  const scale = fit(page.width, page.height, c.parentElement);
  const dpr = window.devicePixelRatio || 1;
  const cssW = Math.round(page.width * scale);
  const cssH = Math.round(page.height * scale);
  c.style.width = `${cssW}px`;
  c.style.height = `${cssH}px`;
  c.width = Math.round(cssW * dpr);
  c.height = Math.round(cssH * dpr);
  state.scale = cssW / page.width;
  const k = c.width / page.width;
  const ctx = c.getContext('2d');
  ctx.drawImage(page.bitmap, 0, 0, c.width, c.height);
  const pts = page.corners.map((p) => ({ x: (p.x + 0.5) * k, y: (p.y + 0.5) * k }));
  ctx.lineWidth = 2 * dpr;
  ctx.strokeStyle = '#1f6feb';
  ctx.fillStyle = 'rgba(31, 111, 235, 0.12)';
  ctx.beginPath();
  pts.forEach((p, i) => (i ? ctx.lineTo(p.x, p.y) : ctx.moveTo(p.x, p.y)));
  ctx.closePath();
  ctx.fill();
  ctx.stroke();
  pts.forEach((p, i) => {
    ctx.beginPath();
    ctx.arc(p.x, p.y, 9 * dpr, 0, Math.PI * 2);
    ctx.fillStyle = i === state.selectedCorner ? '#1f6feb' : 'rgba(255, 255, 255, 0.92)';
    ctx.fill();
    ctx.stroke();
    ctx.fillStyle = i === state.selectedCorner ? '#fff' : '#1f6feb';
    ctx.font = `${11 * dpr}px system-ui, sans-serif`;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(String(i + 1), p.x, p.y + 0.5 * dpr);
  });
}

function resultCanvas(res) {
  const c = document.createElement('canvas');
  c.width = res.width;
  c.height = res.height;
  c.getContext('2d').putImageData(new ImageData(res.rgba, res.width, res.height), 0, 0);
  return c;
}

function drawResult() {
  const c = els.result;
  const page = state.current;
  if (!page || !page.result) {
    c.width = c.height = 0;
    els.info.textContent = page ? 'Scanning...' : '';
    return;
  }
  const res = page.result;
  const scale = Math.min(1, fit(res.width, res.height, c.parentElement));
  c.width = res.width;
  c.height = res.height;
  c.style.width = `${Math.round(res.width * scale)}px`;
  c.style.height = `${Math.round(res.height * scale)}px`;
  c.getContext('2d').putImageData(new ImageData(res.rgba, res.width, res.height), 0, 0);
  const size = res.paper ? `, ${res.paper.name}` : '';
  const note = page.found ? '' : ' No page was found: drag the corners onto the page.';
  els.info.textContent = `${res.width} x ${res.height} px${size}, ${Math.round(res.ms)} ms.${note}`;
  els.info.classList.toggle('warn', !page.found);
}

function renderList() {
  els.pages.replaceChildren(
    ...state.pages.map((page, i) => {
      const item = document.createElement('div');
      item.className = `page${page === state.current ? ' current' : ''}`;
      item.setAttribute('role', 'button');
      item.tabIndex = 0;
      const thumb = document.createElement('canvas');
      if (page.result) {
        if (!page.thumb) page.thumb = resultCanvas(page.result);
        thumb.width = 128;
        thumb.height = Math.max(1, Math.round((128 * page.result.height) / page.result.width));
        thumb.getContext('2d').drawImage(page.thumb, 0, 0, thumb.width, thumb.height);
      }
      const name = document.createElement('span');
      name.className = 'name';
      name.textContent = `${i + 1}. ${page.name}`;
      const moves = document.createElement('span');
      moves.className = 'moves';
      moves.append(moveButton('Up', page, -1, i === 0), moveButton('Down', page, 1, i === state.pages.length - 1));
      item.append(thumb, name, moves);
      item.addEventListener('click', (e) => {
        if (e.target.tagName !== 'BUTTON') select(page);
      });
      item.addEventListener('keydown', (e) => {
        if (e.key === 'Enter' && e.target === item) select(page);
      });
      return item;
    }),
  );
}

function moveButton(label, page, delta, disabled) {
  const b = document.createElement('button');
  b.textContent = label;
  b.disabled = disabled;
  b.addEventListener('click', () => {
    const i = state.pages.indexOf(page);
    const j = i + delta;
    if (j < 0 || j >= state.pages.length) return;
    [state.pages[i], state.pages[j]] = [state.pages[j], state.pages[i]];
    renderList();
  });
  return b;
}

// ----- corner editing -----
function toImage(e) {
  const r = els.photo.getBoundingClientRect();
  return { x: (e.clientX - r.left) / state.scale - 0.5, y: (e.clientY - r.top) / state.scale - 0.5 };
}

function clampCorner(page, p) {
  return {
    x: Math.min(page.width - 0.5, Math.max(-0.5, p.x)),
    y: Math.min(page.height - 0.5, Math.max(-0.5, p.y)),
  };
}

els.photo.addEventListener('pointerdown', (e) => {
  const page = state.current;
  if (!page) return;
  const p = toImage(e);
  let best = -1;
  let bestD = Infinity;
  page.corners.forEach((c, i) => {
    const d = Math.hypot(c.x - p.x, c.y - p.y) * state.scale;
    if (d < bestD) {
      bestD = d;
      best = i;
    }
  });
  if (bestD > 28) return;
  state.drag = { index: best };
  state.selectedCorner = best;
  els.photo.setPointerCapture(e.pointerId);
  e.preventDefault();
  drawPhoto();
});

els.photo.addEventListener('pointermove', (e) => {
  if (!state.drag) return;
  const page = state.current;
  page.corners[state.drag.index] = clampCorner(page, toImage(e));
  drawPhoto();
});

function endDrag() {
  if (!state.drag) return;
  state.drag = null;
  drawPhoto();
  rescan(state.current);
}
els.photo.addEventListener('pointerup', endDrag);
els.photo.addEventListener('pointercancel', endDrag);

let nudgeTimer = null;
els.photo.addEventListener('keydown', (e) => {
  const page = state.current;
  if (!page) return;
  if (['1', '2', '3', '4'].includes(e.key)) {
    state.selectedCorner = Number(e.key) - 1;
    drawPhoto();
    return;
  }
  const step = e.shiftKey ? 10 : 1;
  const moves = { ArrowLeft: [-step, 0], ArrowRight: [step, 0], ArrowUp: [0, -step], ArrowDown: [0, step] };
  if (!moves[e.key]) return;
  e.preventDefault();
  const c = page.corners[state.selectedCorner];
  page.corners[state.selectedCorner] = clampCorner(page, { x: c.x + moves[e.key][0], y: c.y + moves[e.key][1] });
  drawPhoto();
  clearTimeout(nudgeTimer);
  nudgeTimer = setTimeout(() => rescan(page), 250);
});

// ----- actions -----
els.files.addEventListener('change', () => {
  addFiles(els.files.files);
  els.files.value = '';
});

for (const sel of [els.mode, els.paper]) {
  sel.addEventListener('change', async () => {
    setStatus('Updating every page...');
    for (const page of state.pages) await rescan(page);
    setStatus(summary());
  });
}

els.rotate.addEventListener('click', () => {
  const page = state.current;
  page.rotation = (page.rotation + 1) % 4;
  rescan(page);
});

els.redetect.addEventListener('click', async () => {
  const page = state.current;
  const det = await call('detect', { id: page.id });
  page.corners = det.corners ?? frame(page.width, page.height);
  page.found = !!det.corners;
  drawPhoto();
  rescan(page);
});

els.remove.addEventListener('click', async () => {
  const page = state.current;
  const i = state.pages.indexOf(page);
  state.pages.splice(i, 1);
  page.version++;
  page.bitmap.close();
  await call('remove', { id: page.id });
  select(state.pages[Math.min(i, state.pages.length - 1)] ?? null);
  setStatus(summary());
});

els.exportBtn.addEventListener('click', async () => {
  els.exportBtn.disabled = true;
  try {
    await Promise.all(state.pages.map((p) => p.pending));
    setStatus('Building the PDF...');
    const bytes = await call('pdf', { ids: state.pages.map((p) => p.id) });
    const url = URL.createObjectURL(new Blob([bytes], { type: 'application/pdf' }));
    const a = document.createElement('a');
    a.href = url;
    a.download = 'scan.pdf';
    document.body.append(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 60000);
    setStatus(`Exported ${state.pages.length} page${state.pages.length === 1 ? '' : 's'} (${Math.round(bytes.length / 1024)} KB).`);
  } catch (err) {
    setStatus(`Export failed: ${err.message}`, true);
  } finally {
    updateButtons();
  }
});

document.addEventListener('dragover', (e) => {
  e.preventDefault();
  document.body.classList.add('dragging');
});
document.addEventListener('dragleave', (e) => {
  if (e.relatedTarget === null) document.body.classList.remove('dragging');
});
document.addEventListener('drop', (e) => {
  e.preventDefault();
  document.body.classList.remove('dragging');
  if (e.dataTransfer?.files?.length) addFiles(e.dataTransfer.files);
});

window.addEventListener('resize', () => {
  drawPhoto();
  drawResult();
});
