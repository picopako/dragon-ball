import {
  BufferAttribute, BufferGeometry, Matrix3, Matrix4, Mesh, Sphere, Vector3,
  type Camera, type Material,
} from 'three';
import { FrustumSet, quantizeAttributes, type OccluderCylinder, type OccluderDisk, type OccluderRoom } from '../core/cull';

export interface StaticPart {
  geometry: BufferGeometry;
  matrix: Matrix4;
  minDist?: number;
  maxDist?: number;
  castShadow?: boolean;
  tintLeaf?: boolean;
}

export interface ClusterSet {
  readonly geometry: BufferGeometry;
  readonly count: number;
  readonly centers: Float32Array;   // [cx, cy, cz, radius] * count
  readonly boxes: Float32Array;     // [minX, minY, minZ, maxX, maxY, maxZ] * count
  readonly minDists: Float32Array;  // count
  readonly maxDists: Float32Array;  // count
  readonly castFlags: Uint8Array;   // count
  readonly byteStarts: Int32Array;  // count
  readonly indexCounts: Int32Array; // count
  readonly bytesPerIndex: number;
}

const _v = new Vector3();
const _n = new Vector3();
const _nMat = new Matrix3();
const _shadowFrustum = new FrustumSet();

function morton2D(x: number, z: number): number {
  let a = x & 0xff, b = z & 0xff;
  a = (a | (a << 4)) & 0x0f0f;
  a = (a | (a << 2)) & 0x3333;
  a = (a | (a << 1)) & 0x5555;
  b = (b | (b << 4)) & 0x0f0f;
  b = (b | (b << 2)) & 0x3333;
  b = (b | (b << 1)) & 0x5555;
  return a | (b << 1);
}

/**
 * 把同材质的一组静态网格合并到单一世界坐标缓冲：
 *  - 封闭圆殿内堂单独归入各自整殿宏块（roomId = 1..N），殿外按 32～120 m 粗粒度空间宏块分桶，相邻可见宏块自动归并为极少连续绘制段；
 *  - 簇内严格保持原始 GLB meshopt 连续三角面顺序并按簇顺序线性重排顶点，供 WEBGL_multi_draw 单次提交。
 */
