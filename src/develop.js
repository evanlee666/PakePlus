"use strict";

// Source pixels live only as long as their decoded photograph. History contains
// immutable adjustment values, never canvases, pixel arrays or worker handles.
const Develop = (() => {
  const ore = OpenRawEditor;
  const originals = new WeakMap();
  const programs = new Map();
  const defaults = {...ore.ZERO_SETTINGS,...ore.labDefaults,stockId:"",real:null};
  const spatialKeys = ["texture", "clarity", "dehaze"];
  const hasDetail = s => spatialKeys.some(k => s[k] !== 0);
  const numericKeys = Object.keys(defaults).filter(k => typeof defaults[k] === "number");
  const changed = s => !!s && !!(s.real || s.stockId || s.labMasks?.length>0 || ore.hasLabCrop(s.labCrop) || numericKeys.some(k => (s[k] ?? defaults[k]) !== defaults[k]) || !ore.isIdentityCurve(s.curve));
  function settings(values,baseline=0){
    const s={...defaults,...values};
    if(s.real)Object.assign(s,{stockId:"",look:0,grain:0,paper:0,halation:0});
    if(!s.real||s.real.kind==="positive")s.exposure+=baseline;
    s.profile=FilmData.find(x=>x.id===s.stockId);
    return s;
  }
  const getSource = image => originals.get(image);

  let decodeWorker = null, decodeReqId = 0, decodeCount = 0, decodeQueue = Promise.resolve();
  function runDecodeOnce(payload, transfer = []) {
    return new Promise((resolve, reject) => {
      if (!programs.has("decode")) {
        const blob = new Blob([DarkroomWorkers.decode], {type:"text/javascript"});
        programs.set("decode", URL.createObjectURL(blob));
      }
      if (decodeWorker && decodeCount >= 12) {
        decodeWorker.terminate();
        decodeWorker = null;
        decodeCount = 0;
      }
      if (!decodeWorker) decodeWorker = new Worker(programs.get("decode"));
      const reqId = ++decodeReqId;
      const onMsg = ({data}) => {
        if (data.reqId !== reqId) return;
        cleanup();
        if (data.error) reject(new Error(data.error));
        else { decodeCount++; resolve(data); }
      };
      const onErr = e => {
        cleanup();
        decodeWorker?.terminate();
        decodeWorker = null;
        reject(new Error(e.message || "无法解码此 RAW 文件"));
      };
      const cleanup = () => {
        decodeWorker?.removeEventListener("message", onMsg);
        decodeWorker?.removeEventListener("error", onErr);
      };
      decodeWorker.addEventListener("message", onMsg);
      decodeWorker.addEventListener("error", onErr);
      try { decodeWorker.postMessage({...payload, reqId}, transfer); } catch (err) { cleanup(); reject(err); }
    });
  }
  function runDecode(payload, bytesCopyForRetry = null) {
    const job = decodeQueue.then(async () => {
      try {
        return await runDecodeOnce(payload, bytesCopyForRetry ? [] : [payload.bytes.buffer]);
      } catch (err) {
        if (!bytesCopyForRetry) throw err;
        decodeWorker?.terminate();
        decodeWorker = null;
        return runDecodeOnce({...payload, bytes: bytesCopyForRetry}, [bytesCopyForRetry.buffer]);
      }
    });
    decodeQueue = job.catch(() => {});
    return job;
  }

  function run(program, payload, transfer = [], options = {}) {
    if (!programs.has(program)) {
      const blob = new Blob([DarkroomWorkers[program]], {type:"text/javascript"});
      programs.set(program, URL.createObjectURL(blob));
    }
    return new Promise((resolve, reject) => {
      const worker = new Worker(programs.get(program));
      function end(error, result) {
        worker.terminate();
        options.signal?.removeEventListener("abort", abort);
        if (error) reject(error);
        else resolve(result);
      }
      const abort = () => end(new DOMException("已切换照片", "AbortError"));
      if (options.signal?.aborted) return abort();
      options.signal?.addEventListener("abort", abort, {once:true});
      worker.onerror = e => end(new Error(e.message || "后台图像处理失败"));
      worker.onmessageerror = () => end(new Error("无法接收处理后的照片"));
      worker.onmessage = async ({data}) => {
        if (data.error || data.type === "error") return end(new Error(data.error || data.message));
        if (data.progress !== undefined) {
          try {
            await options.checkpoint?.(data.progress);
            worker.postMessage({next:true});
          } catch (err) { end(err); }
          return;
        }
        end(null,data);
      };
      try { worker.postMessage(payload,transfer); } catch (err) { end(err); }
    });
  }

  function canvas(w,h) {
    const target = document.createElement("canvas");
    target.width = w;
    target.height = h;
    return target;
  }
  function dimensions(image) {
    return {width:image.naturalWidth || image.width, height:image.naturalHeight || image.height};
  }
  function readPixels(image, edge = Infinity) {
    const {width, height} = dimensions(image);
    const ratio = Math.min(1, edge/Math.max(width, height));
    const dest = canvas(Math.max(1,Math.round(width*ratio)),Math.max(1,Math.round(height*ratio)));
    const ctx = dest.getContext("2d",{willReadFrequently:true});
    ctx.imageSmoothingQuality = "high";
    ctx.drawImage(image, 0,0, dest.width,dest.height);
    const pixels = ctx.getImageData(0,0,dest.width,dest.height);
    dest.width = dest.height = 1;
    return pixels;
  }
  function previewData(image, edge, unclipped=false) {
    const raw = originals.get(image);
    if (raw) {
      const useUnc = !!(unclipped && raw.unclipped);
      const cacheKey = (useUnc ? "u:" : "c:") + edge;
      if (raw.packedCache?.get(cacheKey)) return raw.packedCache.get(cacheKey);
      const packed = ore.boxDownscaleToRgba16(useUnc ? raw.unclipped : raw.image, edge);
      if (!raw.packedCache) raw.packedCache = new Map();
      raw.packedCache.set(cacheKey, packed);
      return packed;
    }
    const rgba = readPixels(image, edge);
    const packed = ore.boxDownscaleToRgba16(ore.linearizeRgba8(rgba), edge);
    // Keep alpha when a transparent image is adjusted and composited.
    for (let i=3;i<rgba.data.length;i+=4) packed.pixels[i] = rgba.data[i]*257;
    return packed;
  }
  let baseEncLut = null, baseDecLut = null;
  function fromLinear(source) {
    const {data,width,height,colors} = source.image;
    const gain = Math.pow(2,source.baseline || 0);
    let lut;
    if (gain === 1) {
      if (!baseEncLut) baseEncLut = Uint8ClampedArray.from({length:65536},(_,n) => ore.srgbEncode(n/65535)*255);
      lut = baseEncLut;
    } else {
      lut = Uint8ClampedArray.from({length:65536},(_,n) => ore.srgbEncode(n/65535*gain)*255);
    }
    const target = canvas(width,height);
    const ctx = target.getContext("2d");
    const h = Math.min(512,height);
    const block = ctx.createImageData(width,h);
    const out = block.data;
    for (let y=0;y<height;y+=h) {
      const length = width*Math.min(h,height-y)*4;
      for (let i=0,j=y*width*colors;i<length;i+=4,j+=colors) {
        out[i] = lut[data[j]];
        out[i+1] = lut[data[j+1]];
        out[i+2] = lut[data[j+2]];
        out[i+3] = 255;
      }
      ctx.putImageData(block,0,y);
    }
    originals.set(target,source);
    return target;
  }
  const unclippedByFile = new WeakMap();
  async function raw(file, half=false) {
    const bytes = new Uint8Array(await file.arrayBuffer());
    const decoded = await runDecode({bytes,half}, bytes);
    decoded.file = file;
    const cached = unclippedByFile.get(file);
    if (cached) decoded.unclipped = cached;
    return fromLinear(decoded);
  }
  const unclippedJobs = new WeakMap();
  function needsUnclipped(image) {
    const src = originals.get(image);
    return !!(src && src.file && !src.unclipped);
  }
  function hasUnclipped(image) {
    return !!originals.get(image)?.unclipped;
  }
  async function ensureUnclipped(image) {
    const src = originals.get(image);
    if (!src || !src.file) return false;
    if (src.unclipped) return true;
    const existing = unclippedByFile.get(src.file);
    if (existing) {
      src.unclipped = existing;
      if (active?.image === image) clear();
      return true;
    }
    let job = unclippedJobs.get(src.file);
    if (!job) {
      job = (async () => {
        const bytes = new Uint8Array(await src.file.arrayBuffer());
        const decoded = await runDecode({bytes, half:false, unclipped:true}, bytes);
        unclippedByFile.set(src.file, decoded.image);
        return decoded.image;
      })().finally(() => unclippedJobs.delete(src.file));
      unclippedJobs.set(src.file, job);
    }
    src.unclipped = await job;
    if (active?.image === image) clear();
    return true;
  }
  const useRawNegative = (image, values) => !!(values?.real && values.real.kind !== "positive" && originals.get(image)?.unclipped);
  function tiff16(page) {
    const {width, height, data} = page;
    const photoInterp = page.t262?.[0];
    const spp = page.t277?.[0];
    const isRgb = photoInterp === 2 && (spp === 3 || spp === 4);
    const isGray = (photoInterp === 1 || photoInterp === 0) && spp === 1;
    if ((!isRgb && !isGray) || page.t258?.[0] !== 16 ||
        (page.t284?.[0] ?? 1) !== 1 || (page.t339?.[0] ?? 1) !== 1 ||
        data.length < width*height*spp*2) return null;
    if (!baseDecLut) baseDecLut = Uint16Array.from({length:65536},(_,n) => Math.round(ore.srgbDecode(n/65535)*65535));
    const lut = baseDecLut;
    const linear = new Uint16Array(width*height*3);
    const orientation = page.t274?.[0] || 1;
    const aligned = (data.byteOffset & 1) === 0;
    const u16 = aligned ? new Uint16Array(data.buffer, data.byteOffset, width*height*spp) : null;
    const invGray = photoInterp === 0;
    if (orientation === 1 && u16) {
      if (spp === 3) {
        for (let i = 0, len = width*height*3; i < len; i++) linear[i] = lut[u16[i]];
      } else if (spp === 4) {
        for (let s = 0, d = 0, len = width*height*4; s < len; s += 4, d += 3) {
          linear[d] = lut[u16[s]]; linear[d+1] = lut[u16[s+1]]; linear[d+2] = lut[u16[s+2]];
        }
      } else {
        for (let s = 0, d = 0, len = width*height; s < len; s++, d += 3) {
          const v = lut[invGray ? 65535 - u16[s] : u16[s]];
          linear[d] = linear[d+1] = linear[d+2] = v;
        }
      }
      return fromLinear({image:{width,height,data:linear,colors:3,bits:16},baseline:0});
    }
    const view = aligned ? null : new DataView(data.buffer,data.byteOffset,data.byteLength);
    const rotated = orientation >= 5;
    const w = rotated ? height : width;
    for (let y=0, p=0;y<height;y++) for (let x=0;x<width;x++,p+=spp) {
      const u = (orientation === 2 || orientation === 3 || orientation === 7 || orientation === 8) ? width-1-x : x;
      const v = (orientation === 3 || orientation === 4 || orientation === 6 || orientation === 7) ? height-1-y : y;
      const j = (rotated ? u*w+v : v*w+u)*3;
      if (isGray) {
        const rawV = u16 ? u16[p] : view.getUint16(p*2, true);
        const lv = lut[invGray ? 65535 - rawV : rawV];
        linear[j] = linear[j+1] = linear[j+2] = lv;
      } else if (u16) {
        linear[j]=lut[u16[p]]; linear[j+1]=lut[u16[p+1]]; linear[j+2]=lut[u16[p+2]];
      } else {
        const bp = p*2;
        linear[j]=lut[view.getUint16(bp,true)]; linear[j+1]=lut[view.getUint16(bp+2,true)]; linear[j+2]=lut[view.getUint16(bp+4,true)];
      }
    }
    return fromLinear({image:{width:w,height:rotated ? width : height,data:linear,colors:3,bits:16},baseline:0});
  }

  const fitEdge = 1280;
  function previewEdge(image) {
    const {width,height} = dimensions(image);
    return Math.max(1,Math.min(fitEdge, Math.floor(Math.sqrt(1050000 * Math.max(width,height)/Math.min(width,height)))));
  }
  async function process(image, values, {edge,format="rgba",checkpoint,signal}={}) {
    const original = originals.get(image);
    if (values?.real && values.real.kind !== "positive" && original?.file && !original.unclipped) {
      await ensureUnclipped(image);
    }
    const wantUnclipped = useRawNegative(image, values);
    const s = settings(values,original?.baseline);
    const body = {settings:s,format,checkpoints:!!checkpoint};
    const transfer = [];
    if (edge) {
      const p = previewData(image,edge,wantUnclipped);
      body.image = {data:p.pixels,width:p.width,height:p.height,colors:4,bits:16};
      body.alpha = !original;
      transfer.push(p.pixels.buffer);
    } else if (original) {
      // Structured clone once. Presence processing modifies its private copy.
      body.image = wantUnclipped ? original.unclipped : original.image;
    } else {
      body.rgba = readPixels(image);
      transfer.push(body.rgba.data.buffer);
    }
    const {width,height} = dimensions(image);
    body.scale = edge ? 1 : Math.ceil(Math.max(width,height)/previewEdge(image));
    const result = await run("develop",body,transfer,{checkpoint,signal});
    if (result.blob) return result.blob;
    if (format === "dng") return encodeTiff(result,true,true);
    return pixelCanvas(result.width,result.height,result.data);
  }

  let renderer, gpu, lost = false, active, refresh = () => {};
  function gpuRenderer() {
    if (renderer !== undefined) return renderer;
    gpu=canvas(1,1);
    try {
      renderer = ore.createRenderer(gpu);
      gpu.addEventListener("webglcontextlost", event => {
        event.preventDefault();
        lost=true;
        renderer=null;
        clear();
        refresh();
      });
      gpu.addEventListener("webglcontextrestored", () => {
        lost=false;
        renderer=undefined;
        clear();
        refresh();
      });
    } catch (error) {
      console.warn("WebGL2 unavailable, using local CPU rendering.",error);
      renderer=null;
    }
    return renderer;
  }
  let previewWorker = null, previewCacheIds = new WeakMap(), previewNextCacheId = 1, previewWorkerKnown = new Set(), previewReqId = 0, previewResolve = null, previewReject = null;
  function resetPreviewWorker() {
    if (previewWorker) { previewWorker.terminate(); previewWorker = null; }
    previewWorkerKnown.clear();
    if (previewReject) { previewReject(new DOMException("已切换照片", "AbortError")); previewResolve = previewReject = null; }
  }
  function getPreviewWorker() {
    if (!previewWorker) {
      if (!programs.has("develop")) {
        const blob = new Blob([DarkroomWorkers.develop], {type:"text/javascript"});
        programs.set("develop", URL.createObjectURL(blob));
      }
      previewWorker = new Worker(programs.get("develop"));
      previewWorker.onerror = e => {
        const rej = previewReject; previewResolve = previewReject = null;
        resetPreviewWorker();
        rej?.(new Error(e.message || "后台图像处理失败"));
      };
      previewWorker.onmessage = ({data}) => {
        if (data.reqId !== previewReqId) return;
        const res = previewResolve, rej = previewReject;
        previewResolve = previewReject = null;
        if (data.error) rej?.(new Error(data.error));
        else res?.(data);
      };
    }
    return previewWorker;
  }
  function runPreviewCPU(state, request, fast = false) {
    return new Promise((resolve, reject) => {
      const worker = getPreviewWorker();
      let cid = previewCacheIds.get(state.packed);
      if (!cid) { cid = previewNextCacheId++; previewCacheIds.set(state.packed, cid); }
      const sendRender = () => {
        const reqId = ++previewReqId;
        previewResolve = resolve; previewReject = reject;
        worker.postMessage({
          useCache: true,
          cacheId: cid,
          fast,
          reqId,
          settings: settings(request, state.baseline),
          format: "rgba",
          alpha: !originals.has(state.image)
        });
      };
      if (!previewWorkerKnown.has(cid)) {
        const reqId = ++previewReqId;
        const {pixels, width, height} = state.packed;
        previewResolve = () => {
          previewWorkerKnown.add(cid);
          if (previewWorkerKnown.size > 6) previewWorkerKnown.delete(previewWorkerKnown.values().next().value);
          sendRender();
        };
        previewReject = reject;
        worker.postMessage({type: "cache", cacheId: cid, reqId, image: {data: pixels, width, height, colors: 4, bits: 16}});
      } else {
        sendRender();
      }
    });
  }
  function clear() {
    clearTimeout(active?.refineTimer);
    active?.spatialJob?.abort();
    active?.cpuJob?.abort();
    active=undefined;
  }
  function prepare(image, unclipped=false) {
    const wantUnclipped = !!(unclipped && originals.get(image)?.unclipped);
    if (active?.image === image && active.unclipped === wantUnclipped) return active;
    clear();
    const gl = gpuRenderer();
    const packed = previewData(image,gl ? previewEdge(image) : 1280,wantUnclipped);
    const target = canvas(packed.width,packed.height);
    active = {image, packed, target, unclipped:wantUnclipped, baseline:originals.get(image)?.baseline || 0};
    if (gl) {
      gl.setSize(packed.width,packed.height);
      gl.setImage(packed);
    }
    return active;
  }
  function needAux(state) {
    if (state.spatialJob || state.aux || !renderer) return;
    state.spatialJob=new AbortController();
    run("spatial",state.packed,[],{signal:state.spatialJob.signal}).then(({aux})=>{
      if (active !== state || !renderer) return;
      renderer.setAux(aux);
      state.aux=true;
      state.rendered=null;
      refresh();
    }).catch(error => {
      if (active!==state || error.name==="AbortError") return;
      state.useCPU=true;
      state.rendered=null;
      refresh();
    });
  }
  let fastScratch = null;
  function paintResult(state, result) {
    if (!result.fast) {
      if (state.target.width !== result.width || state.target.height !== result.height) {
        state.target.width = result.width;
        state.target.height = result.height;
      }
      state.target.getContext("2d").putImageData(new ImageData(result.data, result.width, result.height), 0, 0);
    } else {
      // Scale fast preview to match the exact aspect ratio of the result (important when cropped or rotated 90°).
      const targetAspect = result.width / Math.max(1, result.height);
      const curAspect = state.target.width / Math.max(1, state.target.height);
      if (Math.abs(targetAspect - curAspect) > 0.01) {
        const baseEdge = Math.max(state.packed.width, state.packed.height);
        state.target.width = targetAspect >= 1 ? baseEdge : Math.max(1, Math.round(baseEdge * targetAspect));
        state.target.height = targetAspect >= 1 ? Math.max(1, Math.round(baseEdge / targetAspect)) : baseEdge;
      }
      const ctx = state.target.getContext("2d");
      if (!fastScratch || fastScratch.width !== result.width || fastScratch.height !== result.height) {
        fastScratch = canvas(result.width, result.height);
      }
      fastScratch.getContext("2d").putImageData(new ImageData(result.data, result.width, result.height), 0, 0);
      ctx.imageSmoothingEnabled = true;
      ctx.imageSmoothingQuality = "medium";
      ctx.globalCompositeOperation = "copy";
      ctx.drawImage(fastScratch, 0, 0, state.target.width, state.target.height);
      ctx.globalCompositeOperation = "source-over";
    }
  }
  function onCPU(state, values, fullPass = false) {
    if (!fullPass && (state.pending===values || state.failed===values)) return;
    clearTimeout(state.refineTimer);
    state.pending=values;
    state.pendingFull=fullPass;
    if (state.cpuJob) return;
    const next = () => {
      const request = state.pending;
      const isFull = !!state.pendingFull;
      const useFast = !isFull && Math.max(state.packed.width, state.packed.height) > 720;
      state.cpuJob = new AbortController();
      runPreviewCPU(state, request, useFast).then(result=>{
        if (active!==state) return;
        paintResult(state, result);
        state.rendered=request;
        state.renderedFull=!useFast;
        state.hasResult=true;
        if (useFast && (!state.pending || state.pending===request)) {
          state.refineTimer = setTimeout(() => {
            if (active===state && state.rendered===request && !state.renderedFull && !state.cpuJob) {
              onCPU(state, request, true);
            }
          }, 220);
        }
      }).catch(error=>{
        if (error.name!=="AbortError" && state===active) {
          state.failed=request;
          notice("预览计算失败，请切换照片重试。");
        }
      }).finally(()=>{
        if (state!==active) return;
        state.cpuJob=null;
        if (state.pending && (state.pending!==request || (state.pendingFull && useFast))) next();
        else state.pending=null;
        refresh();
      });
    };
    next();
  }
  function usesLabCpu(s) {
    if (!s) return false;
    if (s.look||s.paper||s.grain||s.halation||s.sharp||s.lumaNR||s.colorNR||s.distortion||s.ca||s.vignette) return true;
    const activeMasks = (s.labMasks || []).filter(m => m.enabled && m.placed);
    return activeMasks.length > 8 || activeMasks.some(m => m.type === "brush");
  }
  function preview(image, values) {
    if (!image || !changed(values)) return image;
    if (values?.real?.unclippedRaw && needsUnclipped(image)) {
      ensureUnclipped(image).then(ok => { if (ok) refresh(); }).catch(() => {});
      return active?.image === image && active.hasResult ? active.target : image;
    }
    const state=prepare(image,useRawNegative(image,values));
    if (state.rendered===values) return state.target;
    const canGpu = renderer && !state.useCPU && !lost && !usesLabCpu(values) && !values.stockId && !(values.real?.spots?.length);
    if (canGpu) {
      state.cpuJob?.abort();
      state.pending=null;
      try {
        if (hasDetail(values)) needAux(state);
        const s = settings(values, state.baseline);
        const lc = values.labCrop;
        const hasC = ore.hasLabCrop(lc);
        const geom = hasC ? { orient: (lc.orient || 0) & 3, angle: lc.angle || 0, flipH: !!lc.flipH, flipV: !!lc.flipV } : undefined;
        const r = (hasC && !values._uncropped && lc.rect) ? lc.rect : [0, 0, 1, 1];
        const view = { x: r[0], y: r[1], w: Math.max(0.01, r[2] - r[0]), h: Math.max(0.01, r[3] - r[1]) };
        const fw = (geom && geom.orient % 2) ? state.packed.height : state.packed.width;
        const fh = (geom && geom.orient % 2) ? state.packed.width : state.packed.height;
        const outW = Math.max(1, Math.round(fw * view.w));
        const outH = Math.max(1, Math.round(fh * view.h));
        if (state.target.width !== outW || state.target.height !== outH) {
          state.target.width = outW;
          state.target.height = outH;
        }
        renderer.setSize(outW, outH);
        renderer.render(s, view, geom ? { geometry: geom } : undefined);
        const ctx=state.target.getContext("2d");
        ctx.globalCompositeOperation="copy";
        ctx.drawImage(gpu,0,0);
        ctx.globalCompositeOperation="source-over";
        state.rendered=values;
        state.hasResult=true;
        return state.target;
      } catch (error) {
        console.warn("Switching to CPU preview",error);
        state.useCPU=true;
      }
    }
    onCPU(state,values);
    return state.hasResult ? state.target : image;
  }
  function busy(values) {
    return !!(active && changed(values) && (active.cpuJob ||
      (hasDetail(values) && !values.stockId && !usesLabCpu(values) && !(values.real?.spots?.length) && active.spatialJob && !active.aux && !active.useCPU)));
  }
  function auto(image,values,wbOnly) {
    const {packed,baseline} = prepare(image);
    const rect={x:0,y:0,w:packed.width,h:packed.height};
    return wbOnly ? ore.autoWhiteBalance(packed,rect) : ore.autoTone(packed,rect,settings(values),baseline);
  }
  return {defaults,changed,settings,preview,process,busy,clear,raw,tiff16,getSource,auto,prepare,dimensions,
    needsUnclipped,hasUnclipped,ensureUnclipped,
    onRefresh(fn) { refresh=fn; }};
})();

