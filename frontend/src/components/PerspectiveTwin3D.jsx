import { useEffect, useMemo, useRef, useState } from "react";

/**
 * 3D Perspective Digital Twin Renderer (HTML5 Canvas 2D Software Engine)
 *
 * Exact graphics algorithms implemented:
 *   1. Pinhole Camera Perspective Projection (buildCameraBasis -> toCamSpace -> projectCamPoint)
 *   2. Sutherland–Hodgman Near-Plane Polygon & Line Clipping (clipPolyNear, clipLineNear)
 *   3. Painter's Algorithm Back-to-Front Depth Sorting (buildings, trees, lights, vehicles, signs)
 *   4. Adaptive Linear & Shortest-Angle Frame Interpolation (60 FPS requestAnimationFrame loop)
 */

const HMM_BEAM_COLORS = {
  EXCELLENT: "#22c55e",
  GOOD: "#3b82f6",
  DEGRADING: "#f59e0b",
  CRITICAL: "#ef4444",
};

const ROAD_ACCENT = {
  gridlock: "#ef4444",
  heavy: "#ef4444",
  moderate: "#f59e0b",
  light: "#38bdf8",
  free: "#334155",
};

const TLS_COLORS = {
  green: "#22c55e",
  yellow: "#f59e0b",
  red: "#ef4444",
};

const PARKED_CAR_PALETTES = [
  { top: "#cbd5e1", side: "#64748b", front: "#94a3b8" },
  { top: "#60a5fa", side: "#1d4ed8", front: "#2563eb" },
  { top: "#f87171", side: "#991b1b", front: "#dc2626" },
  { top: "#34d399", side: "#047857", front: "#059669" },
  { top: "#fbbf24", side: "#b45309", front: "#d97706" },
  { top: "#e2e8f0", side: "#94a3b8", front: "#cbd5e1" },
  { top: "#a78bfa", side: "#5b21b6", front: "#7c3aed" },
];

// Deterministic hash [0, 1) so trees, windows & parked cars stay stable across renders
function hash01(seed) {
  const x = Math.sin(seed * 127.1 + 311.7) * 43758.5453123;
  return x - Math.floor(x);
}

function pointToSegDist(px, py, x1, y1, x2, y2) {
  const dx = x2 - x1;
  const dy = y2 - y1;
  const lenSq = dx * dx + dy * dy;
  if (lenSq < 1e-6) return Math.hypot(px - x1, py - y1);
  const t = Math.max(0, Math.min(1, ((px - x1) * dx + (py - y1) * dy) / lenSq));
  return Math.hypot(px - (x1 + t * dx), py - (y1 + t * dy));
}

function getBuildingBounds(shape) {
  let minX = Infinity;
  let maxX = -Infinity;
  let minY = Infinity;
  let maxY = -Infinity;
  for (const [x, y] of shape) {
    if (x < minX) minX = x;
    if (x > maxX) maxX = x;
    if (y < minY) minY = y;
    if (y > maxY) maxY = y;
  }
  return { minX, maxX, minY, maxY, w: maxX - minX, h: maxY - minY };
}

function isClearOfRoads(px, py, margin, edges) {
  for (const edge of edges) {
    const shape = edge.shape;
    if (!shape || shape.length < 2) continue;
    const hw = Math.max(3.6, edge.width ?? (edge.lanes ? edge.lanes * 3.2 : 3.6)) * 0.5;
    for (let i = 0; i < shape.length - 1; i++) {
      const d = pointToSegDist(px, py, shape[i][0], shape[i][1], shape[i + 1][0], shape[i + 1][1]);
      if (d < hw + margin) return false;
    }
  }
  return true;
}

function isInsideBuilding(px, py, pad, solidBldgs) {
  for (const bb of solidBldgs) {
    if (px >= bb.minX - pad && px <= bb.maxX + pad && py >= bb.minY - pad && py <= bb.maxY + pad) {
      return true;
    }
  }
  return false;
}

function buildCityProps(network) {
  const edges = network?.edges ?? [];
  const buildings = network?.buildings ?? [];
  const solidBldgs = [];
  const parks = [];
  for (const b of buildings) {
    if (!b.shape || b.shape.length < 3) continue;
    const bb = getBuildingBounds(b.shape);
    if (b.kind === "park") parks.push({ ...b, bb });
    else solidBldgs.push(bb);
  }

  const trees = [];
  const streetlights = [];
  const parkingLots = [];

  // 1. Place parking plazas inside urban park corners & safe block aprons
  const tryAddLot = (cx, cy, angleDeg, stalls = 5, seed = 1) => {
    const lotW = stalls * 3.3 + 3.0;
    const lotD = 15.0;
    const corners = [
      localToWorld(cx, cy, angleDeg, -lotW / 2, -lotD / 2, 0),
      localToWorld(cx, cy, angleDeg, lotW / 2, -lotD / 2, 0),
      localToWorld(cx, cy, angleDeg, lotW / 2, lotD / 2, 0),
      localToWorld(cx, cy, angleDeg, -lotW / 2, lotD / 2, 0),
    ];
    for (const [qx, qy] of corners) {
      if (!isClearOfRoads(qx, qy, 3.0, edges) || isInsideBuilding(qx, qy, 2.0, solidBldgs)) {
        return false;
      }
    }
    if (!isClearOfRoads(cx, cy, 4.0, edges) || isInsideBuilding(cx, cy, 2.0, solidBldgs)) {
      return false;
    }
    // Prevent overlapping existing lots
    for (const existing of parkingLots) {
      if (Math.hypot(cx - existing.cx, cy - existing.cy) < 28) return false;
    }

    const staticCars = [];
    for (let s = 0; s < stalls; s++) {
      // Reserve stall #1 (and #3 when stalls >= 5) for live animated parking car
      if (s === 1 || (stalls >= 5 && s === 4)) continue;
      if (hash01(seed * 17 + s * 3.1) > 0.2) {
        const lx = -lotW / 2 + 1.5 + (s + 0.5) * 3.3;
        const palIdx = Math.floor(hash01(seed * 31 + s * 7.3) * PARKED_CAR_PALETTES.length);
        staticCars.push({
          lx,
          ly: -4.1,
          yawOffset: hash01(seed * 11 + s) > 0.5 ? 0 : 180,
          isSuv: hash01(seed * 23 + s) > 0.72,
          palette: PARKED_CAR_PALETTES[palIdx],
        });
      }
    }
    parkingLots.push({
      id: `lot-${parkingLots.length}`,
      cx,
      cy,
      angleDeg,
      lotW,
      lotD,
      stalls,
      seed,
      staticCars,
      animStallIdx: 1,
      animPalette: PARKED_CAR_PALETTES[seed % PARKED_CAR_PALETTES.length],
    });
    return true;
  };

  parks.forEach((park, pIdx) => {
    const { minX, maxX, minY, maxY, w, h } = park.bb;
    if (w > 60 && h > 50) {
      tryAddLot(minX + 22, minY + 18, 0, 5, pIdx * 10 + 1);
      tryAddLot(maxX - 24, maxY - 18, 180, 5, pIdx * 10 + 2);
    }
    // Lush park grove (avoid parking lots and central gazebo)
    const pCx = (minX + maxX) * 0.5;
    const pCy = (minY + maxY) * 0.5;
    for (let i = 0; i < 16; i++) {
      const tx = minX + 12 + hash01(pIdx * 53 + i * 2.7) * Math.max(10, w - 24);
      const ty = minY + 12 + hash01(pIdx * 97 + i * 4.3) * Math.max(10, h - 24);
      if (Math.hypot(tx - pCx, ty - pCy) < 14) continue;
      const nearLot = parkingLots.some((lot) => Math.hypot(tx - lot.cx, ty - lot.cy) < 20);
      if (nearLot) continue;
      trees.push({
        x: tx,
        y: ty,
        height: 5.5 + hash01(pIdx * 41 + i) * 3.8,
        radius: 2.3 + hash01(pIdx * 19 + i) * 1.4,
        shade: Math.floor(hash01(pIdx * 29 + i) * 3),
      });
    }
  });

  // Also add extra roadside parking plazas between blocks where wide space exists
  for (let i = 0; i < solidBldgs.length; i += 5) {
    const bb = solidBldgs[i];
    // Try apron along south/north/east/west sides (only added if clear of roads & buildings)
    tryAddLot((bb.minX + bb.maxX) * 0.5, bb.minY - 10.5, 0, 4, 100 + i);
  }

  // 2. Roadside trees & streetlamp poles along every edge segment
  let seed = 1;
  for (const edge of edges) {
    const shape = edge.shape;
    if (!shape || shape.length < 2) continue;
    const totalW = Math.max(3.6, edge.width ?? (edge.lanes ? edge.lanes * 3.2 : 3.6));
    const halfW = totalW * 0.5;

    for (let i = 0; i < shape.length - 1; i++) {
      const [x1, y1] = shape[i];
      const [x2, y2] = shape[i + 1];
      const dx = x2 - x1;
      const dy = y2 - y1;
      const len = Math.hypot(dx, dy);
      if (len < 34) continue;
      const ux = dx / len;
      const uy = dy / len;
      const nx = -uy;
      const ny = dx / len;

      // Trees every 32 m on both sidewalks (kept 15 m away from intersections)
      for (let d = 16; d < len - 15; d += 32) {
        const bx = x1 + ux * d;
        const by = y1 + uy * d;
        for (const side of [-1, 1]) {
          seed += 1;
          const off = halfW + 4.3;
          const tx = bx + nx * side * off;
          const ty = by + ny * side * off;
          if (
            isClearOfRoads(tx, ty, 3.0, edges) &&
            !isInsideBuilding(tx, ty, 1.5, solidBldgs) &&
            !parkingLots.some((lot) => Math.hypot(tx - lot.cx, ty - lot.cy) < 16)
          ) {
            trees.push({
              x: tx,
              y: ty,
              height: 4.8 + hash01(seed * 3.3) * 3.0,
              radius: 1.9 + hash01(seed * 5.7) * 1.1,
              shade: seed % 3,
            });
          }
        }
      }

      // Alternating streetlights every 48 m along the road curb
      let toggle = 0;
      for (let d = 22; d < len - 18; d += 48) {
        const side = toggle % 2 === 0 ? 1 : -1;
        toggle += 1;
        const lx = x1 + ux * d + nx * side * (halfW + 1.45);
        const ly = y1 + uy * d + ny * side * (halfW + 1.45);
        if (isClearOfRoads(lx, ly, 0.8, edges)) {
          streetlights.push({
            x: lx,
            y: ly,
            armX: -nx * side * 1.35,
            armY: -ny * side * 1.35,
          });
        }
      }
    }
  }

  return { trees, streetlights, parkingLots, parks };
}

// ─── Pinhole Camera Projection & Sutherland-Hodgman Clipping ─────────────────

function shortestAngleDiff(a, b) {
  return ((b - a + 540) % 360) - 180;
}

function buildCameraBasis(camX, camY, camZ, targetX, targetY, targetZ) {
  let fx = targetX - camX;
  let fy = targetY - camY;
  let fz = targetZ - camZ;
  const fLen = Math.hypot(fx, fy, fz) || 1;
  fx /= fLen;
  fy /= fLen;
  fz /= fLen;

  let rx = fy;
  let ry = -fx;
  let rz = 0;
  const rLen = Math.hypot(rx, ry, rz) || 1;
  rx /= rLen;
  ry /= rLen;
  rz /= rLen;

  const ux = ry * fz - rz * fy;
  const uy = rz * fx - rx * fz;
  const uz = rx * fy - ry * fx;

  return { camX, camY, camZ, fx, fy, fz, rx, ry, rz, ux, uy, uz };
}

function toCamSpace(cam, wx, wy, wz) {
  const dx = wx - cam.camX;
  const dy = wy - cam.camY;
  const dz = wz - cam.camZ;
  return {
    x: dx * cam.rx + dy * cam.ry + dz * cam.rz,
    y: dx * cam.ux + dy * cam.uy + dz * cam.uz,
    z: dx * cam.fx + dy * cam.fy + dz * cam.fz,
  };
}

function projectCamPoint(p, width, height, focal) {
  const z = Math.max(p.z, 0.5);
  return {
    x: width * 0.5 + (p.x / z) * focal,
    y: height * 0.52 - (p.y / z) * focal,
    z: p.z,
  };
}

function clipPolyNear(pts, nearZ = 0.9) {
  if (!pts.length) return [];
  const out = [];
  for (let i = 0; i < pts.length; i++) {
    const cur = pts[i];
    const nxt = pts[(i + 1) % pts.length];
    const curIn = cur.z >= nearZ;
    const nxtIn = nxt.z >= nearZ;
    if (curIn) out.push(cur);
    if (curIn !== nxtIn) {
      const t = (nearZ - cur.z) / (nxt.z - cur.z || 1e-6);
      out.push({
        x: cur.x + t * (nxt.x - cur.x),
        y: cur.y + t * (nxt.y - cur.y),
        z: nearZ,
      });
    }
  }
  return out;
}

