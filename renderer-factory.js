import * as THREE from 'three';

const VALID_APIS = new Set(['auto', 'webgpu', 'webgl2', '2d']);
const SOFTWARE_GPU_RE = /swiftshader|llvmpipe|software|basic render|mesa offscreen/i;

function normalizeRequestedApi(requestedApi) {
  let candidate = typeof requestedApi === 'string' ? requestedApi.trim().toLowerCase() : 'auto';
  if (typeof window !== 'undefined' && window.location?.search) {
    try {
      const q = new URLSearchParams(window.location.search).get('api');
      if (q) {
        const lower = q.trim().toLowerCase();
        if (VALID_APIS.has(lower)) candidate = lower;
      }
    } catch {
      // Ignore malformed query strings.
    }
  }
  return VALID_APIS.has(candidate) ? candidate : 'auto';
}

function detectWebGpuAdapterInfo(renderer) {
  const adapter = renderer?.backend?.adapter ?? renderer?.backend?.device?.adapterInfo ?? null;
  const info = adapter?.info ?? adapter?.adapterInfo ?? null;
  const parts = [];
  if (info) {
    for (const key of ['description', 'device', 'vendor', 'architecture']) {
      const val = typeof info[key] === 'string' ? info[key].trim() : '';
      if (val && !parts.includes(val)) parts.push(val);
    }
  }
  const adapterName = parts.length > 0 ? parts.join(' / ') : 'WebGPU Adapter';
  const isFallbackFlag = Boolean(adapter?.isFallbackAdapter || info?.isFallbackAdapter);
  const isSoftware = isFallbackFlag || SOFTWARE_GPU_RE.test(adapterName);
  return { adapterName, isSoftware };
}

function detectWebGl2AdapterInfo(renderer) {
  const gl = renderer?.backend?.gl ?? renderer?.getContext?.() ?? null;
  let adapterName = 'WebGL2 Renderer';
  if (gl) {
    try {
      const dbg = gl.getExtension?.('WEBGL_debug_renderer_info');
      const unmasked = dbg && gl.getParameter?.(dbg.UNMASKED_RENDERER_WEBGL);
      const rawRenderer = unmasked || gl.getParameter?.(gl.RENDERER);
      if (typeof rawRenderer === 'string' && rawRenderer.trim()) {
        adapterName = rawRenderer.trim();
      }
    } catch {
      // Restricted WebGL contexts may block debug_renderer_info.
    }
  }
  return {
    adapterName,
    isSoftware: SOFTWARE_GPU_RE.test(adapterName),
  };
}

function publishGlobals(info) {
  if (typeof window === 'undefined') return;
  window.__RENDER_API__ = info.api;
  window.__RENDER_INFO__ = {
    api: info.api,
    adapterName: info.adapterName,
    isSoftware: info.isSoftware,
    antialias: info.antialias,
    requestedApi: info.requestedApi,
  };
}

function attachLossListeners(renderer, api, onContextLost, onContextRestored) {
  const cleanups = [];
  const domEl = renderer?.domElement;

  if (api === 'webgpu') {
    const prevHandler = renderer.onDeviceLost;
    renderer.onDeviceLost = (info) => {
      try {
        prevHandler?.(info);
      } catch {
        // Ignore default handler errors during teardown.
      }
      onContextLost?.(info);
    };
    cleanups.push(() => {
      if (renderer.onDeviceLost) renderer.onDeviceLost = prevHandler ?? null;
    });
  }

  if (domEl && typeof domEl.addEventListener === 'function') {
    const handleLost = (event) => {
      event?.preventDefault?.();
      onContextLost?.(event);
    };
    const handleRestored = (event) => {
      onContextRestored?.(event);
    };
    domEl.addEventListener('webglcontextlost', handleLost, false);
    domEl.addEventListener('webglcontextrestored', handleRestored, false);
    cleanups.push(() => {
      domEl.removeEventListener('webglcontextlost', handleLost, false);
      domEl.removeEventListener('webglcontextrestored', handleRestored, false);
    });
  }

  return () => {
    for (const fn of cleanups) fn();
    cleanups.length = 0;
  };
}