export function buildClusterSet(
  parts: readonly StaticPart[],
  cellSize = 32,
  keepBark = false,
  rooms: readonly OccluderRoom[] = [],
): ClusterSet {
  let totalVerts = 0;
  let totalTris = 0;
  let hasUv = false;
  let colorSize = 0;

  for (const { geometry } of parts) {
    const pos = geometry.getAttribute('position');
    if (!pos) continue;
    totalVerts += pos.count;
    totalTris += (geometry.index ? geometry.index.count : pos.count) / 3;
    if (geometry.getAttribute('uv')) hasUv = true;
    const col = geometry.getAttribute('color');
    if (col) colorSize = Math.max(colorSize, col.itemSize);
  }

  const rawPos = new Float32Array(totalVerts * 3);
  const rawNorm = new Float32Array(totalVerts * 3);
  const rawUv = hasUv ? new Float32Array(totalVerts * 2) : null;
  const rawCol = colorSize ? new Float32Array(totalVerts * colorSize) : null;
  const rawBark = keepBark ? new Float32Array(totalVerts * 3) : null;
  const rawOrigin = keepBark ? new Float32Array(totalVerts * 3) : null;

  const use32 = totalVerts > 65535;
  const rawIndices = use32 ? new Uint32Array(totalTris * 3) : new Uint16Array(totalTris * 3);
  const triMinDist = new Float32Array(totalTris);
  const triMaxDist = new Float32Array(totalTris);
  const triCast = new Uint8Array(totalTris);

  interface Bucket {
    roomId: number;
    minDist: number;
    maxDist: number;
    cast: number;
    stratum: number;
    morton: number;
    gy: number;
    list: number[];
  }
  const buckets = new Map<string, Bucket>();

  let vOffset = 0;
  let tOffset = 0;
  const invCell = 1 / cellSize;

  for (const part of parts) {
    const { geometry, matrix } = part;
    const posAttr = geometry.getAttribute('position');
    if (!posAttr) continue;
    const normAttr = geometry.getAttribute('normal');
    const uvAttr = geometry.getAttribute('uv');
    const colAttr = geometry.getAttribute('color');
    const vCount = posAttr.count;
    _nMat.getNormalMatrix(matrix);

    const ox = matrix.elements[12], oy = part.tintLeaf ? matrix.elements[13] : 9999, oz = matrix.elements[14];

    for (let i = 0; i < vCount; i++) {
      const lx = posAttr.getX(i), ly = posAttr.getY(i), lz = posAttr.getZ(i);
      if (rawBark && rawOrigin) {
        const bo = (vOffset + i) * 3;
        rawBark[bo] = lx; rawBark[bo + 1] = ly; rawBark[bo + 2] = lz;
        rawOrigin[bo] = ox; rawOrigin[bo + 1] = oy; rawOrigin[bo + 2] = oz;
      }
      _v.set(lx, ly, lz).applyMatrix4(matrix);
      const po = (vOffset + i) * 3;
      rawPos[po] = _v.x; rawPos[po + 1] = _v.y; rawPos[po + 2] = _v.z;

      if (normAttr) {
        _n.set(normAttr.getX(i), normAttr.getY(i), normAttr.getZ(i)).applyMatrix3(_nMat).normalize();
        rawNorm[po] = _n.x; rawNorm[po + 1] = _n.y; rawNorm[po + 2] = _n.z;
      } else {
        rawNorm[po + 1] = 1;
      }

      if (rawUv) {
        const uo = (vOffset + i) * 2;
        if (uvAttr) { rawUv[uo] = uvAttr.getX(i); rawUv[uo + 1] = uvAttr.getY(i); }
      }

      if (rawCol) {
        const co = (vOffset + i) * colorSize;
        rawCol[co] = colAttr ? colAttr.getX(i) : 1;
        rawCol[co + 1] = colAttr ? colAttr.getY(i) : 1;
        rawCol[co + 2] = colAttr ? colAttr.getZ(i) : 1;
        if (colorSize === 4) rawCol[co + 3] = colAttr && colAttr.itemSize === 4 ? colAttr.getW(i) : 1;
      }
    }

    const idx = geometry.index;
    const triCount = (idx ? idx.count : vCount) / 3;
    const minDist = part.minDist ?? 0;
    const maxDist = part.maxDist ?? Infinity;
    const cast = part.castShadow !== false ? 1 : 0;

    for (let t = 0; t < triCount; t++) {
      const i0 = (idx ? idx.getX(t * 3) : t * 3) + vOffset;
      const i1 = (idx ? idx.getX(t * 3 + 1) : t * 3 + 1) + vOffset;
      const i2 = (idx ? idx.getX(t * 3 + 2) : t * 3 + 2) + vOffset;

      const gt = tOffset + t;
      rawIndices[gt * 3] = i0;
      rawIndices[gt * 3 + 1] = i1;
      rawIndices[gt * 3 + 2] = i2;
      triMinDist[gt] = minDist;
      triMaxDist[gt] = maxDist;
      triCast[gt] = cast;

      const p0x = rawPos[i0 * 3], p0y = rawPos[i0 * 3 + 1], p0z = rawPos[i0 * 3 + 2];
      const p1x = rawPos[i1 * 3], p1y = rawPos[i1 * 3 + 1], p1z = rawPos[i1 * 3 + 2];
      const p2x = rawPos[i2 * 3], p2y = rawPos[i2 * 3 + 1], p2z = rawPos[i2 * 3 + 2];

      const cx = (p0x + p1x + p2x) * (1 / 3);
      const cy = (p0y + p1y + p2y) * (1 / 3);
      const cz = (p0z + p1z + p2z) * (1 / 3);
      const tMinX = Math.min(p0x, p1x, p2x), tMaxX = Math.max(p0x, p1x, p2x);
      const tMinY = Math.min(p0y, p1y, p2y), tMaxY = Math.max(p0y, p1y, p2y);
      const tMinZ = Math.min(p0z, p1z, p2z), tMaxZ = Math.max(p0z, p1z, p2z);

      // 完全落在某座单门封闭圆殿内堂的几何体按整殿独立成簇（不拆象限、不与外墙混盒），排在缓冲尾部
      let roomId = 0;
      for (let r = 0; r < rooms.length; r++) {
        const rm = rooms[r];
        if (tMinY < rm.minY || tMaxY > rm.maxY) continue;
        const dxM = Math.max(Math.abs(tMinX - rm.cx), Math.abs(tMaxX - rm.cx));
        const dzM = Math.max(Math.abs(tMinZ - rm.cz), Math.abs(tMaxZ - rm.cz));
        if (dxM * dxM + dzM * dzM <= rm.rInner2) {
          roomId = r + 1;
          break;
        }
      }

      const stratum = tMaxY < 601.18 ? 0 : 1;
      const gx = roomId ? 0 : (Math.floor(cx * invCell) + 128) & 0xff;
      const gy = roomId ? 0 : (Math.floor(cy * invCell) + 128) & 0xff;
      const gz = roomId ? 0 : (Math.floor(cz * invCell) + 128) & 0xff;
      const key = `${roomId}|${minDist}|${maxDist}|${cast}|${stratum}|${gx}|${gy}|${gz}`;
      let entry = buckets.get(key);
      if (!entry) {
        entry = { roomId, minDist, maxDist, cast, stratum, morton: morton2D(gx, gz), gy, list: [] };
        buckets.set(key, entry);
      }
      entry.list.push(gt);
    }

    vOffset += vCount;
    tOffset += triCount;
  }

  // 室外常驻建筑排在索引缓冲最前并连续成片，封闭殿堂内景排在尾部以便整段剔除且不打断室外连续段
  const orderedBuckets = [...buckets.values()].sort((a, b) =>
    (a.roomId - b.roomId)
    || (a.minDist - b.minDist)
    || ((b.maxDist === Infinity ? 1e9 : b.maxDist) - (a.maxDist === Infinity ? 1e9 : a.maxDist))
    || (b.cast - a.cast)
    || (b.stratum - a.stratum)
    || (a.morton - b.morton)
    || (a.gy - b.gy));

  const MAX_TRIS_PER_CLUSTER = 65536;
  const clusterSlices: number[][] = [];
  for (const { list } of orderedBuckets) {
    for (let i = 0; i < list.length; i += MAX_TRIS_PER_CLUSTER) {
      clusterSlices.push(i === 0 && list.length <= MAX_TRIS_PER_CLUSTER ? list : list.slice(i, i + MAX_TRIS_PER_CLUSTER));
    }
  }

  const count = clusterSlices.length;
  const sortedIndices = use32 ? new Uint32Array(totalTris * 3) : new Uint16Array(totalTris * 3);
  const bytesPerIndex = use32 ? 4 : 2;

  const vertRemap = new Int32Array(totalVerts).fill(-1);
  const positions = new Float32Array(totalVerts * 3);
  const normals = new Float32Array(totalVerts * 3);
  const uvs = rawUv ? new Float32Array(totalVerts * 2) : null;
  const colors = rawCol ? new Float32Array(totalVerts * colorSize) : null;
  const barks = rawBark ? new Float32Array(totalVerts * 3) : null;
  const origins = rawOrigin ? new Float32Array(totalVerts * 3) : null;
  let nextVert = 0;

  const mapVertex = (oldVi: number): number => {
    let nvi = vertRemap[oldVi];
    if (nvi !== -1) return nvi;
    nvi = nextVert++;
    vertRemap[oldVi] = nvi;
    const op = oldVi * 3, np = nvi * 3;
    positions[np] = rawPos[op]; positions[np + 1] = rawPos[op + 1]; positions[np + 2] = rawPos[op + 2];
    normals[np] = rawNorm[op]; normals[np + 1] = rawNorm[op + 1]; normals[np + 2] = rawNorm[op + 2];
    if (uvs && rawUv) { uvs[nvi * 2] = rawUv[oldVi * 2]; uvs[nvi * 2 + 1] = rawUv[oldVi * 2 + 1]; }
    if (colors && rawCol) {
      const oc = oldVi * colorSize, nc = nvi * colorSize;
      for (let j = 0; j < colorSize; j++) colors[nc + j] = rawCol[oc + j];
    }
    if (barks && rawBark && origins && rawOrigin) {
      barks[np] = rawBark[op]; barks[np + 1] = rawBark[op + 1]; barks[np + 2] = rawBark[op + 2];
      origins[np] = rawOrigin[op]; origins[np + 1] = rawOrigin[op + 1]; origins[np + 2] = rawOrigin[op + 2];
    }
    return nvi;
  };

  const centers = new Float32Array(count * 4);
  const boxes = new Float32Array(count * 6);
  const minDists = new Float32Array(count);
  const maxDists = new Float32Array(count);
  const castFlags = new Uint8Array(count);
  const byteStarts = new Int32Array(count);
  const indexCounts = new Int32Array(count);

  let idxCursor = 0;
  let globalMinX = Infinity, globalMinY = Infinity, globalMinZ = Infinity;
  let globalMaxX = -Infinity, globalMaxY = -Infinity, globalMaxZ = -Infinity;

  for (let c = 0; c < count; c++) {
    const tris = clusterSlices[c];
    const startIdx = idxCursor;
    let minX = Infinity, minY = Infinity, minZ = Infinity;
    let maxX = -Infinity, maxY = -Infinity, maxZ = -Infinity;

    for (let k = 0; k < tris.length; k++) {
      const t = tris[k];
      const i0 = mapVertex(rawIndices[t * 3]);
      const i1 = mapVertex(rawIndices[t * 3 + 1]);
      const i2 = mapVertex(rawIndices[t * 3 + 2]);
      sortedIndices[idxCursor++] = i0;
      sortedIndices[idxCursor++] = i1;
      sortedIndices[idxCursor++] = i2;

      for (const vi of [i0, i1, i2]) {
        const x = positions[vi * 3], y = positions[vi * 3 + 1], z = positions[vi * 3 + 2];
        if (x < minX) minX = x; if (x > maxX) maxX = x;
        if (y < minY) minY = y; if (y > maxY) maxY = y;
        if (z < minZ) minZ = z; if (z > maxZ) maxZ = z;
      }
    }

    if (minX < globalMinX) globalMinX = minX; if (maxX > globalMaxX) globalMaxX = maxX;
    if (minY < globalMinY) globalMinY = minY; if (maxY > globalMaxY) globalMaxY = maxY;
    if (minZ < globalMinZ) globalMinZ = minZ; if (maxZ > globalMaxZ) globalMaxZ = maxZ;

    const cx = (minX + maxX) * 0.5, cy = (minY + maxY) * 0.5, cz = (minZ + maxZ) * 0.5;
    let maxR2 = 0;
    for (let p = startIdx; p < idxCursor; p++) {
      const vi = sortedIndices[p];
      const dx = positions[vi * 3] - cx, dy = positions[vi * 3 + 1] - cy, dz = positions[vi * 3 + 2] - cz;
      const d2 = dx * dx + dy * dy + dz * dz;
      if (d2 > maxR2) maxR2 = d2;
    }

    centers[c * 4] = cx;
    centers[c * 4 + 1] = cy;
    centers[c * 4 + 2] = cz;
    centers[c * 4 + 3] = Math.sqrt(maxR2);

    boxes[c * 6] = minX; boxes[c * 6 + 1] = minY; boxes[c * 6 + 2] = minZ;
    boxes[c * 6 + 3] = maxX; boxes[c * 6 + 4] = maxY; boxes[c * 6 + 5] = maxZ;

    minDists[c] = triMinDist[tris[0]];
    maxDists[c] = triMaxDist[tris[0]];
    castFlags[c] = triCast[tris[0]];
    byteStarts[c] = startIdx * bytesPerIndex;
    indexCounts[c] = idxCursor - startIdx;
  }

  const usedPos = nextVert === totalVerts ? positions : positions.subarray(0, nextVert * 3);
  const usedNorm = nextVert === totalVerts ? normals : normals.subarray(0, nextVert * 3);
  const geometry = new BufferGeometry();
  geometry.setAttribute('position', new BufferAttribute(usedPos, 3));
  geometry.setAttribute('normal', new BufferAttribute(usedNorm, 3));
  if (uvs) geometry.setAttribute('uv', new BufferAttribute(nextVert === totalVerts ? uvs : uvs.subarray(0, nextVert * 2), 2));
  if (colors) geometry.setAttribute('color', new BufferAttribute(nextVert === totalVerts ? colors : colors.subarray(0, nextVert * colorSize), colorSize));
  if (barks) geometry.setAttribute('aBark', new BufferAttribute(nextVert === totalVerts ? barks : barks.subarray(0, nextVert * 3), 3));
  if (origins) geometry.setAttribute('aOrigin', new BufferAttribute(nextVert === totalVerts ? origins : origins.subarray(0, nextVert * 3), 3));
  geometry.setIndex(new BufferAttribute(sortedIndices, 1));

  if (nextVert > 0) {
    const gcx = (globalMinX + globalMaxX) * 0.5;
    const gcy = (globalMinY + globalMaxY) * 0.5;
    const gcz = (globalMinZ + globalMaxZ) * 0.5;
    const gr = Math.hypot(globalMaxX - gcx, globalMaxY - gcy, globalMaxZ - gcz);
    geometry.boundingSphere = new Sphere(new Vector3(gcx, gcy, gcz), gr);
  } else {
    geometry.boundingSphere = new Sphere(new Vector3(), 0);
  }

  quantizeAttributes(geometry);

  return {
    geometry, count, centers, boxes, minDists, maxDists, castFlags, byteStarts, indexCounts, bytesPerIndex,
  };
}