function clipLineNear(p0, p1, nearZ = 0.9) {
  const in0 = p0.z >= nearZ;
  const in1 = p1.z >= nearZ;
  if (!in0 && !in1) return null;
  if (in0 && in1) return [p0, p1];
  const t = (nearZ - p0.z) / (p1.z - p0.z || 1e-6);
  const mid = {
    x: p0.x + t * (p1.x - p0.x),
    y: p0.y + t * (p1.y - p0.y),
    z: nearZ,
  };
  return in0 ? [p0, mid] : [mid, p1];
}

function fillWorldPoly(ctx, cam, worldPts, fillStyle, strokeStyle, lineWidth, W, H, focal) {
  const camPts = clipPolyNear(worldPts.map(([x, y, z]) => toCamSpace(cam, x, y, z)));
  if (camPts.length < 3) return;
  const scr = camPts.map((p) => projectCamPoint(p, W, H, focal));
  ctx.beginPath();
  ctx.moveTo(scr[0].x, scr[0].y);
  for (let i = 1; i < scr.length; i++) ctx.lineTo(scr[i].x, scr[i].y);
  ctx.closePath();
  if (fillStyle) {
    ctx.fillStyle = fillStyle;
    ctx.fill();
  }
  if (strokeStyle) {
    ctx.strokeStyle = strokeStyle;
    ctx.lineWidth = lineWidth ?? 1;
    ctx.stroke();
  }
}

function drawWorldLine(ctx, cam, pA, pB, color, width, dash, W, H, focal) {
  const clipped = clipLineNear(
    toCamSpace(cam, pA[0], pA[1], pA[2]),
    toCamSpace(cam, pB[0], pB[1], pB[2])
  );
  if (!clipped) return;
  const s0 = projectCamPoint(clipped[0], W, H, focal);
  const s1 = projectCamPoint(clipped[1], W, H, focal);
  ctx.save();
  ctx.beginPath();
  if (dash) ctx.setLineDash(dash);
  ctx.moveTo(s0.x, s0.y);
  ctx.lineTo(s1.x, s1.y);
  ctx.strokeStyle = color;
  ctx.lineWidth = width;
  ctx.stroke();
  ctx.restore();
}

// Local space -> world space (SUMO angle: 0=+Y North, 90=+X East)
function localToWorld(vx, vy, angleDeg, lx, ly, lz) {
  const rad = (angleDeg * Math.PI) / 180;
  const sinA = Math.sin(rad);
  const cosA = Math.cos(rad);
  return [vx + lx * cosA + ly * sinA, vy - lx * sinA + ly * cosA, lz];
}

// ─── 3D Architectural Buildings, Trees, Parking, Streetlights & Signals ──────

function draw3DBuilding(ctx, cam, building, isLight, W, H, focal) {
  const shape = building.shape;
  if (!shape || shape.length < 3) return;
  const h = Math.max(4, building.height ?? 14);
  const roofFill = isLight ? "#f8fafc" : "#1e293b";
  const wallA = isLight ? "#e2e8f0" : "#0f172a";
  const wallB = isLight ? "#cbd5e1" : "#162236";
  const edgeStroke = isLight ? "rgba(100, 116, 139, 0.45)" : "rgba(71, 85, 105, 0.55)";
  const winColor = isLight ? "rgba(56, 189, 248, 0.28)" : "rgba(253, 224, 71, 0.22)";

  const walls = [];
  for (let i = 0; i < shape.length; i++) {
    const [x1, y1] = shape[i];
    const [x2, y2] = shape[(i + 1) % shape.length];
    const midCam = toCamSpace(cam, (x1 + x2) * 0.5, (y1 + y2) * 0.5, h * 0.5);
    walls.push({
      z: midCam.z,
      x1,
      y1,
      x2,
      y2,
      fill: i % 2 === 0 ? wallA : wallB,
      pts: [
        [x1, y1, 0],
        [x2, y2, 0],
        [x2, y2, h],
        [x1, y1, h],
      ],
    });
  }
  walls.sort((a, b) => b.z - a.z);
  const floors = Math.min(8, Math.max(2, Math.floor(h / 4.2)));

  for (const w of walls) {
    fillWorldPoly(ctx, cam, w.pts, w.fill, edgeStroke, 0.7, W, H, focal);
    // Subtle architectural window strips on closer facades
    if (w.z > 2 && w.z < 190) {
      for (let f = 1; f < floors; f++) {
        const zBand = (h * f) / floors;
        drawWorldLine(
          ctx, cam,
          [w.x1 + (w.x2 - w.x1) * 0.08, w.y1 + (w.y2 - w.y1) * 0.08, zBand],
          [w.x1 + (w.x2 - w.x1) * 0.92, w.y1 + (w.y2 - w.y1) * 0.92, zBand],
          winColor, 1.5, [6, 5], W, H, focal
        );
      }
    }
  }

  // Roof + raised rooftop mechanical penthouse
  const roofPts = shape.map(([x, y]) => [x, y, h]);
  fillWorldPoly(ctx, cam, roofPts, roofFill, edgeStroke, 0.9, W, H, focal);

  if (h >= 12) {
    let cx = 0;
    let cy = 0;
    for (const [x, y] of shape) {
      cx += x;
      cy += y;
    }
    cx /= shape.length;
    cy /= shape.length;
    const pent = shape.map(([x, y]) => [cx + (x - cx) * 0.34, cy + (y - cy) * 0.34]);
    const ph = h + 1.8;
    for (let i = 0; i < pent.length; i++) {
      const [px1, py1] = pent[i];
      const [px2, py2] = pent[(i + 1) % pent.length];
      fillWorldPoly(
        ctx, cam,
        [[px1, py1, h], [px2, py2, h], [px2, py2, ph], [px1, py1, ph]],
        wallB, edgeStroke, 0.5, W, H, focal
      );
    }
    fillWorldPoly(ctx, cam, pent.map(([x, y]) => [x, y, ph]), isLight ? "#e2e8f0" : "#334155", edgeStroke, 0.6, W, H, focal);
  }
}

function draw3DTree(ctx, cam, tree, timeSec, isLight, W, H, focal) {
  const { x, y, height, radius, shade } = tree;
  const baseCam = toCamSpace(cam, x, y, 0);
  if (baseCam.z <= 1.2 || baseCam.z > 220) return;

  // Directional soft ground shadow
  const shScr = projectCamPoint(baseCam, W, H, focal);
  const scale = Math.max(0.22, Math.min(2.2, 48 / baseCam.z));
  const sway = Math.sin(timeSec * 1.35 + x * 0.13 + y * 0.09) * 0.18;

  ctx.save();
  ctx.fillStyle = isLight ? "rgba(15, 23, 42, 0.18)" : "rgba(0, 0, 0, 0.42)";
  ctx.beginPath();
  ctx.ellipse(shScr.x + 5.5 * scale, shScr.y + 1.5 * scale, radius * 6.0 * scale, radius * 2.5 * scale, 0.08, 0, Math.PI * 2);
  ctx.fill();
  ctx.restore();

  // Tapered woody trunk + fork branch
  const trunkTopZ = height * 0.44;
  drawWorldLine(ctx, cam, [x, y, 0], [x + sway * 0.25, y, trunkTopZ], isLight ? "#713f12" : "#5c3a21", Math.max(2.0, 3.0 * scale), null, W, H, focal);
  drawWorldLine(ctx, cam, [x, y, trunkTopZ * 0.72], [x - radius * 0.35 + sway * 0.4, y + radius * 0.2, trunkTopZ + 0.55], isLight ? "#713f12" : "#5c3a21", Math.max(1.1, 1.5 * scale), null, W, H, focal);
  drawWorldLine(ctx, cam, [x, y, trunkTopZ * 0.78], [x + radius * 0.35 + sway * 0.4, y - radius * 0.2, trunkTopZ + 0.45], isLight ? "#713f12" : "#5c3a21", Math.max(1.1, 1.5 * scale), null, W, H, focal);

  // Clustered multi-lobe organic foliage crown (no lollipop stack)
  const palettesDark = [
    ["#0f3f25", "#14532d", "#15803d", "#22c55e"],
    ["#064e3b", "#065f46", "#059669", "#34d399"],
    ["#143c24", "#166534", "#15803d", "#4ade80"],
  ];
  const palettesLight = [
    ["#14532d", "#15803d", "#16a34a", "#4ade80"],
    ["#065f46", "#047857", "#10b981", "#6ee7b7"],
    ["#166534", "#15803d", "#22c55e", "#86efac"],
  ];
  const pal = (isLight ? palettesLight : palettesDark)[shade % 3];
  const lobes = [
    { ox: -0.58 * radius, oy: -0.22 * radius, oz: 0.05 * height, rx: 0.72, ry: 0.52, col: pal[0] },
    { ox: 0.58 * radius, oy: 0.2 * radius, oz: 0.04 * height, rx: 0.72, ry: 0.5, col: pal[0] },
    { ox: -0.3 * radius, oy: 0.35 * radius, oz: 0.16 * height, rx: 0.78, ry: 0.58, col: pal[1] },
    { ox: 0.34 * radius, oy: -0.3 * radius, oz: 0.18 * height, rx: 0.78, ry: 0.56, col: pal[2] },
    { ox: 0.0, oy: 0.0, oz: 0.26 * height, rx: 0.84, ry: 0.62, col: pal[2] },
    { ox: -0.18 * radius, oy: 0.08 * radius, oz: 0.36 * height, rx: 0.52, ry: 0.4, col: pal[3] },
  ];
  for (const lb of lobes) {
    const cCam = toCamSpace(cam, x + lb.ox + sway, y + lb.oy, trunkTopZ + lb.oz);
    if (cCam.z <= 0.8) continue;
    const scr = projectCamPoint(cCam, W, H, focal);
    const pr = Math.max(2.6, radius * 6.4 * (38 / Math.max(cCam.z, 8)));
    ctx.beginPath();
    ctx.ellipse(scr.x, scr.y, pr * lb.rx, pr * lb.ry, 0, 0, Math.PI * 2);
    ctx.fillStyle = lb.col;
    ctx.fill();
  }
}

function draw3DStreetlight(ctx, cam, lamp, isLight, W, H, focal) {
  const poleCol = isLight ? "#64748b" : "#94a3b8";
  const top = [lamp.x, lamp.y, 6.2];
  const tip = [lamp.x + lamp.armX, lamp.y + lamp.armY, 6.3];
  drawWorldLine(ctx, cam, [lamp.x, lamp.y, 0], top, poleCol, 1.8, null, W, H, focal);
  drawWorldLine(ctx, cam, top, tip, poleCol, 1.5, null, W, H, focal);

  const tipCam = toCamSpace(cam, tip[0], tip[1], tip[2]);
  if (tipCam.z <= 1.2 || tipCam.z > 200) return;
  const tipScr = projectCamPoint(tipCam, W, H, focal);

  ctx.save();
  if (!isLight) {
    // Ground illumination pool at night
    const groundCam = toCamSpace(cam, tip[0], tip[1], 0.04);
    if (groundCam.z > 1.2) {
      const gScr = projectCamPoint(groundCam, W, H, focal);
      const gr = Math.max(6, 260 / groundCam.z);
      const g = ctx.createRadialGradient(gScr.x, gScr.y, 1, gScr.x, gScr.y, gr);
      g.addColorStop(0, "rgba(253, 224, 71, 0.22)");
      g.addColorStop(1, "rgba(253, 224, 71, 0)");
      ctx.fillStyle = g;
      ctx.beginPath();
      ctx.ellipse(gScr.x, gScr.y, gr * 1.4, gr * 0.65, 0, 0, Math.PI * 2);
      ctx.fill();
    }
    ctx.shadowColor = "#fef08a";
    ctx.shadowBlur = 10;
  }
  ctx.fillStyle = isLight ? "#cbd5e1" : "#fef9c3";
  ctx.beginPath();
  ctx.arc(tipScr.x, tipScr.y, Math.max(1.8, Math.min(4.2, 60 / tipCam.z)), 0, Math.PI * 2);
  ctx.fill();
  ctx.restore();
}

function draw3DParkingGround(ctx, cam, lot, isLight, W, H, focal) {
  const pt = (lx, ly, lz) => localToWorld(lot.cx, lot.cy, lot.angleDeg, lx, ly, lz);
  const hw = lot.lotW * 0.5;
  const hd = lot.lotD * 0.5;

  // Parking pad surface
  fillWorldPoly(
    ctx, cam,
    [pt(-hw, -hd, 0.014), pt(hw, -hd, 0.014), pt(hw, hd, 0.014), pt(-hw, hd, 0.014)],
    isLight ? "#cbd5e1" : "#172033",
    isLight ? "#94a3b8" : "#334155",
    1.1,
    W, H, focal
  );

  // White parking bay lines along rear row
  const lineCol = isLight ? "rgba(255,255,255,0.9)" : "rgba(226,232,240,0.65)";
  for (let s = 0; s <= lot.stalls; s++) {
    const lx = -hw + 1.5 + s * 3.3;
    drawWorldLine(ctx, cam, pt(lx, -hd + 0.8, 0.025), pt(lx, -hd + 6.0, 0.025), lineCol, 1.2, null, W, H, focal);
  }
  // Yellow wheel-stop curb line
  drawWorldLine(
    ctx, cam,
    pt(-hw + 1.4, -hd + 1.0, 0.03),
    pt(hw - 1.4, -hd + 1.0, 0.03),
    "rgba(245, 158, 11, 0.78)",
    1.4,
    null,
    W, H, focal
  );
  // Dashed aisle centerline
  drawWorldLine(
    ctx, cam,
    pt(-hw + 1.0, 3.0, 0.025),
    pt(hw - 1.0, 3.0, 0.025),
    isLight ? "rgba(100,116,139,0.5)" : "rgba(148,163,184,0.35)",
    1.0,
    [6, 6],
    W, H, focal
  );
}

