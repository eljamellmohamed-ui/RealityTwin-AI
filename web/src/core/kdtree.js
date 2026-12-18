// RealityTwin Core — static 3D k-d tree over a packed Float32Array of xyz.
// Built in O(n log n) with in-place quickselect on an index array; no per-node
// object allocation, so it scales to several million points in a worker.
// STATUS: production-candidate (validated against brute force in tests).

export class KDTree {
  constructor(positions) {
    this.pos = positions;
    const n = positions.length / 3;
    this.n = n;
    this.idx = new Uint32Array(n);
    for (let i = 0; i < n; i++) this.idx[i] = i;
    // Node arrays indexed implicitly by recursion over [lo, hi).
    this.axis = new Uint8Array(n);
    if (n) this._build(0, n, 0);
  }

  _build(lo, hi, depth) {
    if (hi - lo <= 1) return;
    // Split on axis of largest spread (better than round-robin for scans).
    const p = this.pos, idx = this.idx;
    let mn = [Infinity, Infinity, Infinity], mx = [-Infinity, -Infinity, -Infinity];
    for (let k = lo; k < hi; k++) {
      const i = idx[k] * 3;
      for (let a = 0; a < 3; a++) {
        const v = p[i + a];
        if (v < mn[a]) mn[a] = v;
        if (v > mx[a]) mx[a] = v;
      }
    }
    const spread = [mx[0] - mn[0], mx[1] - mn[1], mx[2] - mn[2]];
    const axis = spread[0] >= spread[1] && spread[0] >= spread[2] ? 0 : spread[1] >= spread[2] ? 1 : 2;
    const mid = (lo + hi) >>> 1;
    this._select(lo, hi - 1, mid, axis);
    this.axis[mid] = axis;
    this._build(lo, mid, depth + 1);
    this._build(mid + 1, hi, depth + 1);
  }

  _select(left, right, k, axis) {
    const p = this.pos, idx = this.idx;
    while (right > left) {
      const pivot = p[idx[(left + right) >>> 1] * 3 + axis];
      let i = left, j = right;
      while (i <= j) {
        while (p[idx[i] * 3 + axis] < pivot) i++;
        while (p[idx[j] * 3 + axis] > pivot) j--;
        if (i <= j) {
          const t = idx[i]; idx[i] = idx[j]; idx[j] = t;
          i++; j--;
        }
      }
      if (k <= j) right = j;
      else if (k >= i) left = i;
      else return;
    }
  }

  /** Nearest neighbour. Returns {index, dist2}; skips `exclude` index if given. */
  nearest(x, y, z, exclude = -1) {
    const best = { index: -1, dist2: Infinity };
    if (this.n) this._nn(0, this.n, x, y, z, exclude, best);
    return best;
  }

  _nn(lo, hi, x, y, z, exclude, best) {
    if (hi <= lo) return;
    const mid = (lo + hi) >>> 1;
    const i = this.idx[mid], p = this.pos, o = i * 3;
    const dx = p[o] - x, dy = p[o + 1] - y, dz = p[o + 2] - z;
    const d2 = dx * dx + dy * dy + dz * dz;
    if (d2 < best.dist2 && i !== exclude) { best.dist2 = d2; best.index = i; }
    if (hi - lo === 1) return;
    const axis = this.axis[mid];
    const diff = (axis === 0 ? x : axis === 1 ? y : z) - p[o + axis];
    const [first, second] = diff < 0 ? [[lo, mid], [mid + 1, hi]] : [[mid + 1, hi], [lo, mid]];
    this._nn(first[0], first[1], x, y, z, exclude, best);
    if (diff * diff < best.dist2) this._nn(second[0], second[1], x, y, z, exclude, best);
  }

  /** k nearest neighbours (sorted ascending). Returns {indices, dist2}. */
  knn(x, y, z, k, exclude = -1) {
    const heapI = new Int32Array(k).fill(-1);
    const heapD = new Float64Array(k).fill(Infinity);
    const state = { size: 0 };
    if (this.n) this._knn(0, this.n, x, y, z, k, exclude, heapI, heapD, state);
    const order = [...Array(state.size).keys()].sort((a, b) => heapD[a] - heapD[b]);
    return { indices: order.map((o) => heapI[o]), dist2: order.map((o) => heapD[o]) };
  }

  _knn(lo, hi, x, y, z, k, exclude, hI, hD, st) {
    if (hi <= lo) return;
    const mid = (lo + hi) >>> 1;
    const i = this.idx[mid], p = this.pos, o = i * 3;
    const dx = p[o] - x, dy = p[o + 1] - y, dz = p[o + 2] - z;
    const d2 = dx * dx + dy * dy + dz * dz;
    if (i !== exclude) {
      if (st.size < k) { hI[st.size] = i; hD[st.size] = d2; st.size++; }
      else {
        // replace current worst (linear scan; k is small in practice)
        let w = 0;
        for (let q = 1; q < k; q++) if (hD[q] > hD[w]) w = q;
        if (d2 < hD[w]) { hI[w] = i; hD[w] = d2; }
      }
    }
    if (hi - lo === 1) return;
    const axis = this.axis[mid];
    const diff = (axis === 0 ? x : axis === 1 ? y : z) - p[o + axis];
    const near = diff < 0 ? [lo, mid] : [mid + 1, hi];
    const far = diff < 0 ? [mid + 1, hi] : [lo, mid];
    this._knn(near[0], near[1], x, y, z, k, exclude, hI, hD, st);
    let worst = 0;
    if (st.size === k) { worst = hD[0]; for (let q = 1; q < k; q++) if (hD[q] > worst) worst = hD[q]; }
    if (st.size < k || diff * diff < worst) this._knn(far[0], far[1], x, y, z, k, exclude, hI, hD, st);
  }

  /** All points within radius r. */
  radius(x, y, z, r) {
    const out = [];
    const r2 = r * r;
    const stack = [[0, this.n]];
    const p = this.pos;
    while (stack.length) {
      const [lo, hi] = stack.pop();
      if (hi <= lo) continue;
      const mid = (lo + hi) >>> 1, i = this.idx[mid], o = i * 3;
      const dx = p[o] - x, dy = p[o + 1] - y, dz = p[o + 2] - z;
      if (dx * dx + dy * dy + dz * dz <= r2) out.push(i);
      if (hi - lo === 1) continue;
      const axis = this.axis[mid];
      const diff = (axis === 0 ? x : axis === 1 ? y : z) - p[o + axis];
      if (diff <= r) stack.push([lo, mid]);
      if (diff >= -r) stack.push([mid + 1, hi]);
    }
    return out;
  }
}