/**
 * 支持粗粒度宏块视锥、门洞与解析遮挡剔除，相邻连续区间自动归并的静态网格。
 */
export class ClusteredMesh extends Mesh {
  _multiDrawStarts: Int32Array;
  _multiDrawCounts: Int32Array;
  _multiDrawCount = 0;

  private active: ClusterSet;
  private camStarts: Int32Array;
  private camCounts: Int32Array;
  private camCount = 0;
  private shadowStarts: Int32Array;
  private shadowCounts: Int32Array;

  constructor(
    name: string,
    private readonly full: ClusterSet,
    material: Material,
    private readonly low: ClusterSet | null = null,
  ) {
    super(full.geometry, material);
    this.name = name;
    this.frustumCulled = false;
    this.matrixAutoUpdate = false;
    this.active = full;

    const maxC = Math.max(full.count, low?.count ?? 0, 1);
    this.camStarts = new Int32Array(maxC);
    this.camCounts = new Int32Array(maxC);
    this.shadowStarts = new Int32Array(maxC);
    this.shadowCounts = new Int32Array(maxC);
    this._multiDrawStarts = this.camStarts;
    this._multiDrawCounts = this.camCounts;

    this.showAll();

    this.onBeforeShadow = (_renderer, _scene, _camera, shadowCamera: Camera) => {
      _shadowFrustum.setFromCamera(shadowCamera);
      const { active, shadowStarts, shadowCounts } = this;
      const { count, centers, boxes, minDists, castFlags, byteStarts, indexCounts, bytesPerIndex } = active;
      let out = 0;
      for (let c = 0; c < count; c++) {
        if (!castFlags[c] || minDists[c] > 0) continue;
        const co = c * 4;
        if (!_shadowFrustum.intersectsSphere(centers[co], centers[co + 1], centers[co + 2], centers[co + 3])) continue;
        const bo = c * 6;
        if (!_shadowFrustum.intersectsBox(boxes[bo], boxes[bo + 1], boxes[bo + 2], boxes[bo + 3], boxes[bo + 4], boxes[bo + 5])) continue;
        const start = byteStarts[c], len = indexCounts[c];
        if (out > 0 && shadowStarts[out - 1] + shadowCounts[out - 1] * bytesPerIndex === start) {
          shadowCounts[out - 1] += len;
        } else {
          shadowStarts[out] = start;
          shadowCounts[out] = len;
          out++;
        }
      }
      this._multiDrawStarts = shadowStarts;
      this._multiDrawCounts = shadowCounts;
      this._multiDrawCount = out;
    };

    this.onAfterShadow = () => {
      this._multiDrawStarts = this.camStarts;
      this._multiDrawCounts = this.camCounts;
      this._multiDrawCount = this.camCount;
    };
  }