function draw3DParkingSign(ctx, cam, lot, W, H, focal) {
  const base = localToWorld(lot.cx, lot.cy, lot.angleDeg, -lot.lotW * 0.5 + 1.2, lot.lotD * 0.5 - 1.2, 0);
  const top = [base[0], base[1], 3.8];
  drawWorldLine(ctx, cam, base, top, "#64748b", 2.0, null, W, H, focal);
  const tc = toCamSpace(cam, top[0], top[1], top[2]);
  if (tc.z <= 1.2 || tc.z > 200) return;
  const scr = projectCamPoint(tc, W, H, focal);
  const sz = Math.max(9, Math.min(18, 380 / tc.z));
  ctx.save();
  ctx.fillStyle = "#2563eb";
  ctx.strokeStyle = "#f8fafc";
  ctx.lineWidth = 1.2;
  ctx.beginPath();
  ctx.roundRect(scr.x - sz / 2, scr.y - sz / 2, sz, sz, 3);
  ctx.fill();
  ctx.stroke();
  ctx.fillStyle = "#ffffff";
  ctx.font = `800 ${Math.round(sz * 0.68)}px Inter, sans-serif`;
  ctx.textAlign = "center";
  ctx.textBaseline = "middle";
  ctx.fillText("P", scr.x, scr.y + 0.5);
  ctx.restore();
}

// Computes smooth animated position & yaw of a vehicle parking into/exiting an open bay
function getAnimatedParkingCar(lot, timeSec) {
  const period = 18.0; // seconds per full park-in, wait, reverse-out cycle
  const phase = ((timeSec + lot.seed * 3.7) % period) / period; // [0..1)
  const bayLx = -lot.lotW * 0.5 + 1.5 + (lot.animStallIdx + 0.5) * 3.3;
  const aisleLy = 3.2;
  const bayLy = -4.0;
  const startLx = -lot.lotW * 0.5 - 4.0;

  let lx;
  let ly;
  let relYaw;
  let braking;

  if (phase < 0.25) {
    // Approach down parking aisle toward bay
    const u = phase / 0.25;
    lx = startLx + (bayLx - 3.2 - startLx) * u;
    ly = aisleLy;
    relYaw = 90;
    braking = u > 0.72;
  } else if (phase < 0.45) {
    // Smooth 90-degree turn into parking stall
    const u = (phase - 0.25) / 0.2;
    const ease = u * u * (3 - 2 * u);
    lx = bayLx - 3.2 * (1 - ease);
    ly = aisleLy + (bayLy - aisleLy) * ease;
    relYaw = 90 + 90 * ease; // rotates into -ly facing rear curb
    braking = u > 0.55;
  } else if (phase < 0.72) {
    // Parked neatly in bay
    lx = bayLx;
    ly = bayLy;
    relYaw = 180;
    braking = false;
  } else if (phase < 0.88) {
    // Reverse smoothly out of bay into aisle
    const u = (phase - 0.72) / 0.16;
    const ease = u * u * (3 - 2 * u);
    lx = bayLx - 3.2 * ease;
    ly = bayLy + (aisleLy - bayLy) * ease;
    relYaw = 180 - 90 * ease;
    braking = u > 0.75;
  } else {
    // Exit aisle cleanly
    const u = (phase - 0.88) / 0.12;
    lx = bayLx - 3.2 + (lot.lotW * 0.5 + 8.0 - (bayLx - 3.2)) * u;
    ly = aisleLy;
    relYaw = 90;
    braking = false;
  }

  const [wx, wy] = localToWorld(lot.cx, lot.cy, lot.angleDeg, lx, ly, 0);
  return {
    vehicle_id: `PARK-${lot.id}`,
    x: wx,
    y: wy,
    angle: lot.angleDeg + relYaw,
    speed: phase >= 0.45 && phase < 0.72 ? 0 : 1.8,
    acceleration: braking ? -0.8 : 0,
    vehicle_type: "car",
    parkedPalette: lot.animPalette,
    isStaticParked: true,
    hideLabel: phase >= 0.45 && phase < 0.72,
    parkLabel: phase < 0.45 ? "PARKING" : phase < 0.72 ? "" : "EXITING",
  };
}

function draw3DTrafficLight(ctx, cam, tl, isLight, W, H, focal) {
  const poleHex = isLight ? "#475569" : "#64748b";
  drawWorldLine(ctx, cam, [tl.x, tl.y, 0], [tl.x, tl.y, 5.6], poleHex, 2.4, null, W, H, focal);

  const headCam = toCamSpace(cam, tl.x, tl.y, 5.6);
  if (headCam.z <= 1.2 || headCam.z > 240) return;
  const scr = projectCamPoint(headCam, W, H, focal);
  const scale = Math.max(0.55, Math.min(1.5, 42 / headCam.z));
  const boxW = 10 * scale;
  const boxH = 20 * scale;

  ctx.save();
  ctx.fillStyle = isLight ? "#1e293b" : "#090f1d";
  ctx.strokeStyle = tl.sdn_optimized ? "#06b6d4" : isLight ? "#64748b" : "#334155";
  ctx.lineWidth = tl.sdn_optimized ? 1.8 : 1;
  ctx.beginPath();
  ctx.roundRect(scr.x - boxW / 2, scr.y - boxH / 2, boxW, boxH, 3 * scale);
  ctx.fill();
  ctx.stroke();

  const nsCol = TLS_COLORS[tl.ns_color] ?? "#64748b";
  const ewCol = TLS_COLORS[tl.ew_color] ?? "#64748b";
  const r = 2.6 * scale;

  ctx.beginPath();
  ctx.arc(scr.x, scr.y - 4.2 * scale, r, 0, Math.PI * 2);
  ctx.fillStyle = nsCol;
  ctx.shadowColor = nsCol;
  ctx.shadowBlur = 7 * scale;
  ctx.fill();

  ctx.beginPath();
  ctx.arc(scr.x, scr.y + 4.2 * scale, r, 0, Math.PI * 2);
  ctx.fillStyle = ewCol;
  ctx.shadowColor = ewCol;
  ctx.fill();
  ctx.restore();
}

function screenToGroundWorld(cam, sx, sy, W, H, focal) {
  const nx = (sx - W * 0.5) / focal;
  const ny = -(sy - H * 0.52) / focal;
  // Camera-space ray direction -> world-space direction
  const dx = cam.fx + nx * cam.rx + ny * cam.ux;
  const dy = cam.fy + nx * cam.ry + ny * cam.uy;
  const dz = cam.fz + nx * cam.rz + ny * cam.uz;
  if (Math.abs(dz) < 1e-4) return null;
  const t = -cam.camZ / dz;
  if (t <= 1.0 || t > 480.0) return null;
  return { x: cam.camX + t * dx, y: cam.camY + t * dy };
}

function findNearestEdge(wx, wy, edges) {
  let best = null;
  let bestDist = 42.0;
  for (const edge of edges ?? []) {
    if (!edge.shape || edge.shape.length < 2) continue;
    for (let i = 0; i < edge.shape.length - 1; i++) {
      const [x1, y1] = edge.shape[i];
      const [x2, y2] = edge.shape[i + 1];
      const d = pointToSegDist(wx, wy, x1, y1, x2, y2);
      if (d < bestDist) {
        bestDist = d;
        const dx = x2 - x1;
        const dy = y2 - y1;
        const lenSq = dx * dx + dy * dy || 1;
        const u = Math.max(0, Math.min(1, ((wx - x1) * dx + (wy - y1) * dy) / lenSq));
        best = { edgeId: edge.id, x: x1 + u * dx, y: y1 + u * dy, dist: d };
      }
    }
  }
  return best;
}

function drawOccupancyFlowGrid(ctx, cam, activeEgo, vehicles, buildings, mobMap, timeSec, isLight, W, H, focal) {
  const cellW = 6.0;
  const cellL = 6.0;
  const latMin = -18;
  const latMax = 18;
  const fwdMin = -12;
  const fwdMax = 60;
  const rad = ((activeEgo.angle ?? 0) * Math.PI) / 180;
  const fx = Math.sin(rad);
  const fy = Math.cos(rad);
  const rx = fy;
  const ry = -fx;

  const toLocal = (wx, wy) => {
    const dx = wx - activeEgo.x;
    const dy = wy - activeEgo.y;
    return { lx: dx * rx + dy * ry, ly: dx * fx + dy * fy };
  };

  // Mark cells: 0=empty, 1=static/building, 2=occupied vehicle, 3=predicted flow, 4=oncoming risk
  const cells = new Map();
  const mark = (lx, ly, kind, vec = null) => {
    if (lx < latMin || lx >= latMax || ly < fwdMin || ly >= fwdMax) return;
    const ci = Math.floor((lx - latMin) / cellW);
    const cj = Math.floor((ly - fwdMin) / cellL);
    const key = `${ci},${cj}`;
    const prev = cells.get(key);
    if (!prev || kind > prev.kind || (kind === 3 && !prev.vec)) {
      cells.set(key, { ci, cj, kind, vec: vec ?? prev?.vec });
    }
  };

  // Nearby vehicles + oncoming risk + LSTM predicted future occupancy flow
  for (const v of vehicles) {
    if (v.vehicle_id === activeEgo.vehicle_id) continue;
    const dist = Math.hypot(v.x - activeEgo.x, v.y - activeEgo.y);
    if (dist > 85) continue;
    const loc = toLocal(v.x, v.y);
    const angDiff = Math.abs((((v.angle ?? 0) - (activeEgo.angle ?? 0) + 540) % 360) - 180);
    const isOnc = angDiff >= 120;
    mark(loc.lx, loc.ly, isOnc ? 4 : 2);
    const m = mobMap[v.vehicle_id];
    const preds = [m?.pred_1s, m?.pred_2s, m?.pred_3s].filter(Boolean);
    if (preds.length > 0) {
      let prevLoc = loc;
      for (const p of preds) {
        const px = typeof p.dx === "number" ? v.x + p.dx : p.x;
        const py = typeof p.dy === "number" ? v.y + p.dy : p.y;
        const ploc = toLocal(px, py);
        mark(ploc.lx, ploc.ly, isOnc ? 4 : 3, { dx: ploc.lx - prevLoc.lx, dy: ploc.ly - prevLoc.ly });
        prevLoc = ploc;
      }
    } else if (v.speed > 1.0) {
      const vrad = ((v.angle ?? 0) * Math.PI) / 180;
      const vx = Math.sin(vrad) * v.speed;
      const vy = Math.cos(vrad) * v.speed;
      for (const tSec of [1, 2]) {
        const ploc = toLocal(v.x + vx * tSec, v.y + vy * tSec);
        mark(ploc.lx, ploc.ly, isOnc ? 4 : 3, { dx: ploc.lx - loc.lx, dy: ploc.ly - loc.ly });
      }
    }
  }

  // Building footprint edges near Ego
  for (const b of buildings ?? []) {
    if (b.kind === "park" || !b.shape) continue;
    for (const [bx, by] of b.shape) {
      if ((bx - activeEgo.x) ** 2 + (by - activeEgo.y) ** 2 > 75 * 75) continue;
      const loc = toLocal(bx, by);
      mark(loc.lx, loc.ly, 1);
    }
  }

  // Subtle base Ego occupancy grid wireframe
  const gridCol = isLight ? "rgba(14, 116, 144, 0.14)" : "rgba(34, 211, 238, 0.10)";
  for (let lx = latMin; lx <= latMax; lx += cellW) {
    drawWorldLine(
      ctx, cam,
      localToWorld(activeEgo.x, activeEgo.y, activeEgo.angle ?? 0, lx, fwdMin, 0.03),
      localToWorld(activeEgo.x, activeEgo.y, activeEgo.angle ?? 0, lx, fwdMax, 0.03),
      gridCol, 0.7, null, W, H, focal
    );
  }
  for (let ly = fwdMin; ly <= fwdMax; ly += cellL) {
    drawWorldLine(
      ctx, cam,
      localToWorld(activeEgo.x, activeEgo.y, activeEgo.angle ?? 0, latMin, ly, 0.03),
      localToWorld(activeEgo.x, activeEgo.y, activeEgo.angle ?? 0, latMax, ly, 0.03),
      gridCol, 0.7, null, W, H, focal
    );
  }

  const pulse = 0.78 + 0.22 * Math.sin(timeSec * 5.0);
  for (const cell of cells.values()) {
    const x0 = latMin + cell.ci * cellW;
    const y0 = fwdMin + cell.cj * cellL;
    const pt = (lx, ly, lz) => localToWorld(activeEgo.x, activeEgo.y, activeEgo.angle ?? 0, lx, ly, lz);
    const pad = 0.35;
    let fill = "rgba(148, 163, 184, 0.16)";
    let stroke = "rgba(148, 163, 184, 0.35)";
    let topZ = 0.18;
    if (cell.kind === 2) {
      fill = "rgba(239, 68, 68, 0.26)";
      stroke = "rgba(248, 113, 113, 0.85)";
      topZ = 0.42;
    } else if (cell.kind === 3) {
      fill = "rgba(6, 182, 212, 0.19)";
      stroke = "rgba(34, 211, 238, 0.62)";
      topZ = 0.14;
    } else if (cell.kind === 4) {
      fill = `rgba(251, 146, 60, ${(0.24 * pulse).toFixed(2)})`;
      stroke = "rgba(253, 186, 116, 0.9)";
      topZ = 0.32;
    }
    fillWorldPoly(
      ctx, cam,
      [pt(x0 + pad, y0 + pad, topZ), pt(x0 + cellW - pad, y0 + pad, topZ), pt(x0 + cellW - pad, y0 + cellL - pad, topZ), pt(x0 + pad, y0 + cellL - pad, topZ)],
      fill, stroke, 1.0, W, H, focal
    );
    // Occupancy flow velocity arrow
    if (cell.vec && Math.hypot(cell.vec.dx, cell.vec.dy) > 0.3) {
      const m = Math.hypot(cell.vec.dx, cell.vec.dy);
      const ax = (cell.vec.dx / m) * 2.0;
      const ay = (cell.vec.dy / m) * 2.0;
      const cx = x0 + cellW * 0.5;
      const cy = y0 + cellL * 0.5;
      drawWorldLine(ctx, cam, pt(cx - ax * 0.5, cy - ay * 0.5, topZ + 0.04), pt(cx + ax, cy + ay, topZ + 0.04), cell.kind === 4 ? "#fed7aa" : "#67e8f9", 1.5, null, W, H, focal);
    }
  }
}

