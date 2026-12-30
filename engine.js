/* PlanCraft planning engine. Pure JavaScript, no DOM, no network.
   Runs in the page, in a Web Worker, or in Node.

   How it works
   1. program()  turns the form into a room list per floor.
   2. anneal()   searches "slicing trees": the floor is cut again and again until
                 every room has its own rectangle. Cuts have wall thickness, so rooms
                 cannot overlap or leave the building.
   3. cost()     marks each try down for broken rules (hard) and weak planning (soft).
   4. detail()   places doors, windows and furniture on the best try.
   5. validate() re-checks the finished plan from its drawn geometry alone.

   Local axes: x runs along the road, y runs from the road to the back. All mm. */
(function (root) {
  'use strict';
  const C = root.PLAN_CONFIG;
  const OW = C.walls.outer, PW = C.walls.inner;
  const HUB = { living: 1, livingDining: 1, dining: 1, passage: 1, lounge: 1 };
  const OPEN = { parking1: 1, parking2: 1, terrace: 1 };
  const HAB = { living: 1, livingDining: 1, dining: 1, kitchen: 1, master: 1, bed: 1, study: 1 };
  const SLEEP = { master: 1, bed: 1, study: 1 };
  const isPark = k => k === 'parking1' || k === 'parking2';
  const SQFT = 10.7639;
  const DIRS = ['N', 'NE', 'E', 'SE', 'S', 'SW', 'W', 'NW'];
  const BEAR = { N: 0, E: 90, S: 180, W: 270 };

  function rng(seed) {
    let a = seed >>> 0;
    return () => { a = a + 0x6D2B79F5 | 0; let t = Math.imul(a ^ a >>> 15, 1 | a);
      t = t + Math.imul(t ^ t >>> 7, 61 | t) ^ t; return ((t ^ t >>> 14) >>> 0) / 4294967296; };
  }
  /* Compass zone of a local direction, for a plot whose road is on side `facing`. */
  function zone(dx, dy, facing) {
    const up = BEAR[facing] + 180;
    const b = (up + Math.atan2(dx, dy) * 180 / Math.PI + 720) % 360;
    return DIRS[Math.round(b / 45) % 8];
  }

  /* ---------- 1. room programme ---------- */
  function mk(k, v, extra) {
    const s = C.rooms[k];
    return Object.assign({ k, name: s.name, min: s.min, minA: s.minArea, minLong: s.minLong || 0, t: s.target[v], maxR: s.maxRatio, open: !!OPEN[k] }, extra);
  }
  function sitePlan(inp) {
    const area = inp.width * inp.depth / 1e6;
    const s = Object.assign({}, C.setbacks.find(r => area <= r.maxPlotArea), inp.setbacks || {});
    const b = { x: s.left, y: s.front, w: inp.width - s.left - s.right, d: inp.depth - s.front - s.rear };
    return { area, set: s, build: b, carInFront: s.front >= C.car.bay };
  }
  function program(inp, v, separateDining, groundBeds) {
    const F = inp.floors, floors = [];
    const g = [];
    if (separateDining) g.push(mk('living', v), mk('dining', v)); else g.push(mk('livingDining', v));
    g.push(mk('kitchen', v));
    if (inp.pooja) g.push(mk('pooja', v));
    if (F > 1) g.push(mk('stair', v));
    const st = sitePlan(inp);
    if (/car/.test(inp.parking) && !st.carInFront) {
      const p = mk(inp.parking === 'car2' ? 'parking2' : 'parking1', v), long = Math.max(C.car.minPorch, C.car.bay - st.set.front + 200);
      p.t *= long / p.minLong; p.minLong = long; p.minA = p.min * long / 1e6; g.push(p);
    }
    floors.push(g);
    for (let f = 1; f < F; f++) floors.push([mk('lounge', v), mk('stair', v)]);
    /* bedrooms */
    const per = Array(F).fill(0);
    per[0] = F === 1 ? inp.beds : groundBeds;
    for (let i = 0, left = inp.beds - per[0]; i < left; i++) per[1 + i % (F - 1)]++;
    /* bathrooms: one shared bath downstairs, then spread by number of bedrooms */
    const ba = Array(F).fill(0); let b = inp.baths;
    if (b) { ba[0] = 1; b--; }
    for (let f = 1; f < F && b; f++) if (per[f]) { ba[f]++; b--; }
    while (b > 0) {
      let best = -1, need = -99;
      for (let f = 0; f < F; f++) { const n = per[f] - ba[f] + (f === 0 ? 1 : 0); if (n > need) { need = n; best = f; } }
      ba[best]++; b--;
    }
    let bedNo = 0, masterF = F > 1 && per[1] ? 1 : 0; if (!per[masterF]) masterF = per.findIndex(n => n);
    for (let f = 0; f < F; f++) {
      const beds = [];
      for (let i = 0; i < per[f]; i++) {
        const m = f === masterF && i === 0;
        beds.push(m ? mk('master', v) : mk('bed', v, { name: 'Bedroom ' + (++bedNo + 1) }));
      }
      if (!per[f] && f > 0) floors[f].push(mk('study', v));
      floors[f].push(...beds);
      let shared = inp.ensuite ? 0 : f === 0 || ba[f] < per[f] || per[f] === 0 ? Math.min(1, ba[f]) : 0;
      let att = Math.min(ba[f] - shared, per[f]);
      shared = ba[f] - att;
      for (let i = 0; i < shared; i++) floors[f].push(mk('bath', v, { name: shared > 1 ? 'Shared bath ' + (i + 1) : 'Shared bath' }));
      for (let i = 0; i < att; i++) floors[f].push(mk('bath', v, { name: 'Attached bath', bind: floors[f].indexOf(beds[i]) }));
    }
    return floors;
  }
  const needOf = (rs, key) => rs.reduce((s, r) => s + (key ? r[key] : r.t), 0);

  /* ---------- 2. slicing tree ---------- */
  /* Nodes 0..n-1 are rooms, n..2n-2 are cuts. dir 0 splits x, dir 1 splits y. */
  function newTree(n, R) {
    const N = 2 * n - 1;
    const T = { n, root: 0, par: Array(N).fill(-1), L: Array(N).fill(-1), Rr: Array(N).fill(-1), dir: Array(N).fill(0), wt: Array(N).fill(1), ori: Array(N).fill(0), fz: Array(N).fill(0), fp: Array(N).fill(0), fs: Array(N).fill(0) };
    const order = [...Array(n).keys()].sort(() => R() - 0.5);
    T.root = order[0]; const inT = [order[0]];
    for (let i = 1; i < n; i++) { const t = inT[R() * inT.length | 0], p = n + i - 1; graft(T, order[i], p, t, R() * 2 | 0, R() * 2 | 0); inT.push(order[i], p); }
    for (let i = 0; i < n; i++) T.ori[i] = R() * 2 | 0;
    return T;
  }
  function graft(T, x, p, t, dir, first) {
    const q = T.par[t]; T.par[p] = q;
    if (q < 0) T.root = p; else if (T.L[q] === t) T.L[q] = p; else T.Rr[q] = p;
    T.L[p] = first ? x : t; T.Rr[p] = first ? t : x; T.par[x] = p; T.par[t] = p; T.dir[p] = dir;
  }
  function copy(a, b) { b.root = a.root; for (const k of ['par', 'L', 'Rr', 'dir', 'wt', 'ori', 'fz', 'fp', 'fs']) { const s = a[k], d = b[k]; for (let i = 0; i < s.length; i++) d[i] = s[i]; } }
  const clone = T => { const o = { n: T.n, root: T.root }; for (const k of ['par', 'L', 'Rr', 'dir', 'wt', 'ori', 'fz', 'fp', 'fs']) o[k] = T[k].slice(); return o; };
  function inside(T, a, x) { while (a >= 0) { if (a === x) return true; a = T.par[a]; } return false; }

  function mutate(T, R, stair, frozen) {
    const n = T.n, N = 2 * n - 1, m = R();
    if (n < 2) return;
    if (m < 0.3) { /* swap two rooms */
      const a = R() * n | 0, b = R() * n | 0; if (a === b) return;
      if (frozen && (a === stair || b === stair)) return;
      const pa = T.par[a], pb = T.par[b], la = T.L[pa] === a, lb = T.L[pb] === b;
      if (la) T.L[pa] = b; else T.Rr[pa] = b; if (lb) T.L[pb] = a; else T.Rr[pb] = a; T.par[a] = pb; T.par[b] = pa;
    } else if (m < 0.42) { const c = n + (R() * (n - 1) | 0); if (!T.fz[c]) T.dir[c] ^= 1; }
    else if (m < 0.54) { const c = n + (R() * (n - 1) | 0); if (!T.fz[c]) { const t = T.L[c]; T.L[c] = T.Rr[c]; T.Rr[c] = t; } }
    else if (m < 0.78) { /* move a branch */
      const x = R() < 0.7 ? R() * n | 0 : R() * N | 0; const p = T.par[x]; if (p < 0 || T.fz[p] || T.fz[x] || (frozen && x === stair)) return;
      const s = T.L[p] === x ? T.Rr[p] : T.L[p];
      const t = R() * N | 0; if (t === p || t === x || T.fz[t] || (frozen && t === stair) || inside(T, t, x)) return;
      const q = T.par[p]; T.par[s] = q; if (q < 0) T.root = s; else if (T.L[q] === p) T.L[q] = s; else T.Rr[q] = s;
      graft(T, x, p, t, R() * 2 | 0, R() * 2 | 0);
    } else if (m < 0.86) T.ori[R() * n | 0] = R() * 6 | 0;
    else { const a = R() * n | 0; T.wt[a] = Math.min(6, Math.max(0.05, T.wt[a] * (0.55 + R() * 1.1))); }
  }

  /* Turn a tree into rectangles. Returns metres of size shortfall (0 is good). */
  function layout(T, rooms, W, D, out) {
    const mw = layout.mw, mh = layout.mh, sw = layout.sw, gp = layout.gp;
    const touch = (i, side) => { /* does an open-air room touch this side? 0 l,1 r,2 f,3 b */
      if (i < T.n) return rooms[i].open;
      const v = T.dir[i] === 0;
      if (v && side === 0) return touch(T.L[i], 0); if (v && side === 1) return touch(T.Rr[i], 1);
      if (!v && side === 2) return touch(T.L[i], 2); if (!v && side === 3) return touch(T.Rr[i], 3);
      return touch(T.L[i], side) || touch(T.Rr[i], side);
    };
    const up = i => {
      if (i < T.n) {
        const r = rooms[i], sh = Math.round(r.min * (1 + (T.ori[i] >> 1) * 0.08) / 10) * 10, long = Math.max(sh, Math.ceil(r.minA * 1e6 / sh / 10) * 10), flat = T.ori[i] & 1;
        if (r.minLong && r.open) { mw[i] = r.min; mh[i] = r.minLong; }
        else if (r.k === 'stair') { mw[i] = flat ? 4600 : 1950; mh[i] = flat ? 1950 : 4600; }
        else { mw[i] = flat ? long : sh; mh[i] = flat ? sh : long; }
        sw[i] = r.k === 'stair' ? 0.01 : r.t * T.wt[i]; return;
      }
      const a = T.L[i], b = T.Rr[i]; up(a); up(b); sw[i] = sw[a] + sw[b];
      const v = T.dir[i] === 0, g = gp[i] = (v ? touch(a, 1) || touch(b, 0) : touch(a, 3) || touch(b, 2)) ? OW : PW;
      if (v) { mw[i] = mw[a] + mw[b] + g; mh[i] = Math.max(mh[a], mh[b]); } else { mh[i] = mh[a] + mh[b] + g; mw[i] = Math.max(mw[a], mw[b]); }
    };
    up(T.root);
    let short = 0;
    const down = (i, x, y, w, h) => {
      if (i < T.n) { const o = out[i]; o.x = x; o.y = y; o.w = w; o.h = h; return; }
      const a = T.L[i], b = T.Rr[i], v = T.dir[i] === 0, len = v ? w : h, g = gp[i];
      let c;
      if (T.fz[i]) { const at = T.fp[i] - (v ? x : y); c = T.fs[i] === 0 ? at : at - g; }
      else {
        const ma = v ? mw[a] : mh[a], mb = v ? mw[b] : mh[b], av = len - g, ex = av - ma - mb;
        if (ex < 0) c = av * ma / (ma + mb); else {
          c = av * sw[a] / (sw[a] + sw[b]); if (c < ma) c = ma; if (c > av - mb) c = av - mb;
        }
        c = Math.round(c / 50) * 50;
      }
      if (c < 300 || len - c - g < 300) { short += 3; c = Math.max(300, Math.min(c, len - g - 300)); }
      if (v) { down(a, x, y, c, h); down(b, x + c + g, y, w - c - g, h); } else { down(a, x, y, w, c); down(b, x, y + c + g, w, h - c - g); }
    };
    down(T.root, 0, 0, W, D);
    for (let i = 0; i < T.n; i++) {
      const r = rooms[i], o = out[i];
      if (r.minLong && r.open) short += Math.max(0, r.min - o.w) / 1000 + Math.max(0, r.minLong - o.h) / 1000;
      else {
        const s = Math.min(o.w, o.h), l = Math.max(o.w, o.h);
        short += Math.max(0, r.min - s) / 1000;
        if (r.k === 'stair') short += Math.max(0, 4600 - l) / 1000; else short += Math.max(0, r.minA - o.w * o.h / 1e6) / 4;
      }
    }
    return short;
  }
  layout.mw = []; layout.mh = []; layout.sw = []; layout.gp = [];

  /* Length of wall shared by two rooms. */
  function shared(a, b) {
    const ox = Math.min(a.x + a.w, b.x + b.w) - Math.max(a.x, b.x), oy = Math.min(a.y + a.h, b.y + b.h) - Math.max(a.y, b.y);
    if (ox > 0) { const g = Math.max(b.y - a.y - a.h, a.y - b.y - b.h); if (g >= 0 && g <= OW + 5) return ox; }
    if (oy > 0) { const g = Math.max(b.x - a.x - a.w, a.x - b.x - b.w); if (g >= 0 && g <= OW + 5) return oy; }
    return 0;
  }
  /* The part of the stair room where you step on and off, at end e. */
  function arrival(s, e) {
    const vert = s.h >= s.w, L = vert ? s.h : s.w, z = L - 9 * C.stair.tread - C.stair.landing;
    if (vert) return { x: s.x, y: e ? s.y + s.h - z : s.y, w: s.w, h: z };
    return { x: e ? s.x + s.w - z : s.x, y: s.y, w: z, h: s.h };
  }
  /* Longest stretch of wall that can take a window, per side. */
  const EX = [0, 0, 0, 0];
  function outer(o, ctx, r) {
    const s = ctx.sides; r[0] = r[1] = r[2] = r[3] = 0;
    if (s[0] && o.x < 5) r[0] = o.h; if (s[1] && o.x + o.w > ctx.W - 5) r[1] = o.h;
    if (s[2] && o.y < 5) r[2] = o.w; if (s[3] && o.y + o.h > ctx.D - 5) r[3] = o.w;
    return r;
  }

  /* ---------- 3. rules ---------- */
  /* `limit`: give up early once the mark is certainly worse than this. */
  function cost(T, rooms, ctx, out, limit) {
    let hard = layout(T, rooms, ctx.W, ctx.D, out), soft = 0;
    if (hard * 12 > limit) return Infinity;
    const n = rooms.length, seen = ctx.seen; for (let i = 0; i < n; i++) seen[i] = 0;
    const q = []; let stairI = -1, livI = -1, kitI = -1, dinI = -1;
    for (let i = 0; i < n; i++) { const k = rooms[i].k; if (k === 'stair') stairI = i; else if (k === 'living' || k === 'livingDining') livI = i; else if (k === 'kitchen') kitI = i; else if (k === 'dining') dinI = i; }
    /* way in */
    if (ctx.f === 0) {
      const l = out[livI]; let e = l.y < 5 ? l.w : 0;
      for (let i = 0; i < n; i++) if (isPark(rooms[i].k)) e = Math.max(e, shared(l, out[i]));
      if (e < 1450) hard += 1 + (l.y < 5 ? 0 : Math.min(2, l.y / 4000));
      if (l.y > 5) soft += 0.4;
      q.push(livI); seen[livI] = 1;
    } else {
      const z = arrival(out[stairI], ctx.end);
      for (let i = 0; i < n; i++) if (HUB[rooms[i].k] && shared(z, out[i]) >= 900) { q.push(i); seen[i] = 1; }
      if (!q.length) hard += 2;
    }
    for (let h = 0; h < q.length; h++) for (let i = 0; i < n; i++) if (!seen[i] && HUB[rooms[i].k] && shared(out[q[h]], out[i]) >= 1100) { seen[i] = 1; q.push(i); }
    const wets = [];
    if (hard * 12 > limit) return Infinity;
    for (let i = 0; i < n; i++) {
      if (hard * 12 + soft > limit) return Infinity;
      const r = rooms[i], o = out[i], A = o.w * o.h / 1e6, s = Math.min(o.w, o.h), l = Math.max(o.w, o.h), k = r.k;
      if (HUB[k]) { if (!seen[i]) hard += 1.5; }
      const ex = outer(o, ctx, EX), mx = Math.max(ex[0], ex[1], ex[2], ex[3]);
      if (isPark(k)) { if (o.y > 5) hard += 1 + o.y / 5000; }
      else if (k === 'terrace') {
        if (!mx) hard += 1; let ok = 0; for (let j = 0; j < n; j++) if ((HUB[rooms[j].k] && seen[j] || SLEEP[rooms[j].k]) && shared(o, out[j]) >= 1100) ok = HUB[rooms[j].k] ? 2 : Math.max(ok, 1);
        if (!ok) hard += 1.5; else if (ok === 1) soft += 0.2;
      } else if (k === 'stair') {
        if (ctx.f === 0) {
          let ok = -1; for (let e = 0; e < 2 && ok < 0; e++) { const z = arrival(o, e); for (const j of q) if (shared(z, out[j]) >= 900) { ok = e; break; } }
          if (ok < 0) hard += 1.5;
          let d = 0, a = i; while (T.par[a] >= 0) { a = T.par[a]; d++; } if (d > 3) hard += (d - 3) * 0.6; soft += d * 0.35; if ((ex[0] || ex[1]) && (ex[2] || ex[3])) soft -= 0.4;
          if (ex[0] + ex[1] + ex[2] + ex[3] === 0) soft += 0.5;
        }
        soft += Math.max(0, A - 9) * (ctx.v === 1 ? 1.1 : 0.6);
      } else if (!HUB[k]) {
        /* reachable through a door? */
        let best = 0, via = 0; const need = k === 'bath' || k === 'pooja' ? 950 : 1100;
        if (r.bind != null) { const w = shared(o, out[r.bind]); best = w; via = 1; }
        else for (const j of q) { const w = shared(o, out[j]); if (w >= need) { best = Math.max(best, w); const kk = rooms[j].k; via = Math.max(via, kk === 'passage' ? 3 : kk === 'lounge' || kk === 'dining' ? 2 : 1); } }
        if (best < need) hard += 1.2 + (need - best) / 3000;
        else if (r.bind == null) { if (k === 'bath') soft += (3 - via) * 0.3; if (SLEEP[k]) soft += (3 - via) * 0.12; }
      }
      /* daylight */
      if (HAB[k] || k === 'lounge' || k === 'bath') {
        let m = mx; for (let j = 0; j < n; j++) if (rooms[j].open) m = Math.max(m, shared(o, out[j]));
        if (k === 'living' || k === 'livingDining') { let tot = ex[0] + ex[1] + ex[2] + ex[3]; if (tot < 3200) hard += 0.8; }
        else if (k === 'bath') { if (m < 800) hard += 0.7; else if (mx < 800) soft += 0.6; }
        else if (k === 'lounge') { if (m < 900) soft += 0.4; }
        else if (m < (k === 'kitchen' ? 1450 : 1750)) hard += 1;
        if (k !== 'bath') { let c = 0; for (let e = 0; e < 4; e++) if (ex[e] > 1400) c++; if (c < 2 && k !== 'lounge') soft += 0.28; }
      }
      /* shape and size */
      if (k !== 'stair') {
        const rt = l / s; if (rt > r.maxR) soft += (rt - r.maxR) * (k === 'passage' ? 0.3 : 3); if (rt > 1.35 && HAB[k]) soft += (rt - 1.35) * 0.5;
        if (k === 'passage') soft += A * 0.35 + (s > 1300 ? (s - 1300) / 500 : 0);
        else { const t = r.t; if (A < t) soft += 2 * (t - A) / t; else if (A > t * 1.12) soft += (A / t - 1.12) * (k === 'bath' || k === 'pooja' ? 1.6 : k === 'terrace' ? 0.3 : 1.1); }
      }
      if (k === 'master' && ctx.f === 0 && o.y < 5) soft += 0.3;
      if (k === 'bath' || k === 'kitchen') wets.push(o);
      if (k === 'pooja') for (let j = 0; j < n; j++) if (rooms[j].k === 'bath' && shared(o, out[j]) > 100) soft += 1.1;
      if (ctx.vastu && C.vastu[k]) soft += 1.3 * (1 - vastuFit(k, o, ctx));
    }
    /* short plumbing runs */
    const all = ctx.below ? wets.concat(ctx.below) : wets;
    for (let i = 0; i < wets.length; i++) {
      if (all.length < 2) break; let d = 1e9;
      for (let j = 0; j < all.length; j++) if (j !== i) { const a = wets[i], b = all[j]; d = Math.min(d, Math.abs(a.x + a.w / 2 - b.x - b.w / 2) + Math.abs(a.y + a.h / 2 - b.y - b.h / 2)); }
      soft += Math.max(0, d - 2200) / 1000 * 0.22;
    }
    if (dinI >= 0) { if (shared(out[livI], out[dinI]) < 1100) soft += 1.5; if (shared(out[kitI], out[dinI]) < 1100) soft += 1; }
    cost.hard = hard;
    return hard * 12 + soft;
  }
  function vastuFit(k, o, ctx) {
    const z = zone((o.x + o.w / 2 - ctx.W / 2) / ctx.W, (o.y + o.h / 2 - ctx.D / 2) / ctx.D, ctx.facing), i = C.vastu[k].indexOf(z);
    return i < 0 ? 0 : 1 - i * 0.2;
  }

  function anneal(rooms, ctx, iters, R, start, frozen) {
    const n = rooms.length, stair = rooms.findIndex(r => r.k === 'stair');
    const cur = start ? clone(start) : newTree(n, R), tryT = clone(cur), best = clone(cur);
    const out = rooms.map(() => ({ x: 0, y: 0, w: 0, h: 0 })); ctx.seen = [];
    let e = cost(cur, rooms, ctx, out, Infinity), be = e, bh = cost.hard;
    for (let i = 0; i < iters; i++) {
      const T = 4 * Math.pow(0.008, i / iters); copy(cur, tryT); mutate(tryT, R, stair, frozen); if (R() < 0.25) mutate(tryT, R, stair, frozen);
      const c = cost(tryT, rooms, ctx, out, e - T * Math.log(R() + 1e-12));
      if (c < Infinity) { copy(tryT, cur); e = c; if (c < be) { be = c; bh = cost.hard; copy(cur, best); } }
    }
    const o2 = rooms.map(() => ({ x: 0, y: 0, w: 0, h: 0 })); layout(best, rooms, ctx.W, ctx.D, o2);
    return { tree: best, e: be, hard: bh, rects: o2 };
  }

  /* Upper floors keep the ground-floor cuts that hold the staircase in place. */
  function upperStart(g, gRooms, rooms, R, gRects, W, D) {
    const n = rooms.length, si = rooms.findIndex(r => r.k === 'stair'), gs = gRooms.findIndex(r => r.k === 'stair');
    const path = []; let a = gs; while (g.par[a] >= 0) { path.push([g.par[a], g.L[g.par[a]] === a ? 0 : 1]); a = g.par[a]; }
    path.reverse(); if (n - 1 < path.length) return null;
    const T = newTree(n, R); for (const k of ['par', 'L', 'Rr']) T[k].fill(-1);
    const st = gRects[gs]; let next = n; const others = [...Array(n).keys()].filter(i => i !== si).sort(() => R() - 0.5);
    let bx = { x: 0, y: 0, w: W, h: D }, prev = -1, ps = 0; const regions = [];
    for (const [c, side] of path) {
      const id = next++; T.dir[id] = g.dir[c]; T.fz[id] = 1; T.fs[id] = side; T.par[id] = prev;
      if (prev < 0) T.root = id; else if (ps === 0) T.L[prev] = id; else T.Rr[prev] = id;
      regions.push([id, side]); prev = id; ps = side;
      /* frozen edge on the stair's side of the cut */
      const v = g.dir[c] === 0; T.fp[id] = side === 0 ? edgeMax(g, c, gRects, v, 0) : edgeMin(g, c, gRects, v, 1);
    }
    T.par[si] = prev; if (ps === 0) T.L[prev] = si; else T.Rr[prev] = si;
    /* give each free region one room, then graft the rest */
    const inT = [];
    for (const [id, side] of regions) { const r = others.pop(); T.par[r] = id; if (side === 0) T.Rr[id] = r; else T.L[id] = r; inT.push(r); }
    while (others.length) { const r = others.pop(), p = next++, t = inT[R() * inT.length | 0]; T.fz[p] = 0; graft(T, r, p, t, R() * 2 | 0, R() * 2 | 0); inT.push(r, p); }
    return T;
  }
  function leaves(T, i, acc) { if (i < T.n) acc.push(i); else { leaves(T, T.L[i], acc); leaves(T, T.Rr[i], acc); } return acc; }
  const edgeMax = (T, c, rc, v) => Math.max(...leaves(T, T.L[c], []).map(i => v ? rc[i].x + rc[i].w : rc[i].y + rc[i].h));
  const edgeMin = (T, c, rc, v) => Math.min(...leaves(T, T.Rr[c], []).map(i => v ? rc[i].x : rc[i].y));

  /* ---------- 4. doors, windows, furniture ---------- */
  function seg(a, b) { /* wall between rooms a and b */
    const x0 = Math.max(a.x, b.x), x1 = Math.min(a.x + a.w, b.x + b.w), y0 = Math.max(a.y, b.y), y1 = Math.min(a.y + a.h, b.y + b.h);
    if (x1 > x0) { if (b.y >= a.y + a.h) return { o: 'h', a: x0, b: x1, p: a.y + a.h, t: b.y - a.y - a.h, s: 1 }; return { o: 'h', a: x0, b: x1, p: b.y + b.h, t: a.y - b.y - b.h, s: -1 }; }
    if (b.x >= a.x + a.w) return { o: 'v', a: y0, b: y1, p: a.x + a.w, t: b.x - a.x - a.w, s: 1 }; return { o: 'v', a: y0, b: y1, p: b.x + b.w, t: a.x - b.x - b.w, s: -1 };
  }
  const hit = (a, b, g) => a.x < b.x + b.w + g && b.x < a.x + a.w + g && a.y < b.y + b.h + g && b.y < a.y + a.h + g;
  function swingBox(s, at, w) { /* floor swept by a door that opens towards side s.s */
    const q = s.s > 0 ? s.p + s.t : s.p - w; return s.o === 'h' ? { x: at, y: q, w, h: w } : { x: q, y: at, w, h: w };
  }
  function detail(rooms, rc, ctx, inp) {
    const n = rooms.length, ops = [], zones = rooms.map(() => []), via = Array(n).fill(-1);
    const add = (type, s, a, b, wAsk) => {
      const spec = C.openings[type], len = s.b - s.a; let w = wAsk || spec.w; if (len < w + 100) return false;
      const c = [s.a + 100, s.b - 100 - w, (s.a + s.b - w) / 2].filter(p => p >= s.a + 45 && p + w <= s.b - 45);
      if (!c.length) c.push((s.a + s.b - w) / 2);
      let best = null, bs = 1e9;
      c.forEach((p, i) => {
        const box = type === 'O' ? null : swingBox(s, p, w); let v = i === 2 ? (type === 'O' ? -1 : 1.5) : 0;
        const back = { o: s.o, p: s.p, t: s.t, s: -s.s }, bk = swingBox(back, p, Math.min(w, 700));
        if (box) for (const z of zones[b]) if (hit(box, z, 0)) v += 5;
        if (a >= 0) for (const z of zones[a]) if (hit(bk, z, 0)) v += 3;
        if (box && (type !== 'D')) { const o = rc[b]; const e = s.o === 'h' ? Math.min(p - o.x, o.x + o.w - p - w) : Math.min(p - o.y, o.y + o.h - p - w); v += e / 1500; }
        if (v < bs) { bs = v; best = { p, box, bk }; }
      });
      const hinge = s.o === 'h' ? (best.p - rc[b].x < rc[b].x + rc[b].w - best.p - w ? 0 : 1) : (best.p - rc[b].y < rc[b].y + rc[b].h - best.p - w ? 0 : 1);
      ops.push({ type, o: s.o, at: Math.round(best.p), len: Math.round(w), p: s.p, t: s.t, s: s.s, hinge, a, b, h: spec.h, sill: 0 });
      const guard = best.box || swingBox(s, best.p, Math.min(w, 700)); zones[b].push(guard); if (a >= 0) zones[a].push(best.bk); return true;
    };
    /* way in, then spread outwards through the living spaces */
    const q = [], done = Array(n).fill(false); let arrivalEnd = ctx.end || 0;
    if (ctx.f === 0) {
      const li = rooms.findIndex(r => r.k === 'living' || r.k === 'livingDining'), l = rc[li], pk = rooms.findIndex(r => isPark(r.k));
      let ok = false;
      if (l.y < 5) { let a = l.x, b = l.x + l.w; ok = add('D', { o: 'h', a, b, p: -OW, t: OW, s: 1 }, -1, li); }
      if (!ok && pk >= 0 && shared(l, rc[pk]) >= 1300) ok = add('D', seg(rc[pk], l), pk, li);
      if (!ok) return null; q.push(li); done[li] = true;
    } else {
      const si = rooms.findIndex(r => r.k === 'stair'), z = arrival(rc[si], ctx.end); let b = -1, bw = 0;
      rooms.forEach((r, i) => { if (HUB[r.k]) { const w = shared(z, rc[i]); if (w >= 900 && w > bw) { bw = w; b = i; } } });
      if (b < 0 || !add('O', seg(z, rc[b]), si, b, Math.min(1000, bw - 100 < 800 ? bw - 50 : bw - 100))) return null;
      done[si] = true; q.push(b); done[b] = true; via[b] = si;
    }
    for (let h = 0; h < q.length; h++) rooms.forEach((r, i) => {
      if (done[i] || !HUB[r.k]) return; const w = shared(rc[q[h]], rc[i]); if (w < 1100) return;
      const wide = r.k === 'dining' ? 2400 : 1200; if (add('O', seg(rc[q[h]], rc[i]), q[h], i, Math.min(wide, w - 200))) { done[i] = true; via[i] = q[h]; q.push(i); }
    });
    if (ctx.f === 0) { const si = rooms.findIndex(r => r.k === 'stair'); if (si >= 0) {
      let b = null; const pref = { passage: 0, dining: 1, livingDining: 2, living: 2 };
      for (let e = 0; e < 2; e++) { const z = arrival(rc[si], e); for (const j of q) { const w = shared(z, rc[j]); if (w >= 900) { const v = pref[rooms[j].k]; if (!b || v < b.v) b = { v, e, j, z, w }; } } }
      if (!b || !add('O', seg(rc[b.j], b.z), b.j, si, Math.min(1000, b.w - 100 < 800 ? b.w - 50 : b.w - 100))) return null; arrivalEnd = b.e; done[si] = true; via[si] = b.j; } }
    const pref = {
      kitchen: ['dining', 'livingDining', 'lounge', 'passage', 'living'], bath: ['passage', 'lounge', 'dining', 'livingDining', 'living'],
      pooja: ['living', 'livingDining', 'dining', 'passage', 'lounge'], master: ['passage', 'lounge', 'dining', 'livingDining', 'living'], terrace: ['lounge', 'passage', 'study', 'bed', 'master']
    }; pref.bed = pref.study = pref.master;
    const order = rooms.map((_, i) => i).filter(i => !done[i] && !isPark(rooms[i].k)).sort((a, b) => (rooms[a].bind != null) - (rooms[b].bind != null));
    for (const i of order) {
      if (!pref[rooms[i].k]) return null; const r = rooms[i], type = r.k === 'bath' || r.k === 'pooja' ? 'D2' : 'D1'; let from = -1;
      if (r.bind != null) from = r.bind; else {
        const c = rooms.map((x, j) => j).filter(j => j !== i && pref[r.k].includes(rooms[j].k) && (q.includes(j) || r.k === 'terrace') && shared(rc[i], rc[j]) >= C.openings[type].w + 200)
          .sort((a, b) => pref[r.k].indexOf(rooms[a].k) - pref[r.k].indexOf(rooms[b].k)); if (c.length) from = c[0];
      }
      if (from < 0 || shared(rc[i], rc[from]) < C.openings[type].w + 100) return null;
      const openK = r.k === 'kitchen' && inp.kitchen === 'open' && /dining/i.test(rooms[from].k), w = shared(rc[i], rc[from]);
      if (!add(openK ? 'O' : type, seg(rc[from], rc[i]), from, i, openK ? Math.min(1800, w - 200) : 0)) return null; via[i] = from; done[i] = true;
    }
    /* windows */
    const wins = rooms.map(() => ({ area: 0, sides: new Set() }));
    rooms.forEach((r, i) => {
      if (r.open || r.k === 'passage' || r.k === 'pooja') return;
      const o = rc[i], segs = [];
      const sd = ctx.sides;
      if (sd[0] && o.x < 5) segs.push({ o: 'v', a: o.y, b: o.y + o.h, p: -OW, t: OW, s: 1, side: 0 });
      if (sd[1] && o.x + o.w > ctx.W - 5) segs.push({ o: 'v', a: o.y, b: o.y + o.h, p: ctx.W, t: OW, s: -1, side: 1 });
      if (sd[2] && o.y < 5) segs.push({ o: 'h', a: o.x, b: o.x + o.w, p: -OW, t: OW, s: 1, side: 2 });
      if (sd[3] && o.y + o.h > ctx.D - 5) segs.push({ o: 'h', a: o.x, b: o.x + o.w, p: ctx.D, t: OW, s: -1, side: 3 });
      rooms.forEach((x, j) => { if (x.open && shared(o, rc[j]) > 700) { const s = seg(rc[j], o); s.side = s.o === 'v' ? (s.s > 0 ? 0 : 1) : (s.s > 0 ? 2 : 3); s.porch = true; segs.push(s); } });
      let free = [];
      for (const s of segs) { let iv = [[s.a + 100, s.b - 100]]; for (const d of ops) if (d.o === s.o && Math.abs(d.p - s.p) < 5) iv = iv.flatMap(([a, b]) => d.at + d.len < a || d.at > b ? [[a, b]] : [[a, d.at - 150], [d.at + d.len + 150, b]]); for (const [a, b] of iv) if (b - a >= 600) free.push(Object.assign({}, s, { a, b })); }
      const want = r.k === 'bath' ? ['V'] : r.k === 'stair' ? ['W2', 'V'] : r.k === 'kitchen' ? ['W1', 'W2'] : ['W', 'W1', 'W2'];
      const need = o.w * o.h / 1e6 * C.windowToFloor, big = HAB[r.k] || r.k === 'lounge';
      for (let k = 0; k < 4 && free.length; k++) {
        const w0 = wins[i]; if (k && !big) break;
        if (w0.area >= need && (w0.sides.size > 1 || !free.some(s => !w0.sides.has(s.side) && s.b - s.a >= 1200))) break;
        free.sort((a, b) => (w0.sides.has(a.side) - w0.sides.has(b.side)) || (!!a.porch - !!b.porch) || (b.b - b.a) - (a.b - a.a));
        if (w0.area < need && w0.sides.size > 1) free.sort((a, b) => (b.b - b.a) - (a.b - a.a));
        const s = free.shift(), len = s.b - s.a, type = want.find(t => C.openings[t].w <= len); if (!type) continue;
        const sp = C.openings[type]; let at = (s.a + s.b - sp.w) / 2;
        if (len >= 2 * sp.w + 700 && big) { at = s.a + (len / 2 - sp.w) / 2; free.push(Object.assign({}, s, { a: s.a + len / 2 })); }
        ops.push({ type, o: s.o, at: Math.round(at), len: sp.w, p: s.p, t: s.t, s: s.s, a: -1, b: i, h: sp.h, sill: sp.sill, win: true });
        w0.area += sp.w * sp.h / 1e6; w0.sides.add(s.side);
      }
    });
    return { ops, via, end: arrivalEnd, wins: wins.map(w => ({ area: w.area, sides: w.sides.size })), items: furnish(rooms, rc, zones, ops) };
  }

  /* Furniture sits against walls and keeps clear of door swings. */
  function furnish(rooms, rc, zones, ops) {
    const items = [];
    rooms.forEach((r, i) => {
      const o = rc[i], busy = zones[i].slice();
      const put = (kind, along, deep, opt) => {
        opt = opt || {}; let best = null;
        for (let side = 0; side < 4; side++) {
          const v = side < 2, len = v ? o.h : o.w, dep = v ? o.w : o.h; if (len < along || dep < deep) continue;
          for (const f of [0, 0.5, 1, 0.25, 0.75]) {
            const p = (len - along) * f, m = opt.gap || 0;
            const b = side === 0 ? { x: o.x + m, y: o.y + p, w: deep, h: along } : side === 1 ? { x: o.x + o.w - deep - m, y: o.y + p, w: deep, h: along } : side === 2 ? { x: o.x + p, y: o.y + m, w: along, h: deep } : { x: o.x + p, y: o.y + o.h - deep - m, w: along, h: deep };
            if (busy.some(z => hit(b, z, opt.clear || 0))) continue;
            let sc = opt.mid ? Math.abs(f - 0.5) * 2 : f === 0 || f === 1 ? 0 : 1;
            const wn = ops.some(d => d.win && d.b === i && (d.o === 'v') === v && Math.abs((v ? (side === 0 ? o.x : o.x + o.w) : (side === 2 ? o.y : o.y + o.h)) - (d.s > 0 ? d.p + d.t : d.p)) < 10 && d.at < (v ? b.y : b.x) + along && d.at + d.len > (v ? b.y : b.x));
            if (wn) sc += opt.window || 0;
            for (const z of zones[i]) sc -= Math.min(4000, Math.hypot(b.x + b.w / 2 - z.x - z.w / 2, b.y + b.h / 2 - z.y - z.h / 2)) / 4000;
            if (opt.facing && opt.facing.side === (side ^ 1)) sc -= 3;
            if (!best || sc < best.sc) best = { sc, b, side };
          }
        }
        if (!best) return null; const it = Object.assign({ kind, side: best.side, room: i }, best.b); items.push(it); busy.push(best.b); return it;
      };
      const k = r.k, A = o.w * o.h / 1e6;
      if (k === 'master' || k === 'bed') { put('bed', k === 'master' ? 1800 : 1500, 2000, { mid: 1, window: 0.4 }) || put('bed', 1000, 1950); put('wardrobe', k === 'master' ? 1800 : 1500, 600, { window: 3 }) || put('wardrobe', 1000, 600, { window: 3 }); }
      if (k === 'study') { put('desk', 1400, 650, { window: -1 }); put('wardrobe', 1500, 450, { window: 3 }); }
      if (k === 'living' || k === 'livingDining' || (k === 'lounge' && A > 6)) { const s = put('sofa', A > 11 ? 2100 : 1500, 850, { mid: 1, clear: 50 }); put('tv', 1500, 400, { mid: 1, window: 2, facing: s }); }
      if (k === 'dining' || k === 'livingDining') put('table', 1400, 1500, { gap: k === 'dining' ? 300 : 100, clear: 100 }) || put('table', 1000, 1300, { gap: 50 });
      if (k === 'kitchen') { const c = put('counter', Math.min(2600, Math.max(o.w, o.h) - 50), 600, { window: -2 }) || put('counter', 1500, 600, { window: -1 }); put('fridge', 700, 700, { window: 2 }); }
      if (k === 'bath') { put('wc', 450, 700, { window: -0.5 }); put('basin', 500, 420, { window: 0.5 }) ; put('shower', 850, 850, {}); }
      if (k === 'pooja') put('altar', Math.min(900, Math.min(o.w, o.h)), 350, { mid: 1 });
      if (isPark(k)) { const c = k === 'parking2' ? 2 : 1; for (let j = 0; j < c; j++) items.push({ kind: 'car', side: 2, room: i, x: o.x + o.w * (j + 0.5) / c - C.car.w / 2, y: o.y + Math.min(o.h - C.car.l - 200, (o.h - C.car.l) / 2), w: C.car.w, h: C.car.l }); }
    });
    return items;
  }

  /* ---------- 5. independent check of the finished drawing ---------- */
  function validate(plan) {
    const bad = []; const P = plan.plot, B = plan.building;
    if (B.x < plan.site.build.x - 1 || B.y < plan.site.build.y - 1 || B.x + B.w > plan.site.build.x + plan.site.build.w + 1 || B.y + B.h > plan.site.build.y + plan.site.build.d + 1) bad.push('Building crosses a setback line');
    let stair0 = null;
    plan.floors.forEach((f, fi) => {
      f.rooms.forEach((a, i) => {
        if (a.x < B.x + OW - 1 || a.y < B.y + OW - 1 || a.x + a.w > B.x + B.w - OW + 1 || a.y + a.h > B.y + B.h - OW + 1) bad.push(a.name + ' leaves the building');
        if (a.x < 0 || a.y < 0 || a.x + a.w > P.w || a.y + a.h > P.d) bad.push(a.name + ' crosses the plot boundary');
        for (let j = i + 1; j < f.rooms.length; j++) { const b = f.rooms[j]; if (hit(a, b, -1)) bad.push(a.name + ' overlaps ' + b.name); else if (hit(a, b, PW - 2)) bad.push('Wall too thin between ' + a.name + ' and ' + b.name); }
        const spec = C.rooms[a.k]; if ((isPark(a.k) ? a.w : Math.min(a.w, a.h)) < spec.min - 1 || a.w * a.h / 1e6 < (a.open && a.k !== 'terrace' ? 0 : spec.minArea) - 0.011) bad.push(a.name + ' is below minimum size');
        if (HAB[a.k] && !a.winArea) bad.push(a.name + ' has no window');
        if (a.k === 'stair') { if (!stair0) stair0 = a; else if (Math.abs(a.x - stair0.x) + Math.abs(a.y - stair0.y) + Math.abs(a.w - stair0.w) + Math.abs(a.h - stair0.h) > 4) bad.push('Staircase does not line up between floors'); }
      });
      /* flood through doors only, using the drawn position of each opening */
      const at = (x, y) => f.rooms.findIndex(r => x > r.x && x < r.x + r.w && y > r.y && y < r.y + r.h), link = f.rooms.map(() => []); const start = [];
      f.openings.filter(d => !d.win).forEach(d => {
        const m = d.at + d.len / 2; const pt = q => d.o === 'h' ? at(m, q) : at(q, m); const a = pt(d.p - 60), b = pt(d.p + d.t + 60);
        for (const q of [d.at + 20, d.at + d.len - 20]) { const g = z => d.o === 'h' ? at(q, z) : at(z, q); if (g(d.p - 60) !== a || g(d.p + d.t + 60) !== b) bad.push('A door runs past its wall'); }
        if (a >= 0 && b >= 0) { link[a].push(b); link[b].push(a); } if (d.type === 'D') start.push(a >= 0 && !isPark(f.rooms[a].k) ? a : b);
      });
      if (fi) start.push(f.rooms.findIndex(r => r.k === 'stair')); const seen = new Set(start), q = [...seen];
      while (q.length) for (const j of link[q.pop()] || []) if (!seen.has(j)) { seen.add(j); q.push(j); }
      f.rooms.forEach((r, i) => { if (isPark(r.k)) { if (r.y > B.y + OW + 1) bad.push('Car porch has no road access'); } else if (!seen.has(i)) bad.push(r.name + ' cannot be reached through a door'); });
    });
    return bad;
  }

  /* ---------- whole house for one option ---------- */
  function solve(inp, v, opt) {
    opt = opt || {}; const quick = !!opt.quick, R = rng((inp.seed || 1) * 7919 + v * 101 + 13), site = sitePlan(inp), IWm = Math.floor((site.build.w - 2 * OW) / 10) * 10, IDm = Math.floor((site.build.d - 2 * OW) / 10) * 10;
    if (IWm < 2900 || IDm < 4000) return null;
    const splits = []; if (inp.floors === 1) splits.push(inp.beds); else for (let g = 0; g < inp.beds && g <= 3; g++) splits.push(g); if (!splits.length) splits.push(0);
    const forms = [];
    for (const g of splits) for (const sep of v === 2 ? [true, false] : [false]) {
      const fl = program(inp, v, sep, g), need = Math.max(...fl.map(f => needOf(f))), mn = Math.max(...fl.map(f => needOf(f, 'minA')));
      if (mn * 1.05 > IWm * IDm / 1e6) continue;
      forms.push({ fl, need, sc: need + (inp.floors > 1 && g === 0 && inp.beds > 1 ? 5 : 0) + (v === 2 && !sep ? 8 : 0) + (g === 3 ? 4 : 0) });
    }
    forms.sort((a, b) => a.sc - b.sc);
    const maxA = IWm * IDm / 1e6; let best = null; const t0 = Date.now(), late = ms => typeof opt.fast === 'number' && Date.now() - t0 > ms * opt.fast;
    for (const fm of forms.slice(0, quick ? 2 : 3)) {
      let lastA = 0, builds = 0;
      for (const sc of [1.09, 1.18, 1.3, 1.5, 9]) {
        const A = Math.min(maxA, fm.need * sc); if (A <= lastA * 1.02) break; lastA = A;
        const ws = [...new Set([IWm, IWm * 0.88, IWm * 0.76, Math.sqrt(A) * 1000, Math.sqrt(A) * 860, Math.sqrt(A) * 1160].map(w => w >= IWm ? IWm : Math.min(IWm, Math.round(Math.max(3000, w) / 50) * 50)))];
        let c = [];
        for (const W of ws) {
          const D = Math.min(IDm, Math.round(A * 1e6 / W / 50) * 50); if (D * W < A * 1e6 * 0.96 || D < 3500 || Math.max(W / D, D / W) > 2.9) continue;
          for (let p = 0; p < 2; p++) {
            const rooms = fm.fl[0].concat(p ? [mk('passage', v)] : []); const ctx = context(inp, site, W, D, 0); ctx.v = v;
            const s = anneal(rooms, ctx, quick ? 4000 : 8000, R); c.push(Object.assign(s, { rooms, ctx, W, D }));
          }
        }
        c.sort((a, b) => a.e - b.e); c = c.slice(0, quick ? 3 : 5);
        for (const g of c) {
          if (g.hard > 0.001 && g.hard > 2.5) continue;
          const s2 = anneal(g.rooms, g.ctx, quick ? 8000 : 24000, R, g.tree); if (s2.e < g.e) Object.assign(g, s2);
          if (g.hard > 0.001 || ++builds > 9 || (best && late(2600)) || late(9000)) continue;
          const plan = build(inp, v, site, g, fm.fl, R, quick); if (!plan) continue;
          if (!best || plan.rank < best.rank) best = plan; if (quick) return best;
        }
        if (best) break;
      }
      if (best && best.form !== fm) { best.form = fm; break; }
    }
    if (best) delete best.form;
    /* tiny one-bedroom homes: let the only bathroom open off the bedroom */
    if (!best && inp.floors === 1 && inp.beds === 1 && inp.baths === 1 && !inp.ensuite) return solve(Object.assign({}, inp, { ensuite: true }), v, opt);
    return best;
  }
  function context(inp, site, W, D, f) {
    const m = C.minOpenForWindow, by = site.build.y, sp = site.build.w - W - 2 * OW, bx = site.build.x + (site.set.left < m && sp < 2 * m ? 0 : sp / 2);
    return { W, D, f, bx, by, facing: inp.facing, vastu: inp.vastu, sides: [bx >= m, inp.width - bx - W - 2 * OW >= m, by >= m, inp.depth - by - D - 2 * OW >= m] };
  }
  function build(inp, v, site, g, prog, R, quick) {
    const d0 = detail(g.rooms, g.rects, g.ctx, inp); if (!d0) return null;
    const fl = [{ rooms: g.rooms, rects: g.rects, d: d0, ctx: g.ctx }]; let rank = g.e; const wet = rs => rs.rooms.map((r, i) => r.k === 'bath' || r.k === 'kitchen' ? rs.rects[i] : null).filter(Boolean); let below = wet(fl[0]);
    for (let f = 1; f < inp.floors; f++) {
      const ctx = context(inp, site, g.W, g.D, f); ctx.end = d0.end; ctx.below = below; const base = prog[f], spare = g.W * g.D / 1e6 / 1.09 - needOf(base); const tries = [];
      for (const nT of spare < 2.5 ? [0, 1] : spare < 14 ? [1, 0, 2] : [1, 2]) for (let p = 0; p < 2; p++) {
        const rooms = base.slice(); for (let i = 0; i < nT; i++) rooms.push(mk('terrace', v, { t: Math.max(2.5, spare / nT) })); if (p) rooms.push(mk('passage', v));
        const st = upperStart(g.tree, g.rooms, rooms, R, g.rects, g.W, g.D); if (!st) continue; tries.push(Object.assign(anneal(rooms, ctx, quick ? 9000 : 16000, R, st, true), { rooms }));
      }
      tries.sort((a, b) => a.e - b.e); let ok = null;
      for (const t of tries.slice(0, 4)) { if (t.hard > 2.5) continue; const s2 = anneal(t.rooms, ctx, quick ? 14000 : 30000, R, t.tree, true); if (s2.e < t.e) Object.assign(t, s2); if (t.hard > 0.001) continue; const d = detail(t.rooms, t.rects, ctx, inp); if (d) { ok = { rooms: t.rooms, rects: t.rects, d, ctx }; rank += t.e; break; } }
      if (!ok) return null; fl.push(ok); below = below.concat(wet(ok));
    }
    const plan = finish(inp, v, site, g, fl); /* each option has its own idea of best */
    plan.rank = rank + (100 - plan.scores.total) * 0.12 + (v === 0 ? plan.area.chargeable * 0.12 : v === 1 ? (1 - plan.scores.efficiency) * 70 : 0); plan.problems = validate(plan); return plan.problems.length ? null : plan;
  }

  function finish(inp, v, site, g, fl) {
    const bx = g.ctx.bx + OW, by = g.ctx.by + OW, B = { x: g.ctx.bx, y: g.ctx.by, w: g.W + 2 * OW, h: g.D + 2 * OW }; let covered = 0, park = 0, terr = 0, usable = 0;
    const floors = fl.map((f, fi) => {
      let openA = 0;
      const rooms = f.rooms.map((r, i) => {
        const o = f.rects[i], A = o.w * o.h / 1e6;
        if (r.open) { const e = (o.x < 5 ? OW : 0) + (o.x + o.w > g.W - 5 ? OW : 0), h = (o.y < 5 ? OW : 0) + (o.y + o.h > g.D - 5 ? OW : 0), a = (o.w + e) * (o.h + h) / 1e6; openA += a; if (r.k === 'terrace') terr += a; else park += a; }
        else if (r.k !== 'passage' && r.k !== 'stair') usable += A;
        const nm = r.k === 'terrace' ? (A < 6.5 ? 'Balcony' : 'Open terrace') : r.name;
        return { k: r.k, name: nm, x: o.x + bx, y: o.y + by, w: o.w, h: o.h, area: A, open: r.open, via: f.d.via[i], winArea: f.d.wins[i].area, winSides: f.d.wins[i].sides, bind: r.bind };
      });
      covered += B.w * B.h / 1e6 - openA;
      return {
        name: ['Ground floor', 'First floor', 'Second floor'][fi], rooms, stairEnd: g.rooms.some(r => r.k === 'stair') ? fl[0].d.end : null,
        openings: f.d.ops.map(d => Object.assign({}, d, { at: d.at + (d.o === 'h' ? bx : by), p: d.p + (d.o === 'h' ? by : bx) })),
        items: f.d.items.map(t => Object.assign({}, t, { x: t.x + bx, y: t.y + by }))
      };
    });
    const chargeable = covered + park * C.openAreaFactor.parking + terr * C.openAreaFactor.terrace;
    const plan = { option: v, plot: { w: inp.width, d: inp.depth, facing: inp.facing }, site, building: B, floors, input: inp, area: { builtUp: covered, parking: park, terrace: terr, usable, chargeable, footprint: B.w * B.h / 1e6 } };
    plan.scores = score(plan, fl, inp); return plan;
  }
  function price(plan, rate) { return Math.round(plan.area.chargeable * SQFT * rate / 1000) * 1000; }
  /* Quantities measured from the finished plan, then priced. */
  function takeoff(plan) {
    const q = { bricks: 0, floor: 0, wallTile: 0, doors: 0, mains: 0, windows: 0, paint: 0, baths: 0, kitchens: 0, proof: 0, one: 1 }, H = (C.floorHeight - C.slab) / 1000, B = plan.building, per = 2 * (B.w + B.h) / 1000; let vol = 0;
    plan.floors.forEach(f => {
      let rooms = 0, open = 0; f.rooms.forEach(r => {
        const A = r.w * r.h / 1e6, p = 2 * (r.w + r.h) / 1000;
        if (r.open) { const e = (r.x < B.x + OW + 5) + (r.x + r.w > B.x + B.w - OW - 5), k = (r.y < B.y + OW + 5) + (r.y + r.h > B.y + B.h - OW - 5); open += (r.w + e * OW) * (r.h + k * OW) / 1e6; if (r.k === 'terrace') { q.proof += A; q.floor += A; vol += p * 0.5 * 0.95 * C.walls.parapet / 1000; } return; }
        rooms += A; q.floor += A; if (r.k === 'bath') { q.baths++; q.wallTile += p * 2.1; q.proof += A; q.paint += A + p * (H - 2.1); } else { q.paint += A + p * H; if (r.k === 'kitchen') { q.kitchens++; q.wallTile += Math.max(r.w, r.h) / 1000 * 0.6; } }
      });
      vol += Math.max(0, B.w * B.h / 1e6 - rooms - open) * H; f.openings.forEach(d => { vol -= d.len * d.h * d.t / 1e9; if (d.win) q.windows += d.len * d.h / 1e6; else if (d.type === 'D') q.mains += 1; else if (d.type !== 'O') q.doors += 1; });
    });
    vol = vol * (1 - C.frameInWalls) + per * 0.8 * 0.12; q.proof += B.w * B.h / 1e6; q.paint += per * plan.floors.length * C.floorHeight / 1000; q.bricks = vol * C.bricksPerCuM; q.brickwork = vol; return q;
  }
  function breakup(plan, rate, own) {
    const total = price(plan, rate), q = takeoff(plan), sq = plan.area.chargeable * SQFT; own = own || {};
    const rows = C.materials.map(m => { const per = Array.isArray(m.perSqft) ? m.perSqft[plan.floors.length > 1 ? 1 : 0] : m.perSqft, qty = m.from ? q[m.from] : sq * per, p = own[m.id] > 0 ? own[m.id] : m.price[plan.option]; return { id: m.id, name: m.name, unit: m.unit, qty, price: p, cost: Math.round(qty * p) }; });
    const mat = rows.reduce((s, r) => s + r.cost, 0); return { total, rows, materials: mat, rest: total - mat, stages: C.stages.map(([n, s]) => ({ name: n, share: s, cost: Math.round(total * s) })), q };
  }
  /* What a per sq ft rate leaves out, as low and high amounts, and the usual spread of the building cost itself. */
  function extras(plan, rate) {
    const total = price(plan, rate), ft = 2 * (plan.plot.w + plan.plot.d) / 304.8, r3 = v => Math.round(v / 1000) * 1000, st = plan.floors.length > 1 ? plan.floors[plan.floors.length - 1].rooms.find(r => r.k === 'stair') : null, stair = st ? (st.w + 2 * OW) * (st.h + 2 * OW) / 1e6 * SQFT * rate : 0;
    const rows = C.extras.map(x => { const k = x.per === 'wallft' ? ft : x.per === 'total' ? total : x.per === 'stair' ? stair : 1; return { name: x.name, maybe: !!x.maybe, low: r3(x.range[0] * k), high: r3(x.range[1] * k) }; }).filter(x => x.high > 0), sum = k => rows.reduce((s, x) => s + (x.maybe ? 0 : x[k]), 0), rr = C.rateRange[plan.option];
    return { rows, low: sum('low'), high: sum('high'), allLow: total + sum('low'), allHigh: total + sum('high'), usual: [price(plan, rr[0]), price(plan, rr[1])] };
  }
  /* Rough room blocks for the live preview: areas only, not a layout. */
  function blocks(inp) {
    const site = sitePlan(inp), b = site.build, fl = program(inp, 1, false, inp.floors === 1 ? inp.beds : Math.min(1, inp.beds - 1));
    return fl.map(rs => {
      const list = rs.filter(r => r.k !== 'terrace').map(r => ({ k: r.k, name: r.name, a: r.t * 1e6 * 1.12 })).sort((x, y) => y.a - x.a), sum = list.reduce((s, r) => s + r.a, 0), k = Math.min(1, sum / (b.w * b.d)), W = b.w * Math.max(0.72, Math.min(1, Math.sqrt(k) * 1.15)), D = Math.min(b.d, sum / W), sc = W * D / sum; list.forEach(r => { r.a *= sc; });
      const out = []; let x = b.x + (b.w - W) / 2, y = b.y, w = W, d = D, row = [];
      const worst = (R, L) => { const s = R.reduce((t, r) => t + r.a, 0); return Math.max(...R.map(r => Math.max(L * L * r.a / (s * s), s * s / (L * L * r.a)))); };
      const lay = R => { const s = R.reduce((t, r) => t + r.a, 0); if (w <= d) { const h = s / w; let p = x; R.forEach(r => { const v = r.a / h; out.push(Object.assign(r, { x: p, y, w: v, h })); p += v; }); y += h; d -= h; } else { const v = s / d; let p = y; R.forEach(r => { const h = r.a / v; out.push(Object.assign(r, { x, y: p, w: v, h })); p += h; }); x += v; w -= v; } };
      for (const r of list) { const L = Math.min(w, d); if (row.length && worst(row.concat(r), L) > worst(row, L)) { lay(row); row = [r]; } else row.push(r); } if (row.length) lay(row); return { rooms: out, over: sum / (b.w * b.d) };
    });
  }
  function score(plan, fl, inp) {
    const cl = x => Math.max(0, Math.min(100, Math.round(x))), eff = plan.area.usable / plan.area.builtUp;
    const minA = fl.reduce((s, f) => s + f.rooms.reduce((t, r) => t + (r.k === 'terrace' || r.k === 'passage' ? 0 : r.minA * (r.open ? C.openAreaFactor.parking : 1)), 0), 0);
    let vs = 0, vn = 0, ps = 0, pn = 0, ws = 0, wn = 0, below = [];
    const P = { passage: 1, lounge: 0.9, dining: 0.7, livingDining: 0.6, living: 0.55 };
    plan.floors.forEach((f, fi) => f.rooms.forEach((r, i) => {
      const from = r.via >= 0 ? f.rooms[r.via].k : 'living';
      if (HAB[r.k]) { vn++; vs += 0.7 * Math.min(1, r.winArea / r.area / 0.14) + (r.winSides > 1 ? 0.3 : 0.05); } if (r.k === 'bath') { vn += 0.5; vs += r.winArea ? 0.5 : 0; }
      if (SLEEP[r.k]) { pn++; let s = P[from] || 0.5; if (fi === 0 && r.y < plan.building.y + OW + 5) s -= 0.1; ps += s; }
      if (r.k === 'bath') { pn++; ps += r.bind != null ? 1 : P[from] || 0.5; }
      if (C.vastu[r.k]) { wn++; ws += vastuFit(r.k, fl[fi].rects[i], fl[fi].ctx); }
    }));
    const s = { area: cl((eff - 0.45) / 0.35 * 100), cost: cl(100 * minA * 1.3 * C.rates[0] / (plan.area.chargeable * C.rates[plan.option])), ventilation: cl(100 * vs / vn), privacy: cl(100 * ps / Math.max(1, pn)) };
    const w = C.scoreWeights; s.total = cl(s.area * w.area + s.cost * w.cost + s.ventilation * w.ventilation + s.privacy * w.privacy); s.efficiency = eff; s.vastu = cl(100 * ws / Math.max(1, wn)); return s;
  }

  /* ---------- does it fit? what would help? ---------- */
  /* Smallest area one floor must hold, walls included, with the best bedroom split. */
  function tightest(inp) {
    let best = 1e9; const top = inp.floors === 1 ? inp.beds : Math.min(3, inp.beds - 1);
    for (let g = inp.floors === 1 ? inp.beds : 0; g <= top || g === 0; g++) best = Math.min(best, Math.max(...program(inp, 0, false, g).map(f => needOf(f, 'minA'))));
    return best * 1.2;
  }
  /* Tries nearby briefs, smallest change first, and keeps the ones that really solve. */
  function advise(inp, test, max, cheaper) {
    const list = [], park = ['none', 'bike', 'car1', 'car2'], pi = park.indexOf(inp.parking);
    for (let f = 1; f <= 3; f++) for (let b = Math.max(1, inp.beds - 4); b <= inp.beds; b++) for (let t = Math.max(1, inp.baths - 4); t <= inp.baths; t++) for (const p of pi === 3 ? [3, 2, 0] : pi === 2 ? [2, 0] : [pi]) for (const po of inp.pooja ? [true, false] : [false]) {
      if (f > inp.floors && cheaper) continue; if (f > 1 && b < 1 || b < f - 1 || t > b + 1) continue;
      const words = [];
      if (f !== inp.floors) words.push(f > inp.floors ? 'build ' + f + ' floors' : 'build ' + (f === 1 ? 'one floor' : f + ' floors'));
      if (b !== inp.beds) words.push(b + (b === 1 ? ' bedroom' : ' bedrooms')); if (t !== inp.baths) words.push(t + (t === 1 ? ' bathroom' : ' bathrooms'));
      if (p !== pi) words.push(p === 2 ? 'park one car' : 'no car porch'); if (po !== inp.pooja) words.push('no pooja room');
      if (!words.length) continue;
      const w = Math.abs(f - inp.floors) * 1.2 + (inp.beds - b) * 1.5 + (inp.baths - t) * 0.6 + (p !== pi ? (p === 2 ? 0.7 : 1.1) : 0) + (po !== inp.pooja ? 0.9 : 0) + words.length * 0.4;
      list.push({ w, words, patch: { floors: f, beds: b, baths: t, parking: park[p], pooja: po } });
    }
    const s0 = sitePlan(inp), room = (s0.build.w - 2 * OW) * (s0.build.d - 2 * OW) / 1e6, out = []; let tries = 0;
    list.sort((a, b) => a.w - b.w);
    { const k = list.findIndex(c => c.patch.floors === 1 && c.patch.beds === Math.max(1, inp.beds - 4) && c.patch.baths === Math.max(1, inp.baths - 4) && !/car/.test(c.patch.parking) && !c.patch.pooja); if (k >= 0) list.push(list.splice(k, 1)[0]); } /* smallest brief is the last resort */
    for (const c of list) {
      const q = Object.assign({}, inp, c.patch); if (tightest(q) > room) continue;
      if (cheaper && program(q, 0, false, q.floors === 1 ? q.beds : Math.min(1, q.beds - 1)).reduce((s, f) => s + needOf(f, 'minA'), 0) * 1.2 * SQFT * C.rates[0] > cheaper) continue;
      if (out.some(o => o.sig.every(x => c.words.includes(x)))) continue;
      if (++tries > 9 && (out.length || c !== list[list.length - 1])) continue; const s = solve(q, 0, { quick: true }); if (!s || !test(s)) continue;
      const l = c.words.join(', '); out.push({ label: l[0].toUpperCase() + l.slice(1), sig: c.words, patch: c.patch, cost: price(s, C.rates[0]) }); if (out.length >= max) break;
    }
    return out;
  }
  /* One of the three options. The page runs these side by side in workers. */
  function option(inp, v) {
    /* in the browser, stop refining a good plan after a few seconds */
    const fast = inp.fast ? { fast: 1 } : {}, t0 = Date.now(); let p = solve(inp, v, fast);
    if (v === 1 && !(inp.fast && p && Date.now() - t0 > 3000)) { const q = solve(Object.assign({}, inp, { seed: (inp.seed || 1) + 900 }), 1, fast); if (q && (!p || q.rank < p.rank)) p = q; }
    if (!p && v === 2) { p = solve(inp, 1); if (p) { p.option = 2; p.tight = true; p.scores = Object.assign({}, p.scores); } }
    if (!p && v < 2) p = solve(Object.assign({}, inp, { seed: (inp.seed || 1) + 500 }), v, { quick: true });
    if (p) p.input = inp;
    return p;
  }
  function review(inp, plans) {
    const site = sitePlan(inp), issues = [], b0 = plans.findIndex(p => p.option === 0), s1 = plans.findIndex(p => p.option === 1);
    /* the smaller of these two is always the Budget plan */
    if (b0 >= 0 && s1 >= 0 && plans[s1].area.chargeable < plans[b0].area.chargeable) { const a = plans[b0], b = plans[s1]; plans[b0] = b; plans[s1] = a; }
    plans.forEach((p, i) => { p.option = plans.length === 3 ? i : p.option; });

    if (!plans.length) {
      const b = site.build; issues.push({ kind: 'fit', perFloor: Math.max(0, b.w) * Math.max(0, b.d) / 1e6, needed: tightest(inp) + 2 * OW * (b.w + b.d) / 1e6, width: b.w, depth: b.d, fixes: b.w < 3400 || b.d < 4500 ? [] : advise(inp, () => true, 3) });
    } else {
      const low = Math.min(...plans.map(p => price(p, C.rates[p.option])));
      if (inp.budget && low > inp.budget) issues.push({ kind: 'budget', lowest: low, fixes: advise(inp, s => price(s, C.rates[0]) <= inp.budget, 3, inp.budget) });
    }
    return issues;
  }
  function generate(inp) { const plans = [0, 1, 2].map(v => option(inp, v)).filter(Boolean); return { input: inp, plans, issues: review(inp, plans) }; }
  root.PlanEngine = { generate, option, review, breakup, extras, takeoff, blocks, solve, validate, price, sitePlan, zone, arrival, SQFT };
})(typeof self !== 'undefined' ? self : globalThis);
