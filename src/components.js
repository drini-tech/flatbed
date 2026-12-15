// Connected components of a binary mask (4-connected), two-pass labelling with union-find.

export function labelComponents(mask, width, height) {
  const labels = new Int32Array(width * height);
  const parent = [0];
  const find = (x) => {
    while (parent[x] !== x) {
      parent[x] = parent[parent[x]];
      x = parent[x];
    }
    return x;
  };
  let next = 1;
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const i = y * width + x;
      if (!mask[i]) continue;
      const left = x > 0 ? labels[i - 1] : 0;
      const up = y > 0 ? labels[i - width] : 0;
      if (!left && !up) {
        labels[i] = next;
        parent.push(next);
        next++;
      } else if (left && up) {
        const a = find(left);
        const b = find(up);
        const m = a < b ? a : b;
        labels[i] = m;
        if (a !== b) parent[a > b ? a : b] = m;
      } else {
        labels[i] = left || up;
      }
    }
  }

  const remap = new Int32Array(next);
  let count = 0;
  for (let l = 1; l < next; l++) if (find(l) === l) remap[l] = ++count;
  for (let l = 1; l < next; l++) remap[l] = remap[find(l)];

  const components = [];
  for (let c = 1; c <= count; c++) {
    components.push({ label: c, area: 0, minX: width, maxX: -1, minY: height, maxY: -1 });
  }
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const i = y * width + x;
      if (!labels[i]) continue;
      const l = remap[labels[i]];
      labels[i] = l;
      const comp = components[l - 1];
      comp.area++;
      if (x < comp.minX) comp.minX = x;
      if (x > comp.maxX) comp.maxX = x;
      if (y < comp.minY) comp.minY = y;
      if (y > comp.maxY) comp.maxY = y;
    }
  }
  return { labels, components };
}