function draw3DVehicle(ctx, cam, v, isEgo, isSelected, timeSec, egoManeuver, isLight, W, H, focal) {
  const angle = v.angle ?? 0;
  const vType = v.vehicle_type ?? "car";
  const isBus = !isEgo && vType === "bus";
  const isSuv = vType === "suv";
  const L = isEgo ? 4.7 : isBus ? 8.8 : isSuv ? 4.9 : 4.4;
  const Wd = isEgo ? 1.98 : isBus ? 2.4 : isSuv ? 2.08 : 1.88;
  const hw = Wd * 0.5;
  const hl = L * 0.5;

  const isBraking = v.speed < 1.2 || (v.acceleration ?? 0) < -0.35;
  let bodyTop = isLight ? "#e2e8f0" : "#cbd5e1";
  let bodySide = "#64748b";
  let bodyFront = "#94a3b8";

  if (v.parkedPalette) {
    bodyTop = v.parkedPalette.top;
    bodySide = v.parkedPalette.side;
    bodyFront = v.parkedPalette.front;
  } else if (isEgo) {
    bodyTop = isLight ? "#ffffff" : "#f8fafc";
    bodySide = isLight ? "#94a3b8" : "#cbd5e1";
    bodyFront = isLight ? "#cbd5e1" : "#e2e8f0";
  } else if (isSelected) {
    bodyTop = "#60a5fa";
    bodySide = "#2563eb";
    bodyFront = "#3b82f6";
  } else if (isBus) {
    bodyTop = v.speed < 0.5 ? "#f87171" : "#38bdf8";
    bodySide = v.speed < 0.5 ? "#b91c1c" : "#0284c7";
    bodyFront = v.speed < 0.5 ? "#dc2626" : "#0ea5e9";
  } else if (v.speed < 0.5) {
    bodyTop = "#f87171";
    bodySide = "#b91c1c";
    bodyFront = "#dc2626";
  } else if (v.speed < 5) {
    bodyTop = "#fbbf24";
    bodySide = "#b45309";
    bodyFront = "#d97706";
  } else if (vType === "ev") {
    bodyTop = "#e0f2fe";
    bodySide = "#7dd3fc";
    bodyFront = "#bae6fd";
  }

  const pt = (lx, ly, lz) => localToWorld(v.x, v.y, angle, lx, ly, lz);

  // Night-mode headlight projection cones on active moving cars
  if (!isLight && !v.parkedOnly && (v.speed > 0.3 || isEgo)) {
    fillWorldPoly(
      ctx, cam,
      [pt(-hw * 0.72, hl, 0.04), pt(hw * 0.72, hl, 0.04), pt(hw * 2.4, hl + 12.5, 0.04), pt(-hw * 2.4, hl + 12.5, 0.04)],
      isEgo ? "rgba(254, 249, 195, 0.19)" : "rgba(254, 249, 195, 0.08)",
      null, 0, W, H, focal
    );
  }

  // Brake-light ground reflection cone when slowing or stopped
  if (!v.parkedOnly && isBraking) {
    fillWorldPoly(
      ctx, cam,
      [pt(-hw * 0.9, -hl, 0.04), pt(hw * 0.9, -hl, 0.04), pt(hw * 1.45, -hl - 3.6, 0.04), pt(-hw * 1.45, -hl - 3.6, 0.04)],
      "rgba(239, 68, 68, 0.24)",
      null, 0, W, H, focal
    );
  }

  // Zero-Trust Security Quarantine warning ring
  if (!v.parkedOnly && v.security?.status === "QUARANTINED") {
    const qPulse = 1.0 + 0.15 * Math.sin(timeSec * 8.0);
    const qr = (hw + 1.2) * qPulse;
    const ql = (hl + 1.0) * qPulse;
    fillWorldPoly(
      ctx, cam,
      [pt(-qr, -ql, 0.06), pt(qr, -ql, 0.06), pt(qr, ql, 0.06), pt(-qr, ql, 0.06)],
      "rgba(239, 68, 68, 0.20)",
      "#ef4444",
      2.2, W, H, focal
    );
  }

  // Directional ground contact shadow
  fillWorldPoly(
    ctx, cam,
    [pt(-hw * 1.15, -hl * 1.08, 0.03), pt(hw * 1.18, -hl * 1.08, 0.03), pt(hw * 1.22, hl * 1.06, 0.03), pt(-hw * 1.08, hl * 1.06, 0.03)],
    isEgo ? "rgba(6, 182, 212, 0.26)" : isLight ? "rgba(15, 23, 42, 0.26)" : "rgba(0, 0, 0, 0.56)",
    isEgo ? "rgba(6, 182, 212, 0.72)" : null,
    1.2, W, H, focal
  );

  // 4 dark tire contact pads extending slightly below chassis corners
  const wheelW = 0.26;
  const wheelL = 0.42;
  for (const [wx, wy] of [[-hw * 0.94, hl * 0.62], [hw * 0.94, hl * 0.62], [-hw * 0.94, -hl * 0.62], [hw * 0.94, -hl * 0.62]]) {
    fillWorldPoly(
      ctx, cam,
      [pt(wx - wheelW * 0.5, wy - wheelL, 0.05), pt(wx + wheelW * 0.5, wy - wheelL, 0.05), pt(wx + wheelW * 0.5, wy + wheelL, 0.05), pt(wx - wheelW * 0.5, wy + wheelL, 0.05)],
      "#090d16", null, 0, W, H, focal
    );
  }

  const camRelLeft = toCamSpace(cam, ...pt(-hw, 0, 0.5));
  const camRelRight = toCamSpace(cam, ...pt(hw, 0, 0.5));
  const camRelFront = toCamSpace(cam, ...pt(0, hl, 0.5));
  const camRelBack = toCamSpace(cam, ...pt(0, -hl, 0.5));

  const hBot = isBus ? 0.34 : isSuv ? 0.28 : 0.22;
  const hBelt = isBus ? 1.75 : isSuv ? 1.0 : 0.84;
  const hRoof = isBus ? 2.88 : isSuv ? 1.72 : 1.44;

  const faces = [
    { z: camRelBack.z, pts: [pt(-hw, -hl, hBot), pt(hw, -hl, hBot), pt(hw, -hl, hBelt), pt(-hw, -hl, hBelt)], fill: bodySide },
    { z: camRelFront.z, pts: [pt(-hw, hl, hBot), pt(hw, hl, hBot), pt(hw, hl, hBelt), pt(-hw, hl, hBelt)], fill: bodyFront },
    { z: camRelLeft.z, pts: [pt(-hw, -hl, hBot), pt(-hw, hl, hBot), pt(-hw, hl, hBelt), pt(-hw, -hl, hBelt)], fill: bodySide },
    { z: camRelRight.z, pts: [pt(hw, -hl, hBot), pt(hw, hl, hBot), pt(hw, hl, hBelt), pt(hw, -hl, hBelt)], fill: bodySide },
  ];
  faces.sort((a, b) => b.z - a.z);
  for (const f of faces) {
    fillWorldPoly(ctx, cam, f.pts, f.fill, "rgba(15, 23, 42, 0.45)", 0.8, W, H, focal);
  }

  fillWorldPoly(
    ctx, cam,
    [pt(-hw, -hl, hBelt), pt(hw, -hl, hBelt), pt(hw, hl, hBelt), pt(-hw, hl, hBelt)],
    bodyTop, "rgba(15, 23, 42, 0.35)", 0.7, W, H, focal
  );

  // Cabin glass
  const cw = isBus ? hw * 0.92 : hw * 0.78;
  const cFrontBot = isBus ? hl * 0.9 : hl * 0.36;
  const cFrontTop = isBus ? hl * 0.84 : hl * 0.12;
  const cBackBot = isBus ? -hl * 0.94 : isSuv ? -hl * 0.86 : -hl * 0.72;
  const cBackTop = isBus ? -hl * 0.92 : isSuv ? -hl * 0.74 : -hl * 0.48;

  const cabinFaces = [
    { z: camRelBack.z, pts: [pt(-cw * 1.05, cBackBot, hBelt), pt(cw * 1.05, cBackBot, hBelt), pt(cw * 0.9, cBackTop, hRoof), pt(-cw * 0.9, cBackTop, hRoof)], fill: "#0f172a" },
    { z: camRelFront.z, pts: [pt(-cw * 1.05, cFrontBot, hBelt), pt(cw * 1.05, cFrontBot, hBelt), pt(cw * 0.9, cFrontTop, hRoof), pt(-cw * 0.9, cFrontTop, hRoof)], fill: "#1e293b" },
    { z: camRelLeft.z, pts: [pt(-cw * 1.05, cBackBot, hBelt), pt(-cw * 1.05, cFrontBot, hBelt), pt(-cw * 0.9, cFrontTop, hRoof), pt(-cw * 0.9, cBackTop, hRoof)], fill: "#0f172a" },
    { z: camRelRight.z, pts: [pt(cw * 1.05, cBackBot, hBelt), pt(cw * 1.05, cFrontBot, hBelt), pt(cw * 0.9, cFrontTop, hRoof), pt(cw * 0.9, cBackTop, hRoof)], fill: "#0f172a" },
  ];
  cabinFaces.sort((a, b) => b.z - a.z);
  for (const cf of cabinFaces) {
    fillWorldPoly(ctx, cam, cf.pts, cf.fill, "rgba(148, 163, 184, 0.3)", 0.7, W, H, focal);
  }

  fillWorldPoly(
    ctx, cam,
    [pt(-cw * 0.9, cBackTop, hRoof), pt(cw * 0.9, cBackTop, hRoof), pt(cw * 0.9, cFrontTop, hRoof), pt(-cw * 0.9, cFrontTop, hRoof)],
    isEgo ? "#1e293b" : "#0b1322", "rgba(226, 232, 240, 0.35)", 0.8, W, H, focal
  );

  // LED Headlights & Taillights
  if (!v.parkedOnly) {
    fillWorldPoly(ctx, cam, [pt(-hw * 0.85, hl + 0.02, 0.45), pt(-hw * 0.42, hl + 0.02, 0.45), pt(-hw * 0.42, hl + 0.02, 0.63), pt(-hw * 0.85, hl + 0.02, 0.63)], "#fef9c3", null, 0, W, H, focal);
    fillWorldPoly(ctx, cam, [pt(hw * 0.42, hl + 0.02, 0.45), pt(hw * 0.85, hl + 0.02, 0.45), pt(hw * 0.85, hl + 0.02, 0.63), pt(hw * 0.42, hl + 0.02, 0.63)], "#fef9c3", null, 0, W, H, focal);
    const tailColor = isBraking ? "#ff2e2e" : "#b91c1c";
    fillWorldPoly(ctx, cam, [pt(-hw * 0.88, -hl - 0.02, 0.52), pt(-hw * 0.35, -hl - 0.02, 0.52), pt(-hw * 0.35, -hl - 0.02, 0.68), pt(-hw * 0.88, -hl - 0.02, 0.68)], tailColor, null, 0, W, H, focal);
    fillWorldPoly(ctx, cam, [pt(hw * 0.35, -hl - 0.02, 0.52), pt(hw * 0.88, -hl - 0.02, 0.52), pt(hw * 0.88, -hl - 0.02, 0.68), pt(hw * 0.35, -hl - 0.02, 0.68)], tailColor, null, 0, W, H, focal);

    // Side mirrors
    fillWorldPoly(ctx, cam, [pt(-hw - 0.16, hl * 0.24, hBelt), pt(-hw, hl * 0.24, hBelt), pt(-hw, hl * 0.38, hBelt + 0.14), pt(-hw - 0.16, hl * 0.38, hBelt + 0.14)], bodySide, null, 0, W, H, focal);
    fillWorldPoly(ctx, cam, [pt(hw, hl * 0.24, hBelt), pt(hw + 0.16, hl * 0.24, hBelt), pt(hw + 0.16, hl * 0.38, hBelt + 0.14), pt(hw, hl * 0.38, hBelt + 0.14)], bodySide, null, 0, W, H, focal);

    // Animated amber turn-signal blinkers on Ego when LSTM forecasts a turn
    const blinkOn = Math.floor(timeSec * 3.0) % 2 === 0;
    if (isEgo && blinkOn && (egoManeuver === "TURNING_LEFT" || egoManeuver === "TURNING_RIGHT")) {
      const sideSign = egoManeuver === "TURNING_RIGHT" ? 1 : -1;
      const bx0 = sideSign > 0 ? hw * 0.68 : -hw * 0.94;
      const bx1 = sideSign > 0 ? hw * 0.94 : -hw * 0.68;
      fillWorldPoly(ctx, cam, [pt(bx0, -hl - 0.04, 0.54), pt(bx1, -hl - 0.04, 0.54), pt(bx1, -hl - 0.04, 0.7), pt(bx0, -hl - 0.04, 0.7)], "#fbbf24", null, 0, W, H, focal);
      fillWorldPoly(ctx, cam, [pt(bx0, hl + 0.04, 0.54), pt(bx1, hl + 0.04, 0.54), pt(bx1, hl + 0.04, 0.7), pt(bx0, hl + 0.04, 0.7)], "#fbbf24", null, 0, W, H, focal);
    }

    // Subtle EV cyan roof accent bar
    if (vType === "ev" || isEgo) {
      fillWorldPoly(ctx, cam, [pt(-hw * 0.52, -hl * 0.98, hBelt + 0.02), pt(hw * 0.52, -hl * 0.98, hBelt + 0.02), pt(hw * 0.52, -hl * 0.92, hBelt + 0.02), pt(-hw * 0.52, -hl * 0.92, hBelt + 0.02)], "#22d3ee", null, 0, W, H, focal);
    }
  }

  // Floating pill badge (skipped on stationary parked cars; shown as PARKING/EXITING on active bay cars)
  if (!v.parkedOnly && !v.hideLabel) {
    const headCam = toCamSpace(cam, v.x, v.y, hRoof + 0.9);
    if (headCam.z > 2 && headCam.z < 92) {
      const scr = projectCamPoint(headCam, W, H, focal);
      const isQuarantined = v.security?.status === "QUARANTINED";
      const label = v.parkLabel
        ? `P · ${v.parkLabel}`
        : isQuarantined
        ? `⚠ ${v.vehicle_id} · QUARANTINED`
        : isEgo
        ? `EGO · ${v.vehicle_id}`
        : `${v.vehicle_id} · ${(v.speed * 3.6).toFixed(0)} km/h`;
      ctx.save();
      ctx.font = "600 10px 'JetBrains Mono', monospace";
      const tw = ctx.measureText(label).width;
      const px = scr.x - tw / 2 - 6;
      const py = scr.y - 16;
      ctx.fillStyle = isQuarantined
        ? "rgba(153, 27, 27, 0.94)"
        : v.parkLabel
        ? "rgba(37, 99, 235, 0.9)"
        : isEgo
        ? "rgba(6, 182, 212, 0.92)"
        : isLight
        ? "rgba(255, 255, 255, 0.92)"
        : "rgba(8, 16, 30, 0.82)";
      ctx.strokeStyle = isQuarantined
        ? "#fca5a5"
        : v.parkLabel
        ? "#93c5fd"
        : isEgo
        ? "#a5f3fc"
        : isLight
        ? "rgba(100, 116, 139, 0.45)"
        : "rgba(148, 163, 184, 0.35)";
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.roundRect(px, py, tw + 12, 16, 4);
      ctx.fill();
      ctx.stroke();
      ctx.fillStyle = isQuarantined ? "#fee2e2" : v.parkLabel ? "#eff6ff" : isEgo ? "#042f2e" : isLight ? "#0f172a" : "#e2e8f0";
      ctx.fillText(label, px + 6, py + 11.5);
      ctx.restore();
    }
  }

  return v.isStaticParked || v.parkedOnly
    ? null
    : { id: v.vehicle_id, screenPt: projectCamPoint(toCamSpace(cam, v.x, v.y, 0.7), W, H, focal) };
}