function hasWebGL2Probe() {
  if (typeof document === 'undefined' || typeof document.createElement !== 'function') {
    return true;
  }
  let probe = null;
  let gl = null;
  try {
    probe = document.createElement('canvas');
    if (!probe || typeof probe.getContext !== 'function') return true;
    gl = probe.getContext('webgl2', { antialias: false });
    if (!gl) return false;
    return true;
  } catch {
    return false;
  } finally {
    try {
      gl?.getExtension?.('WEBGL_lose_context')?.loseContext?.();
    } catch {
      // Ignore cleanup errors on probe context.
    }
  }
}

async function tryInitRenderer(RendererCtor, options) {
  let renderer = null;
  try {
    renderer = new RendererCtor(options);
    if (typeof renderer.init === 'function') {
      await renderer.init();
    }
    return renderer;
  } catch {
    try {
      renderer?.dispose?.();
    } catch {
      // Ignore cleanup errors on failed init.
    }
    return null;
  }
}

export async function createBestRenderer({
  container = null,
  requestedApi = 'auto',
  onContextLost = null,
  onContextRestored = null,
  ThreeModule = THREE,
  navigatorObj = typeof navigator !== 'undefined' ? navigator : null,
} = {}) {
  const req = normalizeRequestedApi(requestedApi);
  const RendererCtor = ThreeModule?.WebGPURenderer ?? null;

  const makeFallback2D = () => {
    const result = {
      api: 'canvas2d',
      renderer: null,
      isSoftware: true,
      adapterName: 'HTML5 Canvas 2D',
      antialias: false,
      requestedApi: req,
      cleanup: () => {},
    };
    publishGlobals(result);
    return result;
  };

  if (req === '2d' || !RendererCtor) {
    return makeFallback2D();
  }

  // Tier 1: Native WebGPU
  if ((req === 'auto' || req === 'webgpu') && navigatorObj && 'gpu' in navigatorObj && navigatorObj.gpu) {
    const renderer = await tryInitRenderer(RendererCtor, {
      antialias: true,
      powerPreference: 'high-performance',
    });
    if (renderer) {
      if (renderer.backend?.isWebGPUBackend === true) {
        const { adapterName, isSoftware } = detectWebGpuAdapterInfo(renderer);
        const cleanup = attachLossListeners(renderer, 'webgpu', onContextLost, onContextRestored);
        const result = {
          api: 'webgpu',
          renderer,
          isSoftware,
          adapterName,
          antialias: true,
          requestedApi: req,
          cleanup,
        };
        publishGlobals(result);
        return result;
      }
      try {
        renderer.dispose?.();
      } catch {
        // Ignore teardown errors when backend silently downgraded.
      }
    }
  }

  // Tier 2: WebGL2 via WebGPURenderer({ forceWebGL: true })
  // Pre-probe WebGL2 on a throwaway canvas so zero-WebGL environments skip straight to Canvas 2D
  // without triggering Three.js r187's unawaited internal WebGLExtensions(null) rejection!
  if (!hasWebGL2Probe()) {
    return makeFallback2D();
  }

  const gl2Attempts = [
    { forceWebGL: true, antialias: true, powerPreference: 'high-performance' },
    { forceWebGL: true, antialias: false, powerPreference: 'default' },
  ];

  for (const opts of gl2Attempts) {
    const renderer = await tryInitRenderer(RendererCtor, opts);
    if (renderer) {
      const { adapterName, isSoftware } = detectWebGl2AdapterInfo(renderer);
      const cleanup = attachLossListeners(renderer, 'webgl2', onContextLost, onContextRestored);
      const result = {
        api: 'webgl2',
        renderer,
        isSoftware,
        adapterName,
        antialias: Boolean(opts.antialias),
        requestedApi: req,
        cleanup,
      };
      publishGlobals(result);
      return result;
    }
  }

  // Tier 3: Canvas 2D Fallback
  return makeFallback2D();
}
