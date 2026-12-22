/* Warm Matte Film — vivo T3x (V2338) & Low-RAM Optimized ES5 App
 * - Dynamic Rear/Front resolution presets matched to Camera2 capabilities
 * - Front camera horizontal mirroring (preview + capture, just like native camera apps)
 * - Rotation handling (Auto + 0/90/180/270 override) so rotated devices never flip upside down
 * - Manual camera start only; zero-copy WebGL preview; WebGL 2 TEXTURE_3D -> GL1 -> 2D fallback
 * - Single probe-free WebGL init (never wastes a context slot on 4GB RAM Android WebViews)
 */
(function (window, document) {
  'use strict';

  /* 1. SPEC TABLES (filter_specification.txt Parts 3.1 & 3.2) */
  var LUT_SIZE = 33;
  var B_ANCHORS = [0, 85, 170, 255];
  var RG_ANCHORS = [0, 64, 128, 192, 255];
  var R_CURVES = [
    [14.1, 41.1, 79.3, 157.1, 231.4],
    [15.7, 43.5, 80.1, 157.8, 234.1],
    [19.8, 43.7, 82.8, 160.7, 234.1],
    [15.5, 39.6, 69.3, 142.7, 239.7]
  ];
  var G_CURVES = [
    [10.5, 39.4, 74.2, 131.5, 202.8],
    [11.7, 38.1, 73.9, 134.2, 209.5],
    [13.1, 39.9, 73.1, 139.2, 216.2],
    [14.7, 42.2, 76.8, 142.2, 227.0]
  ];
  var B_MEAN_OUT = [33.1, 49.6, 91.8, 195.7];
  var R_AVG = [15.0, 42.0, 78.0, 155.0, 235.0];
  var G_AVG = [12.0, 39.0, 74.0, 137.0, 210.0];

  /* Sensor presets matched to vivo T3x Camera2 modes (also safe on other phones) */
  var PRESETS_REAR = [
    { v: '640x480', t: '640 \u00d7 480 (Fastest / Low RAM)' },
    { v: '1280x720', t: '1280 \u00d7 720 (720p \u2014 Recommended)', d: true },
    { v: '1920x1080', t: '1920 \u00d7 1080 (1080p)' },
    { v: '3840x2160', t: '3840 \u00d7 2160 (4K UHD \u2014 Rear Max Video)' },
    { v: '4080x3060', t: '4080 \u00d7 3060 (12.5 MP \u2014 Rear Max Still)' },
    { v: 'custom', t: 'Custom W \u00d7 H...' }
  ];
  var PRESETS_FRONT = [
    { v: '640x480', t: '640 \u00d7 480 (Fastest / Low RAM)' },
    { v: '1280x720', t: '1280 \u00d7 720 (720p \u2014 Recommended)', d: true },
    { v: '1920x1080', t: '1920 \u00d7 1080 (1080p \u2014 Front Max Video)' },
    { v: '3264x2448', t: '3264 \u00d7 2448 (8 MP \u2014 Front Max Still)' },
    { v: 'custom', t: 'Custom W \u00d7 H...' }
  ];

  /* 2. FEATURE DETECTION (without wasting extra WebGL context slots!) */
  var nav = window.navigator || {};
  var urlObj = window.URL || window.webkitURL;
  var legacyGUM = nav.getUserMedia || nav.webkitGetUserMedia || nav.mozGetUserMedia || nav.msGetUserMedia;
  var CAPS = {
    canvas2d: false,
    imageData: false,
    mediaDevices: !!(nav.mediaDevices && typeof nav.mediaDevices.getUserMedia === 'function'),
    legacyGUM: typeof legacyGUM === 'function',
    imageCapture: typeof window.ImageCapture === 'function',
    objectURL: !!(urlObj && typeof urlObj.createObjectURL === 'function'),
    blob: typeof window.Blob === 'function',
    fileReader: typeof window.FileReader === 'function',
    typedArray: typeof window.Uint8Array === 'function',
    downloadAttr: ('download' in document.createElement('a'))
  };

  (function probe2D() {
    try {
      var c = document.createElement('canvas');
      if (c && c.getContext) {
        var ctx = c.getContext('2d');
        if (ctx) {
          CAPS.canvas2d = true;
          CAPS.imageData = (typeof ctx.getImageData === 'function');
        }
      }
    } catch (e) {}
  })();

  /* 3. MATH & LUT HELPERS */
  function clamp(v, lo, hi) { return v < lo ? lo : (v > hi ? hi : v); }

  function interp1d(x, xs, ys) {
    if (x <= xs[0]) { return ys[0]; }
    if (x >= xs[xs.length - 1]) { return ys[ys.length - 1]; }
    for (var i = 0; i < xs.length - 1; i++) {
      if (x <= xs[i + 1]) {
        return ys[i] + ((x - xs[i]) / (xs[i + 1] - xs[i])) * (ys[i + 1] - ys[i]);
      }
    }
    return ys[ys.length - 1];
  }

  function makeBytes(n) {
    if (CAPS.typedArray) { return new Uint8Array(n); }
    var a = new Array(n);
    for (var i = 0; i < n; i++) { a[i] = 0; }
    return a;
  }

  function buildSpecLUT(N) {
    var data = makeBytes(N * N * N * 3);
    var scale = 255 / (N - 1);
    var idx = 0, bi, gi, ri, i, lo, hi, tb, r, g, b, ro, go, bo;
    for (bi = 0; bi < N; bi++) {
      b = bi * scale; lo = 0; hi = 0;
      for (i = 0; i < B_ANCHORS.length - 1; i++) {
        if (b >= B_ANCHORS[i]) { lo = i; hi = i + 1; }
      }
      if (b >= 255) { lo = 3; hi = 3; }
      tb = (lo === hi) ? 0 : (b - B_ANCHORS[lo]) / (B_ANCHORS[hi] - B_ANCHORS[lo]);
      for (gi = 0; gi < N; gi++) {
        g = gi * scale;
        var gBase = interp1d(g, RG_ANCHORS, G_CURVES[lo]) + tb * (interp1d(g, RG_ANCHORS, G_CURVES[hi]) - interp1d(g, RG_ANCHORS, G_CURVES[lo]));
        var bBase = interp1d(b, B_ANCHORS, B_MEAN_OUT);
        for (ri = 0; ri < N; ri++) {
          r = ri * scale;
          ro = interp1d(r, RG_ANCHORS, R_CURVES[lo]) + tb * (interp1d(r, RG_ANCHORS, R_CURVES[hi]) - interp1d(r, RG_ANCHORS, R_CURVES[lo]));
          go = gBase - 0.04 * (r - 127.5);
          bo = clamp(bBase + 0.03 * (r - 127.5), 30, 200);
          data[idx++] = Math.round(clamp(ro, 0, 255));
          data[idx++] = Math.round(clamp(go, 0, 255));
          data[idx++] = Math.round(bo);
        }
      }
    }
    return { size: N, data: data, label: 'Built-in ' + N + '\u00b3' };
  }

  function buildParam1D() {
    var r = makeBytes(256), g = makeBytes(256), b = makeBytes(256), i;
    for (i = 0; i < 256; i++) {
      r[i] = Math.round(clamp(interp1d(i, RG_ANCHORS, R_AVG), 0, 255));
      g[i] = Math.round(clamp(interp1d(i, RG_ANCHORS, G_AVG), 0, 255));
      b[i] = Math.round(clamp(interp1d(i, B_ANCHORS, B_MEAN_OUT), 30, 200));
    }
    return { r: r, g: g, b: b };
  }

  function parseCube(text, name) {
    var lines = text.split(/\r?\n/), size = 0, vals = [], i, l, p, r, g, b;
    for (i = 0; i < lines.length; i++) {
      l = lines[i].replace(/^\s+|\s+$/g, '');
      if (!l || l.charAt(0) === '#') { continue; }
      if (l.indexOf('LUT_3D_SIZE') === 0) { size = parseInt(l.split(/\s+/)[1], 10); continue; }
      if (l.indexOf('TITLE') === 0 || l.indexOf('DOMAIN_') === 0 || l.indexOf('LUT_1D_SIZE') === 0) { continue; }
      p = l.split(/\s+/);
      if (p.length >= 3) {
        r = parseFloat(p[0]); g = parseFloat(p[1]); b = parseFloat(p[2]);
        if (!isNaN(r) && !isNaN(g) && !isNaN(b)) {
          vals.push(Math.round(clamp(r * 255, 0, 255)));
          vals.push(Math.round(clamp(g * 255, 0, 255)));
          vals.push(Math.round(clamp(b * 255, 0, 255)));
        }
      }
    }
    if (size < 2 || vals.length !== size * size * size * 3) { return { error: 'Invalid .cube file.' }; }
    var data = makeBytes(vals.length);
    for (i = 0; i < vals.length; i++) { data[i] = vals[i]; }
    return { size: size, data: data, label: (name || 'Custom') + ' (' + size + '\u00b3)' };
  }

  function sampleTrilinear(lut, r, g, b, out) {
    var N = lut.size, d = lut.data, m = N - 1, s = m / 255;
    var rn = r * s, gn = g * s, bn = b * s;
    var r0 = clamp(Math.floor(rn), 0, m - 1);
    var g0 = clamp(Math.floor(gn), 0, m - 1);
    var b0 = clamp(Math.floor(bn), 0, m - 1);
    var fr = rn - r0, fg = gn - g0, fb = bn - b0;
    var sg = N * 3, sb = N * N * 3, base = b0 * sb + g0 * sg + r0 * 3;
    var ifr = 1 - fr, ifg = 1 - fg, ifb = 1 - fb, ch;
    for (ch = 0; ch < 3; ch++) {
      var v00 = d[base + ch] * ifr + d[base + 3 + ch] * fr;
      var v10 = d[base + sg + ch] * ifr + d[base + sg + 3 + ch] * fr;
      var v01 = d[base + sb + ch] * ifr + d[base + sb + 3 + ch] * fr;
      var v11 = d[base + sb + sg + ch] * ifr + d[base + sb + sg + 3 + ch] * fr;
      out[ch] = (v00 * ifg + v10 * fg) * ifb + (v01 * ifg + v11 * fg) * fb;
    }
  }

  function buildStripRGBA(lut) {
    var N = lut.size, w = N * N, out = makeBytes(w * N * 4), bi, gi, ri, si, di;
    for (bi = 0; bi < N; bi++) {
      for (gi = 0; gi < N; gi++) {
        for (ri = 0; ri < N; ri++) {
          si = (bi * N * N + gi * N + ri) * 3;
          di = (gi * w + bi * N + ri) * 4;
          out[di] = lut.data[si]; out[di + 1] = lut.data[si + 1]; out[di + 2] = lut.data[si + 2]; out[di + 3] = 255;
        }
      }
    }
    return { w: w, h: N, data: out };
  }

  /* 4. WEBGL RENDERER (direct context creation, mirror uniform for front camera) */
  var lastGLErr = '';

  function createGLRenderer(canvas) {
    lastGLErr = '';
    var gl = null, isGL2 = false;
    try {
      if (CAPS.typedArray) {
        gl = canvas.getContext('webgl2', { preserveDrawingBuffer: true, antialias: false, alpha: false });
        if (gl) { isGL2 = true; }
      }
      if (!gl) {
        gl = canvas.getContext('webgl', { preserveDrawingBuffer: true, antialias: false, alpha: false }) ||
             canvas.getContext('experimental-webgl', { preserveDrawingBuffer: true, antialias: false, alpha: false });
      }
    } catch (e) {
      lastGLErr = e && e.message ? e.message : 'context error';
      return null;
    }
    if (!gl) { lastGLErr = 'getContext returned null'; return null; }

    var vSrc = isGL2 ? [
      '#version 300 es',
      'in vec2 a_pos; out vec2 v_uv; uniform float u_mirror;',
      'void main(){ v_uv = a_pos*0.5+0.5; v_uv.y = 1.0-v_uv.y; if(u_mirror>0.5){ v_uv.x = 1.0-v_uv.x; } gl_Position = vec4(a_pos,0.0,1.0); }'
    ].join('\n') : [
      'attribute vec2 a_pos; varying vec2 v_uv; uniform float u_mirror;',
      'void main(){ v_uv = a_pos*0.5+0.5; v_uv.y = 1.0-v_uv.y; if(u_mirror>0.5){ v_uv.x = 1.0-v_uv.x; } gl_Position = vec4(a_pos,0.0,1.0); }'
    ].join('\n');

    var fSrc = isGL2 ? [
      '#version 300 es',
      'precision mediump float; precision mediump sampler3D;',
      'in vec2 v_uv; out vec4 fragColor;',
      'uniform sampler2D u_img; uniform sampler3D u_lut3d;',
      'uniform float u_lutSize, u_warmth, u_contrast, u_matte, u_sat, u_useLut;',
      'vec3 evalP(vec3 c){ vec3 p=c; p.r=clamp(0.059+0.862*p.r-0.024*sin((p.r-0.55)*3.14159),0.0,1.0); p.g=clamp(0.047+0.776*p.g-0.04*(c.r-0.5),0.0,1.0); p.b=clamp(0.130+0.638*pow(max(p.b,0.0001),1.55)+0.03*(c.r-0.5),0.118,0.784); return p; }',
      'void main(){ vec3 c=texture(u_img,v_uv).rgb; c.r=clamp(c.r+u_warmth,0.0,1.0); c.b=clamp(c.b-u_warmth,0.0,1.0); vec3 o; if(u_useLut>0.5){ o=texture(u_lut3d, c*(u_lutSize-1.0)/u_lutSize+0.5/u_lutSize).rgb; } else { o=evalP(c); } o=(o-0.5)*u_contrast+0.5; o=o*(1.0-u_matte*2.125)+u_matte; float l=dot(o,vec3(0.299,0.587,0.114)); fragColor=vec4(clamp(mix(vec3(l),o,u_sat),0.0,1.0),1.0); }'
    ].join('\n') : [
      'precision mediump float; varying vec2 v_uv;',
      'uniform sampler2D u_img, u_lut;',
      'uniform float u_lutSize, u_warmth, u_contrast, u_matte, u_sat, u_useLut;',
      'vec3 sampleStrip(vec3 c){ float N=u_lutSize; float sl=c.b*(N-1.0); float s0=floor(sl); float s1=min(s0+1.0,N-1.0); float u0=(s0*N+0.5+c.r*(N-1.0))/(N*N); float u1=(s1*N+0.5+c.r*(N-1.0))/(N*N); float v=(0.5+c.g*(N-1.0))/N; return mix(texture2D(u_lut,vec2(u0,v)).rgb, texture2D(u_lut,vec2(u1,v)).rgb, sl-s0); }',
      'vec3 evalP(vec3 c){ vec3 p=c; p.r=clamp(0.059+0.862*p.r-0.024*sin((p.r-0.55)*3.14159),0.0,1.0); p.g=clamp(0.047+0.776*p.g-0.04*(c.r-0.5),0.0,1.0); p.b=clamp(0.130+0.638*pow(max(p.b,0.0001),1.55)+0.03*(c.r-0.5),0.118,0.784); return p; }',
      'void main(){ vec3 c=texture2D(u_img,v_uv).rgb; c.r=clamp(c.r+u_warmth,0.0,1.0); c.b=clamp(c.b-u_warmth,0.0,1.0); vec3 o; if(u_useLut>0.5){ o=sampleStrip(c); } else { o=evalP(c); } o=(o-0.5)*u_contrast+0.5; o=o*(1.0-u_matte*2.125)+u_matte; float l=dot(o,vec3(0.299,0.587,0.114)); gl_FragColor=vec4(clamp(mix(vec3(l),o,u_sat),0.0,1.0),1.0); }'
    ].join('\n');

    function comp(type, src) {
      var sh = gl.createShader(type);
      gl.shaderSource(sh, src);
      gl.compileShader(sh);
      if (!gl.getShaderParameter(sh, gl.COMPILE_STATUS)) {
        lastGLErr = gl.getShaderInfoLog(sh) || 'shader compile error';
        return null;
      }
      return sh;
    }
    var vs = comp(gl.VERTEX_SHADER, vSrc), fs = comp(gl.FRAGMENT_SHADER, fSrc);
    if (!vs || !fs) { return null; }
    var prog = gl.createProgram();
    gl.attachShader(prog, vs); gl.attachShader(prog, fs); gl.linkProgram(prog);
    if (!gl.getProgramParameter(prog, gl.LINK_STATUS)) {
      lastGLErr = gl.getProgramInfoLog(prog) || 'link error';
      return null;
    }
    gl.useProgram(prog);

    var buf = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, buf);
    gl.bufferData(gl.ARRAY_BUFFER, CAPS.typedArray ? new Float32Array([-1, -1, 1, -1, -1, 1, -1, 1, 1, -1, 1, 1]) : [-1, -1, 1, -1, -1, 1, -1, 1, 1, -1, 1, 1], gl.STATIC_DRAW);
    var ap = gl.getAttribLocation(prog, 'a_pos');
    gl.enableVertexAttribArray(ap);
    gl.vertexAttribPointer(ap, 2, gl.FLOAT, false, 0, 0);

    var imgTex = gl.createTexture();
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, imgTex);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);

    var lutTex = gl.createTexture();
    var lutTarget = isGL2 ? gl.TEXTURE_3D : gl.TEXTURE_2D;
    gl.activeTexture(gl.TEXTURE1);
    gl.bindTexture(lutTarget, lutTex);
    gl.texParameteri(lutTarget, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(lutTarget, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    if (isGL2) { gl.texParameteri(lutTarget, gl.TEXTURE_WRAP_R, gl.CLAMP_TO_EDGE); }
    gl.texParameteri(lutTarget, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
    gl.texParameteri(lutTarget, gl.TEXTURE_MAG_FILTER, gl.LINEAR);

    var locs = {
      img: gl.getUniformLocation(prog, 'u_img'),
      lut: gl.getUniformLocation(prog, isGL2 ? 'u_lut3d' : 'u_lut'),
      size: gl.getUniformLocation(prog, 'u_lutSize'),
      warm: gl.getUniformLocation(prog, 'u_warmth'),
      con: gl.getUniformLocation(prog, 'u_contrast'),
      mat: gl.getUniformLocation(prog, 'u_matte'),
      sat: gl.getUniformLocation(prog, 'u_sat'),
      useLut: gl.getUniformLocation(prog, 'u_useLut'),
      mirror: gl.getUniformLocation(prog, 'u_mirror')
    };
    gl.uniform1i(locs.img, 0);
    gl.uniform1i(locs.lut, 1);

    function uploadLUT(lut) {
      gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1);
      gl.activeTexture(gl.TEXTURE1);
      gl.bindTexture(lutTarget, lutTex);
      if (isGL2) {
        var N = lut.size, rgba = new Uint8Array(N * N * N * 4), i, j = 0;
        for (i = 0; i < lut.data.length; i += 3) {
          rgba[j++] = lut.data[i]; rgba[j++] = lut.data[i + 1]; rgba[j++] = lut.data[i + 2]; rgba[j++] = 255;
        }
        gl.texImage3D(gl.TEXTURE_3D, 0, gl.RGBA, N, N, N, 0, gl.RGBA, gl.UNSIGNED_BYTE, rgba);
      } else {
        var st = buildStripRGBA(lut);
        gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, st.w, st.h, 0, gl.RGBA, gl.UNSIGNED_BYTE, st.data);
      }
      gl.uniform1f(locs.size, lut.size);
    }

    function draw(src, w, h, mode, tw, mirror) {
      if (canvas.width !== w || canvas.height !== h) {
        canvas.width = w; canvas.height = h;
      }
      gl.viewport(0, 0, w, h);
      gl.useProgram(prog);
      gl.activeTexture(gl.TEXTURE0);
      gl.bindTexture(gl.TEXTURE_2D, imgTex);
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, src);
      gl.uniform1f(locs.useLut, mode === 'lut' ? 1.0 : 0.0);
      gl.uniform1f(locs.mirror, mirror ? 1.0 : 0.0);
      gl.uniform1f(locs.warm, tw.warmth / 255);
      gl.uniform1f(locs.con, tw.contrast);
      gl.uniform1f(locs.mat, tw.matte / 255);
      gl.uniform1f(locs.sat, tw.saturation);
      gl.drawArrays(gl.TRIANGLES, 0, 6);
    }

    return { isGL2: isGL2, uploadLUT: uploadLUT, draw: draw, canvas: canvas };
  }

  /* 5. DOM & STATE */
  function $(id) { return document.getElementById(id); }
  function on(n, e, f) { if (n && n.addEventListener) { n.addEventListener(e, f, false); } }

  var el = {
    badge: $('engine-badge'), status: $('status-bar'), diag: $('diag-caps'),
    tabPhoto: $('tab-photo'), tabCam: $('tab-camera'), panePhoto: $('pane-photo'), paneCam: $('pane-camera'),
    fileIn: $('file-input'), capIn: $('capture-input'), btnSample: $('btn-sample'),
    camPreset: $('cam-preset'), camFacing: $('cam-facing'), customRow: $('custom-res-row'),
    camW: $('cam-w'), camH: $('cam-h'), camPreviewMode: $('cam-preview-mode'),
    camRotate: $('cam-rotate'), chkMirror: $('chk-mirror'), chkIC: $('chk-imagecapture'),
    btnStartCam: $('btn-start-cam'), btnStopCam: $('btn-stop-cam'), btnCapCam: $('btn-capture-cam'),
    video: $('camera-video'), camGLCanvas: $('camera-gl-canvas'), camIdle: $('camera-idle'), camMeta: $('cam-meta'),
    viewSplit: $('view-split'), viewSide: $('view-side'), viewAfter: $('view-after'),
    empty: $('empty-state'), cmpSplit: $('compare-split'), cmpSide: $('compare-side'),
    splitWrap: $('split-before-wrap'), splitDiv: $('split-divider'), splitRange: $('split-range'),
    cBefore: $('canvas-before'), cAfter: $('canvas-after'),
    cSideBefore: $('canvas-side-before'), cSideAfter: $('canvas-side-after'),
    progWrap: $('progress-wrap'), progFill: $('progress-fill'), progText: $('progress-text'), progRole: $('progress-role'),
    procMeta: $('proc-meta'), outBar: $('output-bar'),
    btnJpg: $('btn-dl-jpg'), btnPng: $('btn-dl-png'), btnFull: $('btn-dl-full'),
    dlFallback: $('download-fallback'), dlImg: $('download-fallback-img'),
    mode: $('select-mode'), engine: $('select-engine'), maxDim: $('select-max-dim'),
    aspect: $('select-aspect'), customAspectRow: $('custom-aspect-row'), aspectW: $('aspect-w'), aspectH: $('aspect-h'),
    cubeIn: $('cube-input'), lutLabel: $('lut-source-label'),
    twW: $('tweak-warmth'), twC: $('tweak-contrast'), twM: $('tweak-matte'), twS: $('tweak-saturation'),
    vW: $('val-warmth'), vC: $('val-contrast'), vM: $('val-matte'), vS: $('val-saturation'),
    btnApply: $('btn-apply'), btnReset: $('btn-reset-tweaks')
  };

  var state = {
    lut: buildSpecLUT(LUT_SIZE),
    p1d: buildParam1D(),
    glMain: null,
    glCam: null,
    srcImg: null,
    origW: 0, origH: 0,
    hasRes: false,
    view: 'split',
    stream: null,
    camTimer: null,
    chunkTimer: null,
    lastObjURL: null
  };

  function msg(txt, kind) {
    el.status.className = 'alert alert-' + (kind || 'info');
    el.status.textContent = txt;
    el.status.hidden = !txt;
  }

  function isFrontCam() { return el.camFacing.value === 'user'; }
  function shouldMirror() { return isFrontCam() && el.chkMirror && el.chkMirror.checked; }

  function populatePresets() {
    var list = isFrontCam() ? PRESETS_FRONT : PRESETS_REAR;
    var i, opt;
    el.camPreset.innerHTML = '';
    for (i = 0; i < list.length; i++) {
      opt = document.createElement('option');
      opt.value = list[i].v;
      opt.textContent = list[i].t;
      if (list[i].d) { opt.selected = true; }
      el.camPreset.appendChild(opt);
    }
    el.customRow.hidden = (el.camPreset.value !== 'custom');
    if (el.chkMirror) {
      el.chkMirror.disabled = !isFrontCam();
    }
  }

  function getRotationDeg() {
    if (!el.camRotate) { return 0; }
    var val = el.camRotate.value;
    if (val === 'auto') { return 0; }
    return parseInt(val, 10) || 0;
  }

  function applyPreviewTransforms() {
    var deg = getRotationDeg();
    var mir = shouldMirror();
    var parts = [];
    if (deg !== 0) { parts.push('rotate(' + deg + 'deg)'); }
    if (mir) { parts.push('scaleX(-1)'); }
    var t = parts.length ? parts.join(' ') : 'none';
    el.video.style.transform = t;
    el.video.style.webkitTransform = t;
    /* WebGL canvas mirrors via u_mirror uniform, rotates via CSS */
    var glT = deg !== 0 ? ('rotate(' + deg + 'deg)') : 'none';
    el.camGLCanvas.style.transform = glT;
    el.camGLCanvas.style.webkitTransform = glT;
  }

  function getTweaks() {
    return {
      warmth: parseFloat(el.twW.value) || 0,
      contrast: parseFloat(el.twC.value) || 1,
      matte: parseFloat(el.twM.value) || 0,
      saturation: parseFloat(el.twS.value) || 1
    };
  }

  function updateSliders() {
    el.vW.textContent = el.twW.value;
    el.vC.textContent = parseFloat(el.twC.value).toFixed(2);
    el.vM.textContent = el.twM.value;
    el.vS.textContent = parseFloat(el.twS.value).toFixed(2);
  }

  function initBackends() {
    var off = document.createElement('canvas');
    state.glMain = createGLRenderer(off);
    if (state.glMain) { state.glMain.uploadLUT(state.lut); }

    if (state.glMain) {
      el.badge.textContent = state.glMain.isGL2 ? 'WebGL 2' : 'WebGL 1';
    } else if (CAPS.canvas2d && CAPS.imageData) {
      el.badge.textContent = 'Canvas 2D';
    } else {
      el.badge.textContent = 'No Canvas';
    }
    el.diag.textContent =
      'WebGL: ' + (state.glMain ? (state.glMain.isGL2 ? 'Yes (WebGL 2 TEXTURE_3D)' : 'Yes (WebGL 1)') : ('No [' + lastGLErr + ']')) +
      ' | Canvas 2D: ' + (CAPS.canvas2d ? 'Yes' : 'No') +
      ' | Camera: ' + (CAPS.mediaDevices ? 'Modern' : (CAPS.legacyGUM ? 'Legacy' : 'File only')) +
      ' | ImageCapture: ' + (CAPS.imageCapture ? 'Yes' : 'No') +
      ' | Download: ' + (CAPS.blob && CAPS.downloadAttr ? 'Native' : 'Manual') +
      ' | Screen: ' + window.innerWidth + '\u00d7' + window.innerHeight;
  }

  /* 6. IMAGE PROCESSING */
  function computeCropRect(srcW, srcH) {
    var val = el.aspect ? el.aspect.value : 'orig';
    if (!val || val === 'orig') {
      return { sx: 0, sy: 0, sw: srcW, sh: srcH };
    }
    var aw = 0, ah = 0;
    if (val === 'custom') {
      aw = parseFloat(el.aspectW.value) || 0;
      ah = parseFloat(el.aspectH.value) || 0;
    } else {
      var parts = val.split(':');
      aw = parseFloat(parts[0]) || 0;
      ah = parseFloat(parts[1]) || 0;
    }
    if (aw <= 0 || ah <= 0) {
      return { sx: 0, sy: 0, sw: srcW, sh: srcH };
    }
    var targetRatio = aw / ah;
    var srcRatio = srcW / srcH;
    var sw = srcW, sh = srcH, sx = 0, sy = 0;
    if (srcRatio > targetRatio) {
      sw = Math.max(1, Math.round(srcH * targetRatio));
      sx = Math.round((srcW - sw) / 2);
    } else if (srcRatio < targetRatio) {
      sh = Math.max(1, Math.round(srcW / targetRatio));
      sy = Math.round((srcH - sh) / 2);
    }
    return { sx: sx, sy: sy, sw: sw, sh: sh };
  }

  function scaledDims(w, h, max) {
    if (!max || max <= 0) { return { w: w, h: h }; }
    var big = w > h ? w : h;
    if (big <= max) { return { w: w, h: h }; }
    var s = max / big;
    return { w: Math.max(1, Math.round(w * s)), h: Math.max(1, Math.round(h * s)) };
  }

  function clearCanvas(c) { if (c) { c.width = 0; c.height = 0; } }

  function stopChunk() {
    if (state.chunkTimer) { window.clearTimeout(state.chunkTimer); state.chunkTimer = null; }
    el.progWrap.hidden = true;
  }

  function runCPUChunked(srcC, dstC, mode, tw, done) {
    stopChunk();
    var w = srcC.width, h = srcC.height;
    dstC.width = w; dstC.height = h;
    var sCtx = srcC.getContext('2d'), dCtx = dstC.getContext('2d');
    var sd = sCtx.getImageData(0, 0, w, h), dd = dCtx.createImageData(w, h);
    var s = sd.data, d = dd.data, useLut = (mode === 'lut'), rows = Math.max(8, Math.floor(60000 / Math.max(1, w)));
    var y = 0, t0 = new Date().getTime(), tmp = [0, 0, 0];
    el.progWrap.hidden = false;

    function step() {
      var ye = Math.min(h, y + rows), row, col, idx, r, g, b;
      for (row = y; row < ye; row++) {
        idx = row * w * 4;
        for (col = 0; col < w; col++) {
          r = clamp(s[idx] + tw.warmth, 0, 255);
          g = s[idx + 1];
          b = clamp(s[idx + 2] - tw.warmth, 0, 255);
          if (useLut) {
            sampleTrilinear(state.lut, r, g, b, tmp);
          } else {
            var ri = Math.round(r);
            tmp[0] = state.p1d.r[ri];
            tmp[1] = clamp(state.p1d.g[Math.round(g)] - 0.04 * (ri - 127.5), 0, 255);
            tmp[2] = clamp(state.p1d.b[Math.round(b)] + 0.03 * (ri - 127.5), 30, 200);
          }
          var nr = tmp[0], ng = tmp[1], nb = tmp[2];
          if (tw.contrast !== 1) {
            nr = (nr - 128) * tw.contrast + 128; ng = (ng - 128) * tw.contrast + 128; nb = (nb - 128) * tw.contrast + 128;
          }
          if (tw.matte > 0) {
            var ms = 1 - (tw.matte / 120);
            nr = nr * ms + tw.matte; ng = ng * ms + tw.matte; nb = nb * ms + tw.matte;
          }
          if (tw.saturation !== 1) {
            var lu = 0.299 * nr + 0.587 * ng + 0.114 * nb;
            nr = lu + (nr - lu) * tw.saturation; ng = lu + (ng - lu) * tw.saturation; nb = lu + (nb - lu) * tw.saturation;
          }
          d[idx] = Math.round(clamp(nr, 0, 255));
          d[idx + 1] = Math.round(clamp(ng, 0, 255));
          d[idx + 2] = Math.round(clamp(nb, 0, 255));
          d[idx + 3] = 255;
          idx += 4;
        }
      }
      y = ye;
      var pct = Math.round((y / h) * 100);
      el.progFill.style.width = pct + '%';
      el.progRole.setAttribute('aria-valuenow', String(pct));
      el.progText.textContent = 'Processing ' + pct + '%...';
      if (y < h) { state.chunkTimer = window.setTimeout(step, 0); }
      else {
        dCtx.putImageData(dd, 0, 0);
        el.progWrap.hidden = true; state.chunkTimer = null;
        if (done) { done(new Date().getTime() - t0); }
      }
    }
    step();
  }

  function applySplit(pct) {
    pct = clamp(pct, 0, 100);
    el.splitWrap.style.width = pct + '%';
    el.splitDiv.style.left = pct + '%';
    var ow = el.cAfter.clientWidth || el.cAfter.offsetWidth;
    if (ow > 0) { el.cBefore.style.width = ow + 'px'; }
  }

  function updateView() {
    if (!state.hasRes) { return; }
    el.viewSplit.className = 'mini-btn' + (state.view === 'split' ? ' is-active' : '');
    el.viewSide.className = 'mini-btn' + (state.view === 'side' ? ' is-active' : '');
    el.viewAfter.className = 'mini-btn' + (state.view === 'after' ? ' is-active' : '');
    if (state.view === 'side') {
      el.cmpSplit.hidden = true; el.cmpSide.hidden = false;
      el.cSideBefore.width = el.cBefore.width; el.cSideBefore.height = el.cBefore.height;
      el.cSideAfter.width = el.cAfter.width; el.cSideAfter.height = el.cAfter.height;
      el.cSideBefore.getContext('2d').drawImage(el.cBefore, 0, 0);
      el.cSideAfter.getContext('2d').drawImage(el.cAfter, 0, 0);
    } else {
      el.cmpSide.hidden = true; el.cmpSplit.hidden = false;
      applySplit(state.view === 'after' ? 0 : parseInt(el.splitRange.value, 10));
      el.splitDiv.style.display = state.view === 'after' ? 'none' : 'block';
    }
  }

  function pickEngine() {
    var p = el.engine.value;
    if (p === 'webgl' && state.glMain) { return 'webgl'; }
    if (p === 'canvas2d' && CAPS.canvas2d) { return 'canvas2d'; }
    if (state.glMain) { return 'webgl'; }
    if (CAPS.canvas2d && CAPS.imageData) { return 'canvas2d'; }
    return 'none';
  }

  function applyFilter() {
    if (!state.srcImg) { return; }
    var eng = pickEngine();
    if (eng === 'none') { msg('No Canvas/WebGL available.', 'error'); return; }
    var crop = computeCropRect(state.origW, state.origH);
    var dm = scaledDims(crop.sw, crop.sh, parseInt(el.maxDim.value, 10));
    var mode = el.mode.value, tw = getTweaks();
    el.cBefore.width = dm.w; el.cBefore.height = dm.h;
    el.cBefore.getContext('2d').drawImage(state.srcImg, crop.sx, crop.sy, crop.sw, crop.sh, 0, 0, dm.w, dm.h);

    function finish(ms, label) {
      state.hasRes = true; el.empty.hidden = true; el.outBar.hidden = false; updateView();
      var note = dm.w < state.origW ? ' (from ' + state.origW + '\u00d7' + state.origH + ')' : '';
      el.procMeta.textContent = dm.w + '\u00d7' + dm.h + note + ' | ' + label + ' | ' + ms + ' ms';
    }

    if (eng === 'webgl') {
      var t0 = new Date().getTime();
      try {
        state.glMain.draw(el.cBefore, dm.w, dm.h, mode, tw, false);
        el.cAfter.width = dm.w; el.cAfter.height = dm.h;
        el.cAfter.getContext('2d').drawImage(state.glMain.canvas, 0, 0);
        finish(new Date().getTime() - t0, state.glMain.isGL2 ? 'WebGL 2' : 'WebGL 1');
        return;
      } catch (e) {}
    }
    runCPUChunked(el.cBefore, el.cAfter, mode, tw, function (ms) { finish(ms, 'Canvas 2D'); });
  }

  function setSource(img, w, h) {
    msg(''); state.srcImg = img; state.origW = w; state.origH = h;
    el.btnApply.disabled = false; el.dlFallback.hidden = true;
    applyFilter();
  }

  function handleFile(file) {
    if (!file || !file.type || file.type.indexOf('image/') !== 0) {
      msg('Select a valid JPEG, PNG, or WebP image.', 'error'); return;
    }
    var img = new Image();
    img.onload = function () { setSource(img, img.naturalWidth || img.width, img.naturalHeight || img.height); };
    img.onerror = function () { msg('Could not decode image.', 'error'); };
    if (CAPS.objectURL) {
      if (state.lastObjURL) { try { urlObj.revokeObjectURL(state.lastObjURL); } catch (e) {} }
      state.lastObjURL = urlObj.createObjectURL(file);
      img.src = state.lastObjURL;
    } else if (CAPS.fileReader) {
      var rd = new FileReader();
      rd.onload = function (ev) { img.src = ev.target.result; };
      rd.readAsDataURL(file);
    }
  }

  function loadTestChart() {
    if (!CAPS.canvas2d) { return; }
    var w = 640, h = 400, c = document.createElement('canvas');
    c.width = w; c.height = h;
    var ctx = c.getContext('2d'), g = ctx.createLinearGradient(0, 0, w, 0);
    g.addColorStop(0, '#000'); g.addColorStop(0.5, '#808080'); g.addColorStop(1, '#fff');
    ctx.fillStyle = g; ctx.fillRect(0, 0, w, h);
    var p = ['#d62828', '#f77f00', '#fcbf49', '#2a9d8f', '#264653', '#1d3557', '#6a4c93', '#e07a5f'];
    for (var i = 0; i < p.length; i++) { ctx.fillStyle = p[i]; ctx.fillRect(i * (w / p.length), 60, w / p.length, 130); }
    var pr = ['#000', '#000055', '#0000aa', '#00f', '#f00', '#0f0', '#ff0', '#fff'];
    for (var j = 0; j < pr.length; j++) { ctx.fillStyle = pr[j]; ctx.fillRect(j * (w / pr.length), 240, w / pr.length, 100); }
    var img = new Image();
    img.onload = function () { clearCanvas(c); setSource(img, w, h); };
    img.src = c.toDataURL('image/png');
  }

  /* 7. CAMERA MODULE (Dynamic presets, front mirror, rotation override, manual start) */
  function stopCamera() {
    if (state.camTimer) { window.clearTimeout(state.camTimer); state.camTimer = null; }
    if (state.stream) {
      var ts = state.stream.getTracks ? state.stream.getTracks() : [];
      for (var i = 0; i < ts.length; i++) { if (ts[i].stop) { ts[i].stop(); } }
      state.stream = null;
    }
    el.video.srcObject = null;
    el.video.style.display = 'none';
    el.camGLCanvas.style.display = 'none';
    el.camIdle.style.display = 'block';
    el.btnStartCam.disabled = false;
    el.btnStopCam.disabled = true;
    el.btnCapCam.disabled = true;
    el.camMeta.textContent = 'Stream stopped.';
  }

  function startPreviewLoop() {
    if (state.camTimer) { window.clearTimeout(state.camTimer); state.camTimer = null; }
    applyPreviewTransforms();
    var pMode = el.camPreviewMode.value;
    if (pMode === 'off' || !state.stream) {
      el.camGLCanvas.style.display = 'none';
      if (state.stream) { el.video.style.display = 'block'; }
      return;
    }
    var fps = parseInt(pMode, 10) || 10;
    var delay = Math.round(1000 / fps);

    if (!state.glCam) {
      state.glCam = createGLRenderer(el.camGLCanvas);
      if (state.glCam) { state.glCam.uploadLUT(state.lut); }
    }
    if (!state.glCam) {
      el.camGLCanvas.style.display = 'none';
      el.video.style.display = 'block';
      msg('Live WebGL preview unavailable; showing raw video.', 'info');
      return;
    }
    el.video.style.display = 'none';
    el.camGLCanvas.style.display = 'block';

    function tick() {
      if (!state.stream || el.camPreviewMode.value === 'off') { return; }
      var vw = el.video.videoWidth, vh = el.video.videoHeight;
      if (vw > 0 && vh > 0) {
        var pv = scaledDims(vw, vh, 640);
        state.glCam.draw(el.video, pv.w, pv.h, el.mode.value, getTweaks(), shouldMirror());
      }
      state.camTimer = window.setTimeout(tick, delay);
    }
    tick();
  }

  function getSelectedCamSize() {
    var v = el.camPreset.value;
    if (v === 'custom') {
      return {
        w: clamp(parseInt(el.camW.value, 10) || 1280, 160, 4096),
        h: clamp(parseInt(el.camH.value, 10) || 720, 120, 3072)
      };
    }
    var parts = v.split('x');
    return { w: parseInt(parts[0], 10), h: parseInt(parts[1], 10) };
  }

  function onCamOk(stream) {
    state.stream = stream;
    if ('srcObject' in el.video) { el.video.srcObject = stream; }
    else if (CAPS.objectURL) { el.video.src = urlObj.createObjectURL(stream); }
    el.video.play();
    el.camIdle.style.display = 'none';
    el.btnStartCam.disabled = true;
    el.btnStopCam.disabled = false;
    el.btnCapCam.disabled = false;
    el.video.onloadedmetadata = function () {
      var capInfo = '';
      try {
        var tr = stream.getVideoTracks()[0];
        if (tr && tr.getCapabilities) {
          var caps = tr.getCapabilities();
          if (caps && caps.width && caps.height) {
            capInfo = ' | Sensor max: ' + caps.width.max + '\u00d7' + caps.height.max;
          }
        }
      } catch (e) {}
      el.camMeta.textContent = (isFrontCam() ? 'Front' : 'Rear') + ' live: ' +
        el.video.videoWidth + '\u00d7' + el.video.videoHeight + capInfo;
      applyPreviewTransforms();
    };
    startPreviewLoop();
  }

  function onCamErr(err) {
    var t = 'Camera unavailable. Use Native Camera under Photo.';
    if (err && (err.name === 'NotAllowedError' || err.name === 'PermissionDeniedError')) {
      t = 'Camera permission denied.';
    }
    msg(t, 'warn');
  }

  function startCamera() {
    stopCamera(); msg('');
    var sz = getSelectedCamSize();
    var c1 = { video: { facingMode: el.camFacing.value, width: { ideal: sz.w }, height: { ideal: sz.h } }, audio: false };
    if (CAPS.mediaDevices) {
      el.camMeta.textContent = 'Opening ' + sz.w + '\u00d7' + sz.h + '...';
      nav.mediaDevices.getUserMedia(c1).then(onCamOk, onCamErr);
    } else if (CAPS.legacyGUM) {
      try { legacyGUM.call(nav, { video: true, audio: false }, onCamOk, onCamErr); }
      catch (e) { onCamErr(e); }
    } else {
      onCamErr(null);
    }
  }

  /* Draw oriented + optionally mirrored capture to canvas */
  function captureVideoFrame() {
    var vw = el.video.videoWidth, vh = el.video.videoHeight;
    if (!vw || !vh) { return; }
    var deg = getRotationDeg();
    var mir = shouldMirror();
    var swap = (deg === 90 || deg === 270);
    var outW = swap ? vh : vw;
    var outH = swap ? vw : vh;

    var c = document.createElement('canvas');
    c.width = outW; c.height = outH;
    var ctx = c.getContext('2d');
    ctx.translate(outW / 2, outH / 2);
    if (deg !== 0) { ctx.rotate((deg * Math.PI) / 180); }
    if (mir) { ctx.scale(-1, 1); }
    ctx.drawImage(el.video, -vw / 2, -vh / 2, vw, vh);

    var img = new Image();
    img.onload = function () { clearCanvas(c); setSource(img, outW, outH); };
    img.src = c.toDataURL('image/png');
  }

  function captureCamera() {
    if (!state.stream) { return; }
    var tracks = state.stream.getVideoTracks ? state.stream.getVideoTracks() : [];
    if (el.chkIC.checked && CAPS.imageCapture && tracks.length > 0 && !shouldMirror() && getRotationDeg() === 0) {
      try {
        var ic = new window.ImageCapture(tracks[0]);
        if (typeof ic.takePhoto === 'function') {
          el.camMeta.textContent = 'Capturing still photo...';
          ic.takePhoto().then(function (blob) {
            handleFile(blob);
            el.camMeta.textContent = 'Still captured via ImageCapture.';
          }, captureVideoFrame);
          return;
        }
      } catch (e) {}
    }
    captureVideoFrame();
  }

  /* 8. DOWNLOAD */
  function saveCanvas(canvas, mime, ext, name) {
    var q = mime === 'image/jpeg' ? 0.92 : undefined;
    function manual(url) { el.dlImg.src = url; el.dlFallback.hidden = false; }
    if (canvas.toBlob && CAPS.objectURL && CAPS.downloadAttr) {
      canvas.toBlob(function (b) {
        if (!b) { manual(canvas.toDataURL(mime, q)); return; }
        var u = urlObj.createObjectURL(b), a = document.createElement('a');
        a.href = u; a.download = name + '.' + ext;
        document.body.appendChild(a); a.click(); document.body.removeChild(a);
        window.setTimeout(function () { try { urlObj.revokeObjectURL(u); } catch (e) {} }, 1500);
      }, mime, q);
    } else if (canvas.toDataURL) {
      manual(canvas.toDataURL(mime, q));
    }
  }

  function saveFullRes() {
    if (!state.srcImg) { return; }
    var crop = computeCropRect(state.origW, state.origH);
    var w = crop.sw, h = crop.sh, tmpIn = document.createElement('canvas'), tmpOut = document.createElement('canvas');
    tmpIn.width = w; tmpIn.height = h;
    tmpIn.getContext('2d').drawImage(state.srcImg, crop.sx, crop.sy, crop.sw, crop.sh, 0, 0, w, h);
    if (pickEngine() === 'webgl' && state.glMain) {
      try {
        state.glMain.draw(tmpIn, w, h, el.mode.value, getTweaks(), false);
        tmpOut.width = w; tmpOut.height = h;
        tmpOut.getContext('2d').drawImage(state.glMain.canvas, 0, 0);
        saveCanvas(tmpOut, 'image/jpeg', 'jpg', 'warm-matte-film-full');
        clearCanvas(tmpIn); clearCanvas(tmpOut);
        return;
      } catch (e) {}
    }
    runCPUChunked(tmpIn, tmpOut, el.mode.value, getTweaks(), function () {
      saveCanvas(tmpOut, 'image/jpeg', 'jpg', 'warm-matte-film-full');
      clearCanvas(tmpIn); clearCanvas(tmpOut);
    });
  }

  /* 9. EVENTS */
  function setTab(isCam) {
    el.tabPhoto.className = 'seg-btn' + (isCam ? '' : ' is-active');
    el.tabCam.className = 'seg-btn' + (isCam ? ' is-active' : '');
    el.tabPhoto.setAttribute('aria-selected', isCam ? 'false' : 'true');
    el.tabCam.setAttribute('aria-selected', isCam ? 'true' : 'false');
    el.panePhoto.hidden = isCam;
    el.paneCam.hidden = !isCam;
    if (!isCam) { stopCamera(); }
  }

  on(el.tabPhoto, 'click', function () { setTab(false); });
  on(el.tabCam, 'click', function () { setTab(true); });
  on(el.fileIn, 'change', function () { if (el.fileIn.files && el.fileIn.files[0]) { handleFile(el.fileIn.files[0]); } });
  on(el.capIn, 'change', function () { if (el.capIn.files && el.capIn.files[0]) { handleFile(el.capIn.files[0]); } });
  on(el.btnSample, 'click', loadTestChart);

  on(el.camFacing, 'change', function () {
    /* Stop camera safely on lens switch and dynamically update resolution list */
    stopCamera();
    populatePresets();
    applyPreviewTransforms();
  });
  on(el.camPreset, 'change', function () { el.customRow.hidden = (el.camPreset.value !== 'custom'); });
  on(el.camPreviewMode, 'change', function () { if (state.stream) { startPreviewLoop(); } });
  on(el.camRotate, 'change', applyPreviewTransforms);
  on(el.chkMirror, 'change', applyPreviewTransforms);
  on(el.btnStartCam, 'click', startCamera);
  on(el.btnStopCam, 'click', stopCamera);
  on(el.btnCapCam, 'click', captureCamera);

  on(el.cubeIn, 'change', function () {
    if (!el.cubeIn.files || !el.cubeIn.files[0] || !CAPS.fileReader) { return; }
    var f = el.cubeIn.files[0], rd = new FileReader();
    rd.onload = function (ev) {
      var p = parseCube(ev.target.result, f.name);
      if (p.error) { msg(p.error, 'error'); return; }
      state.lut = p; el.lutLabel.textContent = p.label;
      if (state.glMain) { state.glMain.uploadLUT(p); }
      if (state.glCam) { state.glCam.uploadLUT(p); }
      if (state.srcImg) { applyFilter(); }
    };
    rd.readAsText(f);
  });

  on(el.btnApply, 'click', applyFilter);
  on(el.mode, 'change', function () { if (state.srcImg) { applyFilter(); } });
  on(el.engine, 'change', function () { if (state.srcImg) { applyFilter(); } });
  on(el.maxDim, 'change', function () { if (state.srcImg) { applyFilter(); } });
  on(el.aspect, 'change', function () {
    el.customAspectRow.hidden = (el.aspect.value !== 'custom');
    if (state.srcImg) { applyFilter(); }
  });
  on(el.aspectW, 'change', function () { if (state.srcImg && el.aspect.value === 'custom') { applyFilter(); } });
  on(el.aspectH, 'change', function () { if (state.srcImg && el.aspect.value === 'custom') { applyFilter(); } });
  on(el.twW, 'input', updateSliders); on(el.twC, 'input', updateSliders);
  on(el.twM, 'input', updateSliders); on(el.twS, 'input', updateSliders);
  on(el.btnReset, 'click', function () {
    el.twW.value = '0'; el.twC.value = '1'; el.twM.value = '0'; el.twS.value = '1';
    updateSliders(); if (state.srcImg) { applyFilter(); }
  });
  on(el.splitRange, 'input', function () { if (state.view === 'split') { applySplit(parseInt(el.splitRange.value, 10)); } });
  on(el.viewSplit, 'click', function () { state.view = 'split'; updateView(); });
  on(el.viewSide, 'click', function () { state.view = 'side'; updateView(); });
  on(el.viewAfter, 'click', function () { state.view = 'after'; updateView(); });
  on(el.btnJpg, 'click', function () { if (state.hasRes) { saveCanvas(el.cAfter, 'image/jpeg', 'jpg', 'warm-matte-film'); } });
  on(el.btnPng, 'click', function () { if (state.hasRes) { saveCanvas(el.cAfter, 'image/png', 'png', 'warm-matte-film'); } });
  on(el.btnFull, 'click', saveFullRes);

  function handleResizeOrRotate() {
    if (state.hasRes && state.view === 'split') { applySplit(parseInt(el.splitRange.value, 10)); }
    if (state.stream) { applyPreviewTransforms(); }
  }
  on(window, 'resize', handleResizeOrRotate);
  on(window, 'orientationchange', handleResizeOrRotate);
  if (window.screen && window.screen.orientation && window.screen.orientation.addEventListener) {
    window.screen.orientation.addEventListener('change', handleResizeOrRotate);
  }

  populatePresets();
  updateSliders();
  initBackends();
})(window, document);