export default function PerspectiveTwin3D({
  network,
  vehicles,
  roadMetrics,
  roadsideUnits,
  trafficLights = [],
  qosLinks,
  mobilityVehicles,
  sdnFlows,
  selected,
  onSelect,
  simulationTime,
  apiUrl = "http://127.0.0.1:8000",
  theme = "dark",
}) {
  const canvasRef = useRef(null);
  const [camPerspective, setCamPerspective] = useState("chase"); // 'chase' | 'iso'
  const [showLstmRibbon, setShowLstmRibbon] = useState(true);
  const [showOccupancy, setShowOccupancy] = useState(true);
  const [showBeams, setShowBeams] = useState(true);
  const [showRsuTowers, setShowRsuTowers] = useState(true);
  const [showBuildings, setShowBuildings] = useState(true);
  const [showTrees, setShowTrees] = useState(true);
  const [showParking, setShowParking] = useState(true);
  const [tapToGoMode, setTapToGoMode] = useState(false);
  const [tapTarget, setTapTarget] = useState(null);
  const [tapNotice, setTapNotice] = useState("");
  const lastCamRef = useRef(null);
  const tapTargetRef = useRef(null);
  useEffect(() => {
    tapTargetRef.current = tapTarget;
  }, [tapTarget]);

  // Precompute deterministic city props once per network change for smooth 60 FPS
  const cityProps = useMemo(() => buildCityProps(network), [network]);

  const orbitRef = useRef({ yawOffset: 0, pitchOffset: 0, zoom: 1.0 });
  const dragRef = useRef({ active: false, x: 0, y: 0 });
  const dataRef = useRef({
    network,
    cityProps,
    vehicles,
    roadMetrics,
    roadsideUnits,
    trafficLights,
    qosLinks,
    mobilityVehicles,
    sdnFlows,
    selected,
  });
  const interpRef = useRef({
    prev: {},
    curr: {},
    lastUpdateMs: 0,
    interpWindowMs: 180,
    scenario: null,
    camX: 0,
    camY: 0,
    camYaw: 0,
    initialized: false,
  });
  const screenHitboxesRef = useRef([]);

  const egoVehicle =
    (selected && vehicles.find((v) => v.vehicle_id === selected.vehicle_id)) ||
    vehicles.find((v) => v.speed > 1.0) ||
    vehicles[0] ||
    null;

  const egoId = egoVehicle?.vehicle_id ?? null;
  const egoFlow = (sdnFlows?.flows ?? []).find((f) => f.vehicle_id === egoId);
  const egoMobInfo = (mobilityVehicles ?? []).find((m) => m.vehicle_id === egoId);
  const egoOncomingCount = (qosLinks ?? []).filter(
    (l) =>
      l.interaction_type === "ONCOMING" &&
      (l.src_id === egoId || l.dst_id === egoId)
  ).length;
  const totalOncomingCount = (qosLinks ?? []).filter((l) => l.interaction_type === "ONCOMING").length;

  useEffect(() => {
    dataRef.current = {
      network,
      cityProps,
      vehicles,
      roadMetrics,
      roadsideUnits,
      trafficLights,
      qosLinks,
      mobilityVehicles,
      sdnFlows,
      selected,
    };

    const st = interpRef.current;
    const scenarioId = network?.scenario ?? null;
    if (st.scenario !== scenarioId) {
      st.prev = {};
      st.curr = {};
      st.lastUpdateMs = 0;
      st.interpWindowMs = 180;
      st.initialized = false;
      st.scenario = scenarioId;
    }

    const nowMs = performance.now();
    const prevWindow = st.interpWindowMs || 180;
    const prevAlpha = st.lastUpdateMs
      ? Math.min(1, Math.max(0, (nowMs - st.lastUpdateMs) / prevWindow))
      : 1;

    const prevDisplay = {};
    for (const [vid, target] of Object.entries(st.curr)) {
      const p = st.prev[vid] ?? target;
      prevDisplay[vid] = {
        ...target,
        x: p.x + (target.x - p.x) * prevAlpha,
        y: p.y + (target.y - p.y) * prevAlpha,
        speed: p.speed + (target.speed - p.speed) * prevAlpha,
        angle: (p.angle ?? 0) + shortestAngleDiff(p.angle ?? 0, target.angle ?? 0) * prevAlpha,
      };
    }

    const nextCurr = {};
    for (const v of vehicles) nextCurr[v.vehicle_id] = { ...v };
    st.prev = Object.keys(prevDisplay).length ? prevDisplay : nextCurr;
    st.curr = nextCurr;

    if (st.lastUpdateMs > 0) {
      const delta = nowMs - st.lastUpdateMs;
      if (delta >= 40 && delta <= 1200) {
        st.interpWindowMs = Math.max(90, Math.min(520, prevWindow * 0.65 + delta * 0.35));
      }
    }
    st.lastUpdateMs = nowMs;
  }, [network, cityProps, vehicles, roadMetrics, roadsideUnits, trafficLights, qosLinks, mobilityVehicles, sdnFlows, selected]);

  useEffect(() => {
    let rafId = 0;
    const renderFrame = (now) => {
      const canvas = canvasRef.current;
      if (!canvas) {
        rafId = requestAnimationFrame(renderFrame);
        return;
      }

      const dpr = window.devicePixelRatio || 1;
      const rect = canvas.getBoundingClientRect();
      const W = Math.max(320, Math.floor(rect.width));
      const H = Math.max(320, Math.floor(rect.height));
      if (canvas.width !== Math.floor(W * dpr) || canvas.height !== Math.floor(H * dpr)) {
        canvas.width = Math.floor(W * dpr);
        canvas.height = Math.floor(H * dpr);
      }

      const ctx = canvas.getContext("2d");
      ctx.save();
      ctx.scale(dpr, dpr);

      const {
        network: net,
        cityProps: props,
        roadMetrics: rMetrics,
        roadsideUnits: rsus,
        trafficLights: tlsList,
        qosLinks: links,
        mobilityVehicles: mobList,
        sdnFlows: flowsObj,
        selected: sel,
      } = dataRef.current;

      const isLight = theme === "light";
      const timeSec = now * 0.001;

      const st = interpRef.current;
      const winMs = st.interpWindowMs || 180;
      const alpha = st.lastUpdateMs ? Math.min(1, Math.max(0, (now - st.lastUpdateMs) / winMs)) : 1;
      const smoothVehs = [];
      const vehById = {};

      for (const [vid, target] of Object.entries(st.curr)) {
        const prev = st.prev[vid] ?? target;
        const jumpDist = Math.hypot(target.x - prev.x, target.y - prev.y);
        const angle =
          jumpDist > 80
            ? target.angle ?? 0
            : (prev.angle ?? 0) + shortestAngleDiff(prev.angle ?? 0, target.angle ?? 0) * alpha;
        const interpV =
          jumpDist > 80
            ? { ...target }
            : {
                ...target,
                x: prev.x + (target.x - prev.x) * alpha,
                y: prev.y + (target.y - prev.y) * alpha,
                speed: prev.speed + (target.speed - prev.speed) * alpha,
                angle,
              };
        smoothVehs.push(interpV);
        vehById[vid] = interpV;
      }

      const activeEgo =
        (sel && vehById[sel.vehicle_id]) ||
        smoothVehs.find((v) => v.speed > 1.0) ||
        smoothVehs[0] ||
        null;

      // 1. Sky / ground horizon gradient
      const bgGrad = ctx.createLinearGradient(0, 0, 0, H);
      if (isLight) {
        bgGrad.addColorStop(0, "#b8d5f2");
        bgGrad.addColorStop(0.32, "#e3eefb");
        bgGrad.addColorStop(0.50, "#f5f8fc");
        bgGrad.addColorStop(1, "#dde7f3");
      } else {
        bgGrad.addColorStop(0, "#030712");
        bgGrad.addColorStop(0.30, "#091529");
        bgGrad.addColorStop(0.49, "#11223d");
        bgGrad.addColorStop(1, "#060b14");
      }
      ctx.fillStyle = bgGrad;
      ctx.fillRect(0, 0, W, H);

      // Subtle atmospheric horizon glow + distant skyline silhouette
      const horizY = H * 0.43;
      const horizGlow = ctx.createRadialGradient(W * 0.5, horizY, 10, W * 0.5, horizY, W * 0.55);
      if (isLight) {
        horizGlow.addColorStop(0, "rgba(255, 251, 235, 0.55)");
        horizGlow.addColorStop(1, "rgba(255, 251, 235, 0)");
      } else {
        horizGlow.addColorStop(0, "rgba(14, 165, 233, 0.14)");
        horizGlow.addColorStop(1, "rgba(14, 165, 233, 0)");
      }
      ctx.fillStyle = horizGlow;
      ctx.fillRect(0, 0, W, H * 0.65);

      if (!activeEgo) {
        ctx.fillStyle = "#64748b";
        ctx.font = "500 13px Inter, sans-serif";
        ctx.textAlign = "center";
        ctx.fillText("Start the simulation to launch the 3D Perspective Digital Twin view.", W / 2, H / 2);
        ctx.restore();
        rafId = requestAnimationFrame(renderFrame);
        return;
      }

      // Smooth spring camera tracking Ego vehicle
      if (!st.initialized) {
        st.camX = activeEgo.x;
        st.camY = activeEgo.y;
        st.camYaw = activeEgo.angle ?? 0;
        st.initialized = true;
      } else {
        st.camX += (activeEgo.x - st.camX) * 0.14;
        st.camY += (activeEgo.y - st.camY) * 0.14;
        st.camYaw += shortestAngleDiff(st.camYaw, activeEgo.angle ?? 0) * 0.08;
      }

      const orb = orbitRef.current;
      const yawDeg = st.camYaw + orb.yawOffset;
      const yawRad = (yawDeg * Math.PI) / 180;
      const dirX = Math.sin(yawRad);
      const dirY = Math.cos(yawRad);

      const focal = W * (camPerspective === "chase" ? 0.85 : 0.78);
      const cam =
        camPerspective === "chase"
          ? buildCameraBasis(
              st.camX - dirX * (18.0 * orb.zoom),
              st.camY - dirY * (18.0 * orb.zoom),
              Math.max(2.5, 6.8 * orb.zoom + orb.pitchOffset * 0.12),
              st.camX + dirX * 28.0,
              st.camY + dirY * 28.0,
              1.1
            )
          : buildCameraBasis(
              st.camX - dirX * (58.0 * orb.zoom),
              st.camY - dirY * (58.0 * orb.zoom),
              Math.max(12.0, 44.0 * orb.zoom + orb.pitchOffset * 0.35),
              st.camX + dirX * 14.0,
              st.camY + dirY * 14.0,
              0.0
            );
      lastCamRef.current = { cam, W, H, focal };

      // 2. Ground radar grid
      const gridStep = 20;
      const gx0 = Math.floor((st.camX - 180) / gridStep) * gridStep;
      const gy0 = Math.floor((st.camY - 180) / gridStep) * gridStep;
      const radarGridColor = isLight ? "rgba(148, 163, 184, 0.22)" : "rgba(51, 65, 85, 0.16)";
      for (let gx = gx0; gx <= st.camX + 180; gx += gridStep) {
        drawWorldLine(ctx, cam, [gx, gy0, 0], [gx, st.camY + 180, 0], radarGridColor, 0.8, null, W, H, focal);
      }
      for (let gy = gy0; gy <= st.camY + 180; gy += gridStep) {
        drawWorldLine(ctx, cam, [gx0, gy, 0], [st.camX + 180, gy, 0], radarGridColor, 0.8, null, W, H, focal);
      }

      // 3. Urban Parks & walkways (flat ground layer)
      if (showTrees) {
        for (const park of props?.parks ?? []) {
          const { minX, maxX, minY, maxY } = park.bb;
          const pCx = (minX + maxX) * 0.5;
          const pCy = (minY + maxY) * 0.5;
          if ((pCx - st.camX) ** 2 + (pCy - st.camY) ** 2 > 340 * 340) continue;
          fillWorldPoly(
            ctx, cam,
            park.shape.map(([x, y]) => [x, y, 0.012]),
            isLight ? "rgba(34, 197, 94, 0.26)" : "rgba(16, 185, 129, 0.22)",
            isLight ? "rgba(22, 163, 74, 0.55)" : "rgba(52, 211, 153, 0.45)",
            1.2, W, H, focal
          );
          // Park paved cross paths & central plaza
          drawWorldLine(ctx, cam, [minX + 10, pCy, 0.018], [maxX - 10, pCy, 0.018], isLight ? "rgba(241,245,249,0.85)" : "rgba(71,85,105,0.65)", 3.0, null, W, H, focal);
          drawWorldLine(ctx, cam, [pCx, minY + 10, 0.018], [pCx, maxY - 10, 0.018], isLight ? "rgba(241,245,249,0.85)" : "rgba(71,85,105,0.65)", 3.0, null, W, H, focal);
          fillWorldPoly(
            ctx, cam,
            [[pCx - 7, pCy - 7, 0.02], [pCx + 7, pCy - 7, 0.02], [pCx + 7, pCy + 7, 0.02], [pCx - 7, pCy + 7, 0.02]],
            isLight ? "#e2e8f0" : "#334155",
            isLight ? "#94a3b8" : "#64748b",
            0.9, W, H, focal
          );
        }
      }

      // 4. Parking lot ground pads & bay markings
      const visibleLots = [];
      if (showParking) {
        for (const lot of props?.parkingLots ?? []) {
          if ((lot.cx - st.camX) ** 2 + (lot.cy - st.camY) ** 2 > 260 * 260) continue;
          draw3DParkingGround(ctx, cam, lot, isLight, W, H, focal);
          visibleLots.push(lot);
        }
      }

      // 5. Roads with raised sidewalks, zebra crosswalks, stop bars & lane dividers
      const roadCongestion = {};
      for (const rm of rMetrics ?? []) roadCongestion[rm.road_id] = rm.congestion_level;

      const viewRadSq = 380 * 380;
      const roadAsphalt = isLight ? "#94a3b8" : "#1c273d";
      const sidewalkCol = isLight ? "#e2e8f0" : "#253147";
      const laneDividerCol = isLight ? "rgba(255, 255, 255, 0.88)" : "rgba(226, 232, 240, 0.55)";
      const centerLineCol = isLight ? "rgba(255, 255, 255, 0.48)" : "rgba(148, 163, 184, 0.28)";
      const freeCurb = isLight ? "#475569" : "#3b4c6b";

      for (const edge of net?.edges ?? []) {
        const shape = edge.shape;
        if (!shape || shape.length < 2) continue;
        const pMid = shape[Math.floor(shape.length / 2)];
        const dSq = (pMid[0] - st.camX) ** 2 + (pMid[1] - st.camY) ** 2;
        if (dSq > viewRadSq && (shape[0][0] - st.camX) ** 2 + (shape[0][1] - st.camY) ** 2 > viewRadSq) {
          continue;
        }

        const totalW = Math.max(3.6, edge.width ?? (edge.lanes ? edge.lanes * 3.2 : 3.6));
        const halfW = totalW * 0.5;
        const swW = halfW + 2.6;
        const lanes = Math.max(1, edge.lanes ?? 1);
        const congLevel = roadCongestion[edge.id];
        const curbColor = ROAD_ACCENT[congLevel] ?? freeCurb;

        for (let i = 0; i < shape.length - 1; i++) {
          const [x1, y1] = shape[i];
          const [x2, y2] = shape[i + 1];
          const dx = x2 - x1;
          const dy = y2 - y1;
          const len = Math.hypot(dx, dy);
          if (len < 0.2) continue;
          const ux = dx / len;
          const uy = dy / len;
          const nx = -uy;
          const ny = dx / len;

          // Concrete sidewalk apron
          fillWorldPoly(
            ctx, cam,
            [[x1 - nx * swW, y1 - ny * swW, 0.008], [x1 + nx * swW, y1 + ny * swW, 0.008], [x2 + nx * swW, y2 + ny * swW, 0.008], [x2 - nx * swW, y2 - ny * swW, 0.008]],
            sidewalkCol, null, 0, W, H, focal
          );

          // Road asphalt surface
          fillWorldPoly(
            ctx, cam,
            [[x1 - nx * halfW, y1 - ny * halfW, 0.014], [x1 + nx * halfW, y1 + ny * halfW, 0.014], [x2 + nx * halfW, y2 + ny * halfW, 0.014], [x2 - nx * halfW, y2 - ny * halfW, 0.014]],
            roadAsphalt, null, 0, W, H, focal
          );

          // Curb borders (glowing red/amber on congestion)
          drawWorldLine(ctx, cam, [x1 - nx * halfW, y1 - ny * halfW, 0.022], [x2 - nx * halfW, y2 - ny * halfW, 0.022], curbColor, 1.5, null, W, H, focal);
          drawWorldLine(ctx, cam, [x1 + nx * halfW, y1 + ny * halfW, 0.022], [x2 + nx * halfW, y2 + ny * halfW, 0.022], curbColor, 1.5, null, W, H, focal);

          // Lane dividers
          if (lanes > 1) {
            for (let lIdx = 1; lIdx < lanes; lIdx++) {
              const offset = -halfW + (totalW * lIdx) / lanes;
              drawWorldLine(ctx, cam, [x1 + nx * offset, y1 + ny * offset, 0.022], [x2 + nx * offset, y2 + ny * offset, 0.022], laneDividerCol, 1.3, [8, 8], W, H, focal);
            }
          } else {
            drawWorldLine(ctx, cam, [x1, y1, 0.022], [x2, y2, 0.022], centerLineCol, 1.0, [6, 10], W, H, focal);
          }

          // Zebra crosswalk + stop bar at road exit end
          if (len > 30 && i === shape.length - 2) {
            const cwStart = Math.max(4, len - 6.0);
            const cwEnd = Math.max(6, len - 2.2);
            const nStripes = Math.max(3, Math.floor(totalW / 1.45));
            for (let s = 0; s < nStripes; s++) {
              const off = -halfW + 0.65 + (s * (totalW - 1.3)) / Math.max(1, nStripes - 1);
              drawWorldLine(
                ctx, cam,
                [x1 + ux * cwStart + nx * off, y1 + uy * cwStart + ny * off, 0.026],
                [x1 + ux * cwEnd + nx * off, y1 + uy * cwEnd + ny * off, 0.026],
                isLight ? "rgba(255,255,255,0.92)" : "rgba(241,245,249,0.72)",
                2.0, null, W, H, focal
              );
            }
            const sbDist = Math.max(2, len - 7.4);
            drawWorldLine(
              ctx, cam,
              [x1 + ux * sbDist - nx * (halfW - 0.3), y1 + uy * sbDist - ny * (halfW - 0.3), 0.026],
              [x1 + ux * sbDist + nx * (halfW - 0.3), y1 + uy * sbDist + ny * (halfW - 0.3), 0.026],
              isLight ? "rgba(255,255,255,0.95)" : "rgba(241,245,249,0.8)",
              2.2, null, W, H, focal
            );
          }
        }
      }

      // 6. Ego Occupancy & Flow Grid + Animated Floating 3D Navigation Chevrons
      const mobMap = {};
      for (const m of mobList ?? []) mobMap[m.vehicle_id] = m;
      const egoMob = mobMap[activeEgo.vehicle_id];

      if (showOccupancy) {
        drawOccupancyFlowGrid(ctx, cam, activeEgo, smoothVehs, net?.buildings, mobMap, timeSec, isLight, W, H, focal);
      }

      if (showLstmRibbon && egoMob) {
        const rawSteps = [egoMob.pred_1s, egoMob.pred_2s, egoMob.pred_3s, egoMob.pred_4s, egoMob.pred_5s].filter(Boolean);
        if (rawSteps.length >= 2) {
          const pathPts = [[activeEgo.x, activeEgo.y]];
          for (const p of rawSteps) {
            const px = typeof p.dx === "number" ? activeEgo.x + p.dx : p.x;
            const py = typeof p.dy === "number" ? activeEgo.y + p.dy : p.y;
            if (Number.isFinite(px) && Number.isFinite(py)) pathPts.push([px, py]);
          }
          const man = egoMob.maneuver ?? "CRUISING";
          const railRgb =
            man === "STOPPING"
              ? "239, 68, 68"
              : man === "BRAKING"
              ? "245, 158, 11"
              : man === "TURNING_LEFT" || man === "TURNING_RIGHT"
              ? "52, 211, 153"
              : "6, 182, 212";
          const ribbonHalf = 0.92;
          for (let i = 0; i < pathPts.length - 1; i++) {
            const [ax, ay] = pathPts[i];
            const [bx, by] = pathPts[i + 1];
            const dx = bx - ax;
            const dy = by - ay;
            const len = Math.hypot(dx, dy);
            if (len < 0.15) continue;
            const nx = (-dy / len) * ribbonHalf;
            const ny = (dx / len) * ribbonHalf;
            const fade = Math.max(0.11, 0.34 - i * 0.05);
            fillWorldPoly(
              ctx, cam,
              [[ax - nx, ay - ny, 0.05], [ax + nx, ay + ny, 0.05], [bx + nx, by + ny, 0.05], [bx - nx, by - ny, 0.05]],
              `rgba(${railRgb}, ${fade.toFixed(2)})`, null, 0, W, H, focal
            );
            // Glowing side guide rails
            drawWorldLine(ctx, cam, [ax - nx, ay - ny, 0.06], [bx - nx, by - ny, 0.06], `rgba(${railRgb}, 0.85)`, 2.0, null, W, H, focal);
            drawWorldLine(ctx, cam, [ax + nx, ay + ny, 0.06], [bx + nx, by + ny, 0.06], `rgba(${railRgb}, 0.85)`, 2.0, null, W, H, focal);

            // Animated floating 3D forward navigation chevrons (>>>) scrolling along the path
            const phase = (timeSec * 1.4) % 1.0;
            for (const baseU of [0.22, 0.72]) {
              const u = (baseU + phase) % 1.0;
              const cx = ax + dx * u;
              const cy = ay + dy * u;
              const ux = dx / len;
              const uy = dy / len;
              const tipZ = 0.24;
              const wingBack = 0.9;
              drawWorldLine(ctx, cam, [cx - ux * wingBack - nx * 0.65, cy - uy * wingBack - ny * 0.65, tipZ], [cx, cy, tipZ], `rgba(${railRgb}, 0.95)`, 2.2, null, W, H, focal);
              drawWorldLine(ctx, cam, [cx - ux * wingBack + nx * 0.65, cy - uy * wingBack + ny * 0.65, tipZ], [cx, cy, tipZ], `rgba(${railRgb}, 0.95)`, 2.2, null, W, H, focal);
            }
          }
          // Horizon tip marker (raised slightly to avoid overlapping vehicle labels)
          const tipPt = pathPts[pathPts.length - 1];
          const hCam = toCamSpace(cam, tipPt[0], tipPt[1], 1.25);
          if (hCam.z > 1) {
            const hs = projectCamPoint(hCam, W, H, focal);
            const tipLbl = `t+5s · ${man.replace("_", " ")}`;
            ctx.save();
            ctx.font = "700 9.5px 'JetBrains Mono', monospace";
            const tw = ctx.measureText(tipLbl).width;
            const tx = hs.x - (tw + 10) * 0.5;
            const ty = hs.y - 16;
            ctx.fillStyle = "rgba(8, 51, 68, 0.90)";
            ctx.strokeStyle = `rgb(${railRgb})`;
            ctx.lineWidth = 1;
            ctx.beginPath();
            ctx.roundRect(tx, ty, tw + 10, 15, 4);
            ctx.fill();
            ctx.stroke();
            ctx.fillStyle = "#ecfeff";
            ctx.fillText(tipLbl, tx + 5, ty + 10.5);
            ctx.restore();
          }
        }
      }

      // 6B. Interactive "Tap-to-Go" animated destination beacon pin on road
      const tgt = tapTargetRef.current;
      if (tgt) {
        const ringR = 2.6 + 1.1 * Math.sin(timeSec * 4.5);
        const segs = 12;
        for (let s = 0; s < segs; s++) {
          const a0 = (s * 2 * Math.PI) / segs;
          const a1 = ((s + 1) * 2 * Math.PI) / segs;
          drawWorldLine(ctx, cam, [tgt.x + Math.cos(a0) * ringR, tgt.y + Math.sin(a0) * ringR, 0.14], [tgt.x + Math.cos(a1) * ringR, tgt.y + Math.sin(a1) * ringR, 0.14], "#10b981", 2.4, null, W, H, focal);
        }
        drawWorldLine(ctx, cam, [tgt.x, tgt.y, 0.1], [tgt.x, tgt.y, 6.2], "#34d399", 2.4, null, W, H, focal);
        const pCam = toCamSpace(cam, tgt.x, tgt.y, 6.5);
        if (pCam.z > 1) {
          const ps = projectCamPoint(pCam, W, H, focal);
          ctx.save();
          ctx.fillStyle = "#059669";
          ctx.strokeStyle = "#ecfdf5";
          ctx.lineWidth = 1.4;
          ctx.beginPath();
          ctx.arc(ps.x, ps.y, 6.5, 0, Math.PI * 2);
          ctx.fill();
          ctx.stroke();
          ctx.font = "700 10px 'JetBrains Mono', monospace";
          const lbl = `TARGET · ${tgt.edgeId}`;
          const tw = ctx.measureText(lbl).width;
          ctx.fillStyle = "rgba(6, 78, 59, 0.92)";
          ctx.beginPath();
          ctx.roundRect(ps.x - (tw + 10) * 0.5, ps.y - 24, tw + 10, 15, 4);
          ctx.fill();
          ctx.fillStyle = "#d1fae5";
          ctx.fillText(lbl, ps.x - tw * 0.5, ps.y - 13.5);
          ctx.restore();
        }
      }

      // 7. 3D Roadside Unit (RSU) Towers
      const rsuMap = {};
      for (const rsu of rsus ?? []) {
        rsuMap[rsu.rsu_id] = rsu;
        if (!showRsuTowers) continue;
        if ((rsu.x - st.camX) ** 2 + (rsu.y - st.camY) ** 2 > viewRadSq) continue;
        const active = (rsu.observed_vehicle_count ?? 0) > 0;
        const poleColor = active ? "#22c55e" : "#64748b";
        drawWorldLine(ctx, cam, [rsu.x, rsu.y, 0], [rsu.x, rsu.y, 6.6], poleColor, 2.6, null, W, H, focal);
        const topCam = toCamSpace(cam, rsu.x, rsu.y, 6.9);
        if (topCam.z > 1) {
          const topScr = projectCamPoint(topCam, W, H, focal);
          ctx.beginPath();
          ctx.arc(topScr.x, topScr.y, active ? 5.5 : 4, 0, Math.PI * 2);
          ctx.fillStyle = poleColor;
          ctx.fill();
          ctx.font = "700 10px 'JetBrains Mono', monospace";
          ctx.fillStyle = active ? (isLight ? "#15803d" : "#86efac") : isLight ? "#475569" : "#94a3b8";
          ctx.fillText(rsu.rsu_id, topScr.x + 8, topScr.y + 3);
        }
      }

      // 8. Combined Painter's Algorithm Depth-Sorted 3D Scene Items
      const sceneItems = [];

      if (showBuildings) {
        for (const b of net?.buildings ?? []) {
          if (b.kind === "park" || !b.shape || b.shape.length < 3) continue;
          let cx = 0;
          let cy = 0;
          for (const [bx, by] of b.shape) {
            cx += bx;
            cy += by;
          }
          cx /= b.shape.length;
          cy /= b.shape.length;
          if ((cx - st.camX) ** 2 + (cy - st.camY) ** 2 > 270 * 270) continue;
          const zCam = toCamSpace(cam, cx, cy, (b.height ?? 14) * 0.5).z;
          if (zCam > -20 && zCam < 290) {
            sceneItems.push({ kind: "building", zCam, b });
          }
        }
      }

      if (showTrees) {
        for (const tree of props?.trees ?? []) {
          if ((tree.x - st.camX) ** 2 + (tree.y - st.camY) ** 2 > 220 * 220) continue;
          const zCam = toCamSpace(cam, tree.x, tree.y, tree.height * 0.5).z;
          if (zCam > 1.2 && zCam < 220) {
            sceneItems.push({ kind: "tree", zCam, tree });
          }
        }
        for (const lamp of props?.streetlights ?? []) {
          if ((lamp.x - st.camX) ** 2 + (lamp.y - st.camY) ** 2 > 200 * 200) continue;
          const zCam = toCamSpace(cam, lamp.x, lamp.y, 3.0).z;
          if (zCam > 1.2 && zCam < 200) {
            sceneItems.push({ kind: "lamp", zCam, lamp });
          }
        }
      }

      for (const lot of visibleLots) {
        const signCam = toCamSpace(cam, lot.cx, lot.cy, 2.0);
        if (signCam.z > 1.2 && signCam.z < 220) {
          sceneItems.push({ kind: "parkSign", zCam: signCam.z, lot });
        }
        // Static parked vehicles
        for (const sc of lot.staticCars) {
          const [wx, wy] = localToWorld(lot.cx, lot.cy, lot.angleDeg, sc.lx, sc.ly, 0);
          const zCam = toCamSpace(cam, wx, wy, 0.7).z;
          if (zCam > 1.2 && zCam < 220) {
            sceneItems.push({
              kind: "veh",
              zCam,
              v: {
                vehicle_id: `P-${lot.id}`,
                x: wx,
                y: wy,
                angle: lot.angleDeg + sc.yawOffset,
                speed: 0,
                acceleration: 0,
                vehicle_type: sc.isSuv ? "suv" : "car",
                parkedPalette: sc.palette,
                parkedOnly: true,
              },
            });
          }
        }
        // Live animated car parking into / reversing out of bay
        const animCar = getAnimatedParkingCar(lot, timeSec);
        const azCam = toCamSpace(cam, animCar.x, animCar.y, 0.7).z;
        if (azCam > 1.2 && azCam < 220) {
          sceneItems.push({ kind: "veh", zCam: azCam, v: animCar });
        }
      }

      const signals = tlsList?.length ? tlsList : net?.traffic_lights ?? [];
      for (const tl of signals) {
        if ((tl.x - st.camX) ** 2 + (tl.y - st.camY) ** 2 > 240 * 240) continue;
        const zCam = toCamSpace(cam, tl.x, tl.y, 2.5).z;
        if (zCam > 1.2 && zCam < 240) {
          sceneItems.push({ kind: "tls", zCam, tl });
        }
      }

      for (const v of smoothVehs) {
        const zCam = toCamSpace(cam, v.x, v.y, 0).z;
        if (zCam > 1.2 && zCam < 280) {
          sceneItems.push({ kind: "veh", zCam, v });
        }
      }

      // Painter's Algorithm sort: farthest-to-nearest
      sceneItems.sort((a, b) => b.zCam - a.zCam);

      const hitboxes = [];
      for (const item of sceneItems) {
        if (item.kind === "building") {
          draw3DBuilding(ctx, cam, item.b, isLight, W, H, focal);
        } else if (item.kind === "tree") {
          draw3DTree(ctx, cam, item.tree, timeSec, isLight, W, H, focal);
        } else if (item.kind === "lamp") {
          draw3DStreetlight(ctx, cam, item.lamp, isLight, W, H, focal);
        } else if (item.kind === "parkSign") {
          draw3DParkingSign(ctx, cam, item.lot, W, H, focal);
        } else if (item.kind === "tls") {
          draw3DTrafficLight(ctx, cam, item.tl, isLight, W, H, focal);
        } else {
          const { v } = item;
          const isEgo = !v.parkedOnly && !v.isStaticParked && v.vehicle_id === activeEgo.vehicle_id;
          const isSel = !v.parkedOnly && !v.isStaticParked && sel?.vehicle_id === v.vehicle_id;
          const res = draw3DVehicle(ctx, cam, v, isEgo, isSel, timeSec, egoMob?.maneuver, isLight, W, H, focal);
          if (res?.screenPt) {
            hitboxes.push({ id: v.vehicle_id, raw: v, x: res.screenPt.x, y: res.screenPt.y });
          }
        }
      }
      screenHitboxesRef.current = hitboxes;

      // 9. Elevated V2V/V2I Wireless Beams (highlighting ONCOMING & CROSSING) & Active Ego OpenFlow Route
      if (showBeams) {
        const oncomingLabels = [];
        for (const link of links ?? []) {
          const a = vehById[link.src_id] || rsuMap[link.src_id];
          const b = vehById[link.dst_id] || rsuMap[link.dst_id];
          if (!a || !b) continue;
          const touchesEgo = link.src_id === activeEgo.vehicle_id || link.dst_id === activeEgo.vehicle_id;
          const isOncoming = link.interaction_type === "ONCOMING";
          const isCrossing = link.interaction_type === "CROSSING";
          if (!touchesEgo && !isOncoming && (a.x - st.camX) ** 2 + (a.y - st.camY) ** 2 > 180 * 180) continue;
          if (!touchesEgo && isOncoming && (a.x - st.camX) ** 2 + (a.y - st.camY) ** 2 > 220 * 220) continue;

          const za = link.src_id.startsWith("RSU-") ? 6.6 : 1.5;
          const zb = link.dst_id.startsWith("RSU-") ? 6.6 : 1.5;
          const midZ = Math.max(za, zb) + (isOncoming ? (touchesEgo ? 3.8 : 2.5) : touchesEgo ? 3.1 : 1.8);
          const mx = (a.x + b.x) * 0.5;
          const my = (a.y + b.y) * 0.5;
          const state = link.hmm?.current_state ?? "GOOD";
          const c = isOncoming
            ? "#fb923c"
            : isCrossing
            ? "#eab308"
            : HMM_BEAM_COLORS[state] ?? "#3b82f6";
          const lw = isOncoming
            ? touchesEgo
              ? 2.8
              : 1.8
            : isCrossing
            ? touchesEgo
              ? 2.2
              : 1.3
            : touchesEgo
            ? 2.0
            : 1.0;
          const dash = isOncoming
            ? [5, 4]
            : isCrossing || state === "DEGRADING" || state === "CRITICAL"
            ? [4, 4]
            : null;
          drawWorldLine(ctx, cam, [a.x, a.y, za], [mx, my, midZ], c, lw, dash, W, H, focal);
          drawWorldLine(ctx, cam, [mx, my, midZ], [b.x, b.y, zb], c, lw, dash, W, H, focal);

          if (touchesEgo && isOncoming) {
            oncomingLabels.push({
              dist: Number(link.distance_m ?? Math.hypot(a.x - b.x, a.y - b.y)),
              eta: link.time_to_pass_s,
              mx,
              my,
              midZ,
            });
            // Animated wireless packet pulse along oncoming beam
            const pu = (timeSec * 0.95) % 1.0;
            const px = a.x + (b.x - a.x) * pu;
            const py = a.y + (b.y - a.y) * pu;
            const pz = za + (midZ - za) * (1 - Math.abs(pu * 2 - 1));
            const pCam = toCamSpace(cam, px, py, pz);
            if (pCam.z > 1) {
              const ps = projectCamPoint(pCam, W, H, focal);
              ctx.beginPath();
              ctx.arc(ps.x, ps.y, 3.2, 0, Math.PI * 2);
              ctx.fillStyle = "#ffedd5";
              ctx.fill();
            }
          }
        }

        // Floating midpoint pills for up to 4 closest oncoming V2V links touching Ego
        oncomingLabels.sort((u, v) => u.dist - v.dist);
        for (const ol of oncomingLabels.slice(0, 4)) {
          const midCam = toCamSpace(cam, ol.mx, ol.my, ol.midZ + 0.4);
          if (midCam.z > 1.5 && midCam.z < 200) {
            const ms = projectCamPoint(midCam, W, H, focal);
            const etaTxt = ol.eta != null ? ` · ETA ${Number(ol.eta).toFixed(1)}s` : "";
            const lbl = `⇄ ONCOMING · ${ol.dist.toFixed(0)}m${etaTxt}`;
            ctx.save();
            ctx.font = "700 9.5px 'JetBrains Mono', monospace";
            const tw = ctx.measureText(lbl).width;
            const px = ms.x - (tw + 10) * 0.5;
            const py = ms.y - 8;
            ctx.fillStyle = "rgba(124, 45, 18, 0.90)";
            ctx.strokeStyle = "#fb923c";
            ctx.lineWidth = 1.1;
            ctx.beginPath();
            ctx.roundRect(px, py, tw + 10, 15, 4);
            ctx.fill();
            ctx.stroke();
            ctx.fillStyle = "#ffedd5";
            ctx.fillText(lbl, px + 5, py + 10.5);
            ctx.restore();
          }
        }

        const activeFlow = (flowsObj?.flows ?? []).find((f) => f.vehicle_id === activeEgo.vehicle_id);
        if (activeFlow?.path?.length >= 2) {
          for (let i = 0; i < activeFlow.path.length - 1; i++) {
            const na = vehById[activeFlow.path[i]] || rsuMap[activeFlow.path[i]];
            const nb = vehById[activeFlow.path[i + 1]] || rsuMap[activeFlow.path[i + 1]];
            if (!na || !nb) continue;
            const za = activeFlow.path[i].startsWith("RSU-") ? 6.8 : 2.1;
            const zb = activeFlow.path[i + 1].startsWith("RSU-") ? 6.8 : 2.1;
            drawWorldLine(ctx, cam, [na.x, na.y, za], [nb.x, nb.y, zb], "#d946ef", 3.0, null, W, H, focal);
            const pu = (timeSec * 1.15 + i * 0.3) % 1.0;
            const pCam = toCamSpace(cam, na.x + (nb.x - na.x) * pu, na.y + (nb.y - na.y) * pu, za + (zb - za) * pu);
            if (pCam.z > 1) {
              const ps = projectCamPoint(pCam, W, H, focal);
              ctx.beginPath();
              ctx.arc(ps.x, ps.y, 3.6, 0, Math.PI * 2);
              ctx.fillStyle = "#fae8ff";
              ctx.fill();
            }
          }
        }
      }

      ctx.restore();
      rafId = requestAnimationFrame(renderFrame);
    };

    rafId = requestAnimationFrame(renderFrame);
    return () => cancelAnimationFrame(rafId);
  }, [camPerspective, showLstmRibbon, showOccupancy, showBeams, showRsuTowers, showBuildings, showTrees, showParking, theme]);

  const handleCanvasClick = async (e) => {
    const rect = canvasRef.current?.getBoundingClientRect();
    if (!rect) return;
    const cx = e.clientX - rect.left;
    const cy = e.clientY - rect.top;

    // Interactive "Tap-to-Go" mode projects click onto road plane (z=0) & reroutes Ego via TraCI
    if (tapToGoMode && egoId && lastCamRef.current) {
      const { cam, W, H, focal } = lastCamRef.current;
      const gPt = screenToGroundWorld(cam, cx, cy, W, H, focal);
      if (gPt) {
        const hit = findNearestEdge(gPt.x, gPt.y, dataRef.current.network?.edges);
        if (hit) {
          setTapTarget({ edgeId: hit.edgeId, x: hit.x, y: hit.y });
          setTapNotice(`Sending ${egoId} → ${hit.edgeId}…`);
          try {
            const res = await fetch(`${apiUrl}/api/vehicles/${encodeURIComponent(egoId)}/reroute`, {
              method: "POST",
              headers: { "Content-Type": "application/json" },
              body: JSON.stringify({ target_edge: hit.edgeId }),
            });
            const data = await res.json();
            if (!res.ok) throw new Error(data.detail || "Reroute failed");
            setTapNotice(`✓ Tap-to-Go: ${egoId} → edge ${hit.edgeId}`);
          } catch (err) {
            setTapNotice(`⚠ ${err.message}`);
          }
          return;
        }
      }
      setTapNotice("Click closer to a road or intersection.");
      return;
    }

    let best = null;
    let bestDist = 28;
    for (const hb of screenHitboxesRef.current) {
      const d = Math.hypot(hb.x - cx, hb.y - cy);
      if (d < bestDist) {
        bestDist = d;
        best = hb.raw;
      }
    }
    if (best) onSelect(best);
  };

  const onMouseDown = (e) => {
    dragRef.current = { active: true, x: e.clientX, y: e.clientY };
  };
  const onMouseMove = (e) => {
    if (!dragRef.current.active) return;
    const dx = e.clientX - dragRef.current.x;
    const dy = e.clientY - dragRef.current.y;
    dragRef.current.x = e.clientX;
    dragRef.current.y = e.clientY;
    orbitRef.current.yawOffset += dx * 0.35;
    orbitRef.current.pitchOffset = Math.max(-30, Math.min(80, orbitRef.current.pitchOffset + dy * 0.35));
  };
  const onMouseUp = () => {
    dragRef.current.active = false;
  };
  const onWheel = (e) => {
    e.preventDefault();
    const factor = e.deltaY > 0 ? 1.08 : 0.92;
    orbitRef.current.zoom = Math.max(0.45, Math.min(2.6, orbitRef.current.zoom * factor));
  };

  useEffect(() => {
    const el = canvasRef.current;
    if (!el) return;
    el.addEventListener("wheel", onWheel, { passive: false });
    return () => el.removeEventListener("wheel", onWheel);
  }, []);

  const speedKmh = egoVehicle ? (egoVehicle.speed * 3.6).toFixed(0) : "0";
  const gear = egoVehicle && egoVehicle.speed > 0.2 ? "D" : "P";

  return (
    <div className="twin3d-wrap">
      <canvas
        ref={canvasRef}
        className="twin3d-canvas"
        onClick={handleCanvasClick}
        onMouseDown={onMouseDown}
        onMouseMove={onMouseMove}
        onMouseUp={onMouseUp}
        onMouseLeave={onMouseUp}
      />

      {/* Real-Time Cockpit Telemetry HUD */}
      {egoVehicle && (
        <div className="twin3d-hud">
          <div className="twin3d-speed-row">
            <span className="twin3d-gear">{gear}</span>
            <div className="twin3d-speed-val">
              <strong>{speedKmh}</strong>
              <small>km/h ({egoVehicle.speed.toFixed(1)} m/s)</small>
            </div>
          </div>
          <div className="twin3d-meta">
            <div>
              <span>EGO VEHICLE</span>
              <select
                className="twin3d-select"
                value={egoId ?? ""}
                onChange={(e) => {
                  const found = vehicles.find((v) => v.vehicle_id === e.target.value);
                  if (found) onSelect(found);
                }}
              >
                {vehicles.slice(0, 60).map((v) => (
                  <option key={v.vehicle_id} value={v.vehicle_id}>
                    {v.vehicle_id} ({(v.speed * 3.6).toFixed(0)} km/h)
                  </option>
                ))}
              </select>
            </div>
            <div>
              <span>ROAD SEGMENT</span>
              <strong className="mono">
                {egoVehicle.road_id} · {(egoVehicle.vehicle_type ?? "car").toUpperCase()}
              </strong>
            </div>
            <div>
              <span>LSTM PREDICTION</span>
              <strong style={{ color: "#22d3ee" }}>
                {egoMobInfo?.maneuver
                  ? `${egoMobInfo.maneuver.replace("_", " ")} · 3s: ${Number(egoMobInfo.predicted_speed_3s_mps ?? 0).toFixed(1)} m/s`
                  : "Warming window"}
              </strong>
            </div>
            <div>
              <span>ONCOMING V2V</span>
              <strong style={{ color: egoOncomingCount > 0 ? "#fb923c" : "#94a3b8" }}>
                {egoOncomingCount} touching Ego ({totalOncomingCount} total)
              </strong>
            </div>
            <div>
              <span>SDN OPENFLOW</span>
              <strong style={{ color: egoFlow ? "#a855f7" : "#94a3b8" }}>
                {egoFlow ? `${egoFlow.path.join(" → ")} (${egoFlow.selected_by})` : "Scanning RSU"}
              </strong>
            </div>
            <div>
              <span>SIM CLOCK</span>
              <strong className="mono">{Number(simulationTime ?? 0).toFixed(1)}s</strong>
            </div>
            <div>
              <span>RENDER ENGINE</span>
              <strong style={{ fontSize: 10, color: "#06b6d4" }}>
                Perspective · Painter&apos;s Z-Sort · S–H Clip
              </strong>
            </div>
          </div>
        </div>
      )}

      {/* Top-right 3D Camera Switch */}
      <div className="twin3d-controls">
        <div className="map-view-switcher">
          <button
            className={`map-view-btn${camPerspective === "chase" ? " map-view-btn--active" : ""}`}
            onClick={() => setCamPerspective("chase")}
          >
            3D Chase Camera
          </button>
          <button
            className={`map-view-btn${camPerspective === "iso" ? " map-view-btn--active" : ""}`}
            onClick={() => setCamPerspective("iso")}
          >
            3D Isometric
          </button>
        </div>
        <button
          className={`twin-layer-chip${tapToGoMode ? " twin-layer-chip--on" : ""}`}
          style={tapToGoMode ? { borderColor: "#10b981", color: "#34d399" } : undefined}
          onClick={() => {
            setTapToGoMode((v) => !v);
            setTapNotice("");
          }}
          title="Click any road in 3D view to send a live Tap-to-Go detour to the Ego vehicle"
        >
          ◎ Tap-to-Go: {tapToGoMode ? "ON" : "OFF"}
        </button>
        <button
          className="twin-layer-chip"
          onClick={() => {
            orbitRef.current = { yawOffset: 0, pitchOffset: 0, zoom: 1.0 };
          }}
        >
          ⌖ Reset Camera
        </button>
        {tapNotice && (
          <div
            className="twin-layer-chip"
            style={{ background: "rgba(6, 78, 59, 0.92)", borderColor: "#34d399", color: "#ecfdf5" }}
          >
            {tapNotice}
          </div>
        )}
      </div>

      {/* Bottom layer toggles */}
      <div className="twin-layer-bar">
        <button
          className={`twin-layer-chip${showLstmRibbon ? " twin-layer-chip--on" : ""}`}
          onClick={() => setShowLstmRibbon((v) => !v)}
        >
          ● 3D Chevrons
        </button>
        <button
          className={`twin-layer-chip${showOccupancy ? " twin-layer-chip--on" : ""}`}
          onClick={() => setShowOccupancy((v) => !v)}
        >
          ● Occupancy Flow
        </button>
        <button
          className={`twin-layer-chip${showBeams ? " twin-layer-chip--on" : ""}`}
          onClick={() => setShowBeams((v) => !v)}
        >
          ● V2X &amp; Oncoming Beams ({totalOncomingCount})
        </button>
        <button
          className={`twin-layer-chip${showBuildings ? " twin-layer-chip--on" : ""}`}
          onClick={() => setShowBuildings((v) => !v)}
        >
          ● Buildings ({(network?.buildings ?? []).length})
        </button>
        <button
          className={`twin-layer-chip${showTrees ? " twin-layer-chip--on" : ""}`}
          onClick={() => setShowTrees((v) => !v)}
        >
          ● Trees &amp; Lights ({cityProps.trees.length})
        </button>
        <button
          className={`twin-layer-chip${showParking ? " twin-layer-chip--on" : ""}`}
          onClick={() => setShowParking((v) => !v)}
        >
          ● Parking ({cityProps.parkingLots.length})
        </button>
        <button
          className={`twin-layer-chip${showRsuTowers ? " twin-layer-chip--on" : ""}`}
          onClick={() => setShowRsuTowers((v) => !v)}
        >
          ● RSU Towers
        </button>
      </div>
    </div>
  );
}