  setSimplified(on: boolean) {
    const target = on && this.low ? this.low : this.full;
    if (this.active === target) return;
    this.active = target;
    this.geometry = target.geometry;
    this.showAll();
  }

  private showAll() {
    const { active, camStarts, camCounts } = this;
    if (active.count === 0) {
      this.camCount = this._multiDrawCount = 0;
      return;
    }
    camStarts[0] = 0;
    camCounts[0] = active.geometry.index!.count;
    this.camCount = this._multiDrawCount = 1;
  }

  cullCamera(
    frustum: FrustumSet,
    reach: number,
    disks: readonly OccluderDisk[],
    cylinders: readonly OccluderCylinder[],
    rooms: readonly OccluderRoom[],
    keepVisibleForShadow: boolean,
  ) {
    const { active, camStarts, camCounts } = this;
    const { count, centers, boxes, minDists, maxDists, byteStarts, indexCounts, bytesPerIndex } = active;
    if (count === 0) {
      this.camCount = this._multiDrawCount = 0;
      this.visible = false;
      return;
    }

    const ex = frustum.cx, ey = frustum.cy, ez = frustum.cz;
    const hasOcc = disks.length > 0 || cylinders.length > 0 || rooms.length > 0;
    let out = 0;

    for (let c = 0; c < count; c++) {
      const co = c * 4;
      const cx = centers[co], cy = centers[co + 1], cz = centers[co + 2], r = centers[co + 3];
      const dx = cx - ex, dy = cy - ey, dz = cz - ez;
      const d2 = dx * dx + dy * dy + dz * dz;

      const minD = minDists[c];
      if (minD > 0) {
        const nearLim = minD * reach;
        if (d2 <= nearLim * nearLim) continue;
      }
      const maxD = maxDists[c];
      if (maxD < 1e8) {
        const farLim = minD > 0 ? maxD * reach : maxD * reach + r;
        if (d2 > farLim * farLim) continue;
      }

      if (!frustum.intersectsSphere(cx, cy, cz, r)) continue;
      const bo = c * 6;
      const minX = boxes[bo], minY = boxes[bo + 1], minZ = boxes[bo + 2];
      const maxX = boxes[bo + 3], maxY = boxes[bo + 4], maxZ = boxes[bo + 5];
      if (!frustum.intersectsBox(minX, minY, minZ, maxX, maxY, maxZ)) continue;
      if (hasOcc && frustum.isOccluded(minX, minY, minZ, maxX, maxY, maxZ, disks, cylinders, rooms)) continue;

      const start = byteStarts[c], len = indexCounts[c];
      if (out > 0 && camStarts[out - 1] + camCounts[out - 1] * bytesPerIndex === start) {
        camCounts[out - 1] += len;
      } else {
        camStarts[out] = start;
        camCounts[out] = len;
        out++;
      }
    }

    this.camCount = out;
    this._multiDrawStarts = camStarts;
    this._multiDrawCounts = camCounts;
    this._multiDrawCount = out;
    this.visible = out > 0 || (keepVisibleForShadow && this.castShadow);
  }
}
