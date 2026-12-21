/* Warm Matte Film — Offline Filter Tool (ES5)
 * Pure hand-written JavaScript. No frameworks, no build step, no dependencies.
 * Pipelines:
 *   1. WebGL 2 (TEXTURE_3D hardware trilinear) or WebGL 1 (2D strip atlas shader)
 *   2. Canvas 2D pixel loop (chunked processing to prevent UI freezes)
 *   3. Safe non-canvas fallback guidance
 */
(function (window, document) {
  'use strict';

  /* ========================================================================
   * 1. MEASURED FILTER SPECIFICATION (filter_specification.txt, Parts 1 & 3)
   * ======================================================================== */
  var SPEC_LUT_SIZE = 33;
  var B_ANCHORS = [0, 85, 170, 255];
  var RG_ANCHORS = [0, 64, 128, 192, 255];

  /* Measured per-slice tone curves (Part 3.1) */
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

  /* Measured blue-channel mean outputs (Part 3.2) */
  var B_MEAN_OUT = [33.1, 49.6, 91.8, 195.7];

  /* Average per-channel 1D curves for the fast Parametric mode */
  var R_AVG_CURVE = [15.0, 42.0, 78.0, 155.0, 235.0];
  var G_AVG_CURVE = [12.0, 39.0, 74.0, 137.0, 210.0];

  /* ========================================================================
   * 2. FEATURE DETECTION
   * ======================================================================== */
  function detectCapabilities() {
    var hasCanvas2D = false;
    var hasWebGL = false;
    var hasWebGL2 = false;
    var hasImageData = false;
    var testCanvas;

    try {
      testCanvas = document.createElement('canvas');
      if (testCanvas && testCanvas.getContext) {
        var ctx2d = testCanvas.getContext('2d');
        if (ctx2d) {
          hasCanvas2D = true;
          hasImageData = (typeof ctx2d.getImageData === 'function');
        }
        var gl2 = testCanvas.getContext('webgl2');
        if (gl2) {
          hasWebGL2 = true;
          hasWebGL = true;
        } else {
          var gl1 = testCanvas.getContext('webgl') || testCanvas.getContext('experimental-webgl');
          if (gl1) {
            hasWebGL = true;
          }
        }
      }
    } catch (e) {
      /* Ignore capability probe errors */
    }

    var nav = window.navigator || {};
    var hasMediaDevices = !!(nav.mediaDevices && typeof nav.mediaDevices.getUserMedia === 'function');
    var legacyGUM = nav.getUserMedia || nav.webkitGetUserMedia || nav.mozGetUserMedia || nav.msGetUserMedia;
    var hasLegacyGUM = (typeof legacyGUM === 'function');

    var urlObj = window.URL || window.webkitURL;
    var hasObjectURL = !!(urlObj && typeof urlObj.createObjectURL === 'function');
    var hasBlob = (typeof window.Blob === 'function');
    var hasFileReader = (typeof window.FileReader === 'function');
    var hasImageBitmap = (typeof window.createImageBitmap === 'function');
    var hasTypedArray = (typeof window.Uint8Array === 'function');
    var hasDownloadAttr = ('download' in document.createElement('a'));
    var hasRAF = (typeof window.requestAnimationFrame === 'function');

    return {
      canvas2d: hasCanvas2D,
      imageData: hasImageData,
      webgl: hasWebGL,
      webgl2: hasWebGL2,
      mediaDevices: hasMediaDevices,
      legacyGUM: hasLegacyGUM,
      legacyGUMFn: legacyGUM || null,
      objectURL: hasObjectURL,
      urlObj: urlObj || null,
      blob: hasBlob,
      fileReader: hasFileReader,
      imageBitmap: hasImageBitmap,
      typedArray: hasTypedArray,
      downloadAttr: hasDownloadAttr,
      raf: hasRAF
    };
  }

  var CAPS = detectCapabilities();

  /* ========================================================================
   * 3. MATH & LUT HELPERS (pure ES5)
   * ======================================================================== */
  function clamp(v, lo, hi) {
    if (v < lo) { return lo; }
    if (v > hi) { return hi; }
    return v;
  }

  function interp1d(x, xs, ys) {
    var i, t;
    if (x <= xs[0]) { return ys[0]; }
    if (x >= xs[xs.length - 1]) { return ys[ys.length - 1]; }
    for (i = 0; i < xs.length - 1; i++) {
      if (x <= xs[i + 1]) {
        t = (x - xs[i]) / (xs[i + 1] - xs[i]);
        return ys[i] + t * (ys[i + 1] - ys[i]);
      }
    }
    return ys[ys.length - 1];
  }

  function evalSpecFilter(r, g, b) {
    var lo = 0, hi = 0, i, tb;
    for (i = 0; i < B_ANCHORS.length - 1; i++) {
      if (b >= B_ANCHORS[i]) {
        lo = i;
        hi = i + 1;
      }
    }
    if (b >= B_ANCHORS[B_ANCHORS.length - 1]) {
      lo = B_ANCHORS.length - 1;
      hi = lo;
    }
    tb = (lo === hi) ? 0 : (b - B_ANCHORS[lo]) / (B_ANCHORS[hi] - B_ANCHORS[lo]);

    var rLo = interp1d(r, RG_ANCHORS, R_CURVES[lo]);
    var rHi = interp1d(r, RG_ANCHORS, R_CURVES[hi]);
    var rOut = rLo + tb * (rHi - rLo);

    var gLo = interp1d(g, RG_ANCHORS, G_CURVES[lo]);
    var gHi = interp1d(g, RG_ANCHORS, G_CURVES[hi]);
    var gOut = gLo + tb * (gHi - gLo);

    /* Centered R->G cross-channel bleed preserving slice means */
    gOut = gOut - 0.04 * (r - 127.5);

    /* Blue curve clamped to [30, 200] + mild centered R->B bleed */
    var bOut = interp1d(b, B_ANCHORS, B_MEAN_OUT);
    bOut = bOut + 0.03 * (r - 127.5);
    bOut = clamp(bOut, 30, 200);

    return [
      clamp(rOut, 0, 255),
      clamp(gOut, 0, 255),
      clamp(bOut, 0, 255)
    ];
  }

  function makeByteArray(len) {
    if (CAPS.typedArray) {
      return new Uint8Array(len);
    }
    var arr = new Array(len);
    for (var i = 0; i < len; i++) { arr[i] = 0; }
    return arr;
  }

  /* Synthesize 33x33x33 RGB LUT in standard .cube order (R fastest, B slowest) */
  function buildSpecLUT(size) {
    var total = size * size * size * 3;
    var data = makeByteArray(total);
    var scale = 255 / (size - 1);
    var idx = 0;
    var bi, gi, ri, res;

    for (bi = 0; bi < size; bi++) {
      var b = bi * scale;
      for (gi = 0; gi < size; gi++) {
        var g = gi * scale;
        for (ri = 0; ri < size; ri++) {
          var r = ri * scale;
          res = evalSpecFilter(r, g, b);
          data[idx++] = Math.round(res[0]);
          data[idx++] = Math.round(res[1]);
          data[idx++] = Math.round(res[2]);
        }
      }
    }
    return {
      size: size,
      data: data,
      label: 'Built-in (spec-synthesized ' + size + '\u00b3)'
    };
  }

  /* Build 1D 256-entry tone curve LUTs for the Parametric mode */
  function buildParametric1D() {
    var r1d = makeByteArray(256);
    var g1d = makeByteArray(256);
    var b1d = makeByteArray(256);
    var i;
    for (i = 0; i < 256; i++) {
      r1d[i] = Math.round(clamp(interp1d(i, RG_ANCHORS, R_AVG_CURVE), 0, 255));
      g1d[i] = Math.round(clamp(interp1d(i, RG_ANCHORS, G_AVG_CURVE), 0, 255));
      b1d[i] = Math.round(clamp(interp1d(i, B_ANCHORS, B_MEAN_OUT), 30, 200));
    }
    return { r: r1d, g: g1d, b: b1d };
  }

  /* Parse an Adobe/Resolve .cube 3D LUT text file */
  function parseCubeFile(text, fileName) {
    var lines = text.split(/\r?\n/);
    var size = 0;
    var values = [];
    var i, line, parts, r, g, b;

    for (i = 0; i < lines.length; i++) {
      line = lines[i].replace(/^\s+|\s+$/g, '');
      if (!line || line.charAt(0) === '#') { continue; }
      if (line.indexOf('LUT_3D_SIZE') === 0) {
        parts = line.split(/\s+/);
        size = parseInt(parts[1], 10);
        continue;
      }
      if (
        line.indexOf('TITLE') === 0 ||
        line.indexOf('DOMAIN_MIN') === 0 ||
        line.indexOf('DOMAIN_MAX') === 0 ||
        line.indexOf('LUT_1D_SIZE') === 0
      ) {
        continue;
      }
      parts = line.split(/\s+/);
      if (parts.length >= 3) {
        r = parseFloat(parts[0]);
        g = parseFloat(parts[1]);
        b = parseFloat(parts[2]);
        if (!isNaN(r) && !isNaN(g) && !isNaN(b)) {
          values.push(Math.round(clamp(r * 255, 0, 255)));
          values.push(Math.round(clamp(g * 255, 0, 255)));
          values.push(Math.round(clamp(b * 255, 0, 255)));
        }
      }
    }

    if (size < 2 || values.length !== size * size * size * 3) {
      return { error: 'Invalid .cube file (expected ' + (size * size * size) + ' RGB triplets for size ' + size + ').' };
    }

    var data = makeByteArray(values.length);
    for (i = 0; i < values.length; i++) { data[i] = values[i]; }

    return {
      size: size,
      data: data,
      label: (fileName || 'Custom .cube') + ' (' + size + '\u00b3)'
    };
  }

  /* Trilinear interpolation on RGB byte LUT */
  function sampleLUTTrilinear(lut, r, g, b, out) {
    var N = lut.size;
    var data = lut.data;
    var maxIdx = N - 1;
    var scale = maxIdx / 255;

    var rn = r * scale;
    var gn = g * scale;
    var bn = b * scale;

    var r0 = Math.floor(rn);
    var g0 = Math.floor(gn);
    var b0 = Math.floor(bn);

    if (r0 >= maxIdx) { r0 = maxIdx - 1; }
    if (g0 >= maxIdx) { g0 = maxIdx - 1; }
    if (b0 >= maxIdx) { b0 = maxIdx - 1; }
    if (r0 < 0) { r0 = 0; }
    if (g0 < 0) { g0 = 0; }
    if (b0 < 0) { b0 = 0; }

    var fr = rn - r0;
    var fg = gn - g0;
    var fb = bn - b0;

    var strideG = N * 3;
    var strideB = N * N * 3;

    var base = b0 * strideB + g0 * strideG + r0 * 3;
    var c000 = base;
    var c100 = base + 3;
    var c010 = base + strideG;
    var c110 = base + strideG + 3;
    var c001 = base + strideB;
    var c101 = base + strideB + 3;
    var c011 = base + strideB + strideG;
    var c111 = base + strideB + strideG + 3;

    var ifr = 1 - fr;
    var ifg = 1 - fg;
    var ifb = 1 - fb;

    var ch;
    for (ch = 0; ch < 3; ch++) {
      var v00 = data[c000 + ch] * ifr + data[c100 + ch] * fr;
      var v10 = data[c010 + ch] * ifr + data[c110 + ch] * fr;
      var v01 = data[c001 + ch] * ifr + data[c101 + ch] * fr;
      var v11 = data[c011 + ch] * ifr + data[c111 + ch] * fr;
      var v0 = v00 * ifg + v10 * fg;
      var v1 = v01 * ifg + v11 * fg;
      out[ch] = v0 * ifb + v1 * fb;
    }
  }

  /* Apply optional pre/post parametric tweaks (Part 5.5) */
  function applyTweaksToPixel(r, g, b, tweaks, out) {
    var nr = r;
    var ng = g;
    var nb = b;

    if (tweaks.contrast !== 1) {
      nr = (nr - 128) * tweaks.contrast + 128;
      ng = (ng - 128) * tweaks.contrast + 128;
      nb = (nb - 128) * tweaks.contrast + 128;
    }

    if (tweaks.matte > 0) {
      var mScale = 1 - (tweaks.matte / 120);
      nr = nr * mScale + tweaks.matte;
      ng = ng * mScale + tweaks.matte;
      nb = nb * mScale + tweaks.matte;
    }

    if (tweaks.saturation !== 1) {
      var luma = 0.299 * nr + 0.587 * ng + 0.114 * nb;
      nr = luma + (nr - luma) * tweaks.saturation;
      ng = luma + (ng - luma) * tweaks.saturation;
      nb = luma + (nb - luma) * tweaks.saturation;
    }

    out[0] = clamp(nr, 0, 255);
    out[1] = clamp(ng, 0, 255);
    out[2] = clamp(nb, 0, 255);
  }

  /* Build a 2D horizontal strip atlas (N*N wide, N tall) for WebGL 1 LUT lookup */
  function buildLUTStripRGBA(lut) {
    var N = lut.size;
    var width = N * N;
    var height = N;
    var out = makeByteArray(width * height * 4);
    var bi, gi, ri, srcIdx, dstIdx;

    for (bi = 0; bi < N; bi++) {
      for (gi = 0; gi < N; gi++) {
        for (ri = 0; ri < N; ri++) {
          srcIdx = (bi * N * N + gi * N + ri) * 3;
          /* Row = G, Column = B*N + R */
          dstIdx = (gi * width + (bi * N + ri)) * 4;
          out[dstIdx] = lut.data[srcIdx];
          out[dstIdx + 1] = lut.data[srcIdx + 1];
          out[dstIdx + 2] = lut.data[srcIdx + 2];
          out[dstIdx + 3] = 255;
        }
      }
    }
    return { width: width, height: height, data: out };
  }

  /* ========================================================================
   * 4. WEBGL PROCESSOR (WebGL 1 2D strip atlas + tweaks shader)
   *    Works on old Android/iOS GPUs that lack WebGL 2 TEXTURE_3D.
   * ======================================================================== */
  var lastWebGLError = '';

  function createWebGL2Processor() {
    var glCanvas = document.createElement('canvas');
    var gl = null;
    try {
      gl = glCanvas.getContext('webgl2', { preserveDrawingBuffer: true, premultipliedAlpha: false }) ||
           glCanvas.getContext('webgl2');
    } catch (e) {
      return null;
    }
    if (!gl) { return null; }

    var vertSrc = [
      '#version 300 es',
      'in vec2 a_pos;',
      'out vec2 v_uv;',
      'void main() {',
      '  v_uv = a_pos * 0.5 + 0.5;',
      '  v_uv.y = 1.0 - v_uv.y;',
      '  gl_Position = vec4(a_pos, 0.0, 1.0);',
      '}'
    ].join('\n');

    var fragSrc = [
      '#version 300 es',
      'precision highp float;',
      'precision highp sampler3D;',
      'in vec2 v_uv;',
      'out vec4 fragColor;',
      'uniform sampler2D u_img;',
      'uniform sampler3D u_lut3d;',
      'uniform float u_lutSize;',
      'uniform float u_warmth;',
      'uniform float u_contrast;',
      'uniform float u_matte;',
      'uniform float u_sat;',
      'uniform float u_useLut;',
      'vec3 evalParam(vec3 c) {',
      '  vec3 p = c;',
      '  p.r = clamp(0.059 + 0.862 * p.r + 0.06 * sin((p.r - 0.55) * 3.14159) * -0.4, 0.0, 1.0);',
      '  p.g = clamp(0.047 + 0.776 * p.g - 0.04 * (c.r - 0.5), 0.0, 1.0);',
      '  p.b = clamp(0.130 + 0.638 * pow(max(p.b, 0.0001), 1.55) + 0.03 * (c.r - 0.5), 0.118, 0.784);',
      '  return p;',
      '}',
      'void main() {',
      '  vec3 c = texture(u_img, v_uv).rgb;',
      '  c.r = clamp(c.r + u_warmth, 0.0, 1.0);',
      '  c.b = clamp(c.b - u_warmth, 0.0, 1.0);',
      '  vec3 outC;',
      '  if (u_useLut > 0.5) {',
      '    vec3 idx = c * (u_lutSize - 1.0) / u_lutSize + 0.5 / u_lutSize;',
      '    outC = texture(u_lut3d, idx).rgb;',
      '  } else {',
      '    outC = evalParam(c);',
      '  }',
      '  outC = (outC - 0.5) * u_contrast + 0.5;',
      '  float mScale = 1.0 - (u_matte * 255.0 / 120.0);',
      '  outC = outC * mScale + u_matte;',
      '  float luma = dot(outC, vec3(0.299, 0.587, 0.114));',
      '  outC = mix(vec3(luma), outC, u_sat);',
      '  fragColor = vec4(clamp(outC, 0.0, 1.0), 1.0);',
      '}'
    ].join('\n');

    function compile(type, s) {
      var sh = gl.createShader(type);
      gl.shaderSource(sh, s);
      gl.compileShader(sh);
      if (!gl.getShaderParameter(sh, gl.COMPILE_STATUS)) {
        lastWebGLError = 'GL2 compile: ' + (gl.getShaderInfoLog(sh) || 'unknown');
        return null;
      }
      return sh;
    }

    var vs = compile(gl.VERTEX_SHADER, vertSrc);
    var fs = compile(gl.FRAGMENT_SHADER, fragSrc);
    if (!vs || !fs) { return null; }

    var prog = gl.createProgram();
    gl.attachShader(prog, vs);
    gl.attachShader(prog, fs);
    gl.linkProgram(prog);
    if (!gl.getProgramParameter(prog, gl.LINK_STATUS)) {
      lastWebGLError = 'GL2 link: ' + (gl.getProgramInfoLog(prog) || 'unknown');
      return null;
    }

    gl.useProgram(prog);

    var buf = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, buf);
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 1, -1, -1, 1, -1, 1, 1, -1, 1, 1]), gl.STATIC_DRAW);
    var aPos = gl.getAttribLocation(prog, 'a_pos');
    gl.enableVertexAttribArray(aPos);
    gl.vertexAttribPointer(aPos, 2, gl.FLOAT, false, 0, 0);

    var imgTex = gl.createTexture();
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, imgTex);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);

    var lutTex = gl.createTexture();
    gl.activeTexture(gl.TEXTURE1);
    gl.bindTexture(gl.TEXTURE_3D, lutTex);
    gl.texParameteri(gl.TEXTURE_3D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_3D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_3D, gl.TEXTURE_WRAP_R, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_3D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_3D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);

    var locs = {
      img: gl.getUniformLocation(prog, 'u_img'),
      lut: gl.getUniformLocation(prog, 'u_lut3d'),
      lutSize: gl.getUniformLocation(prog, 'u_lutSize'),
      warmth: gl.getUniformLocation(prog, 'u_warmth'),
      contrast: gl.getUniformLocation(prog, 'u_contrast'),
      matte: gl.getUniformLocation(prog, 'u_matte'),
      sat: gl.getUniformLocation(prog, 'u_sat'),
      useLut: gl.getUniformLocation(prog, 'u_useLut')
    };

    gl.uniform1i(locs.img, 0);
    gl.uniform1i(locs.lut, 1);

    function uploadLUT(lut) {
      var N = lut.size;
      var rgba = new Uint8Array(N * N * N * 4);
      var i, j = 0;
      for (i = 0; i < lut.data.length; i += 3) {
        rgba[j++] = lut.data[i];
        rgba[j++] = lut.data[i + 1];
        rgba[j++] = lut.data[i + 2];
        rgba[j++] = 255;
      }
      gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1);
      gl.activeTexture(gl.TEXTURE1);
      gl.bindTexture(gl.TEXTURE_3D, lutTex);
      gl.texImage3D(gl.TEXTURE_3D, 0, gl.RGBA, N, N, N, 0, gl.RGBA, gl.UNSIGNED_BYTE, rgba);
      gl.uniform1f(locs.lutSize, N);
    }

    function render(source, width, height, mode, tweaks, targetCanvas) {
      if (glCanvas.width !== width || glCanvas.height !== height) {
        glCanvas.width = width;
        glCanvas.height = height;
      }
      gl.viewport(0, 0, width, height);
      gl.useProgram(prog);
      gl.activeTexture(gl.TEXTURE0);
      gl.bindTexture(gl.TEXTURE_2D, imgTex);
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, source);
      gl.uniform1f(locs.useLut, (mode === 'lut') ? 1.0 : 0.0);
      gl.uniform1f(locs.warmth, tweaks.warmth / 255);
      gl.uniform1f(locs.contrast, tweaks.contrast);
      gl.uniform1f(locs.matte, tweaks.matte / 255);
      gl.uniform1f(locs.sat, tweaks.saturation);
      gl.drawArrays(gl.TRIANGLES, 0, 6);
      if (targetCanvas) {
        targetCanvas.width = width;
        targetCanvas.height = height;
        targetCanvas.getContext('2d').drawImage(glCanvas, 0, 0);
      }
      return glCanvas;
    }

    return {
      isWebGL2: true,
      uploadLUT: uploadLUT,
      render: render,
      canvas: glCanvas
    };
  }

  function createWebGLProcessor() {
    lastWebGLError = '';
    var glCanvas = document.createElement('canvas');
    var gl = null;
    try {
      gl = glCanvas.getContext('webgl', { preserveDrawingBuffer: true, premultipliedAlpha: false }) ||
           glCanvas.getContext('experimental-webgl', { preserveDrawingBuffer: true, premultipliedAlpha: false }) ||
           glCanvas.getContext('webgl');
    } catch (e) {
      lastWebGLError = 'context threw: ' + (e && e.message ? e.message : 'unknown');
      return null;
    }
    if (!gl) {
      lastWebGLError = 'getContext("webgl") returned null';
      return null;
    }

    var vertSrc = [
      'attribute vec2 a_pos;',
      'varying vec2 v_uv;',
      'void main() {',
      '  v_uv = a_pos * 0.5 + 0.5;',
      '  v_uv.y = 1.0 - v_uv.y;',
      '  gl_Position = vec4(a_pos, 0.0, 1.0);',
      '}'
    ].join('\n');

    /* Uses 2D horizontal strip LUT (N slices along X) with manual Z linear mix */
    var fragSrc = [
      'precision mediump float;',
      'varying vec2 v_uv;',
      'uniform sampler2D u_img;',
      'uniform sampler2D u_lut;',
      'uniform float u_lutSize;',
      'uniform float u_warmth;',
      'uniform float u_contrast;',
      'uniform float u_matte;',
      'uniform float u_sat;',
      'uniform float u_useLut;',
      'vec3 sampleStrip(vec3 c) {',
      '  float N = u_lutSize;',
      '  float slice = c.b * (N - 1.0);',
      '  float s0 = floor(slice);',
      '  float s1 = min(s0 + 1.0, N - 1.0);',
      '  float t = slice - s0;',
      '  float u0 = (s0 * N + 0.5 + c.r * (N - 1.0)) / (N * N);',
      '  float u1 = (s1 * N + 0.5 + c.r * (N - 1.0)) / (N * N);',
      '  float v = (0.5 + c.g * (N - 1.0)) / N;',
      '  vec3 c0 = texture2D(u_lut, vec2(u0, v)).rgb;',
      '  vec3 c1 = texture2D(u_lut, vec2(u1, v)).rgb;',
      '  return mix(c0, c1, t);',
      '}',
      'vec3 evalParam(vec3 c) {',
      '  vec3 p = c;',
      '  p.r = clamp(0.059 + 0.862 * p.r + 0.06 * sin((p.r - 0.55) * 3.14159) * -0.4, 0.0, 1.0);',
      '  p.g = clamp(0.047 + 0.776 * p.g - 0.04 * (c.r - 0.5), 0.0, 1.0);',
      '  p.b = clamp(0.130 + 0.638 * pow(max(p.b, 0.0001), 1.55) + 0.03 * (c.r - 0.5), 0.118, 0.784);',
      '  return p;',
      '}',
      'void main() {',
      '  vec4 src = texture2D(u_img, v_uv);',
      '  vec3 c = src.rgb;',
      '  c.r = clamp(c.r + u_warmth, 0.0, 1.0);',
      '  c.b = clamp(c.b - u_warmth, 0.0, 1.0);',
      '  vec3 outC;',
      '  if (u_useLut > 0.5) { outC = sampleStrip(c); } else { outC = evalParam(c); }',
      '  outC = (outC - 0.5) * u_contrast + 0.5;',
      '  float mScale = 1.0 - (u_matte * 255.0 / 120.0);',
      '  outC = outC * mScale + u_matte;',
      '  float luma = dot(outC, vec3(0.299, 0.587, 0.114));',
      '  outC = mix(vec3(luma), outC, u_sat);',
      '  gl_FragColor = vec4(clamp(outC, 0.0, 1.0), 1.0);',
      '}'
    ].join('\n');

    function compile(type, src, label) {
      var sh = gl.createShader(type);
      gl.shaderSource(sh, src);
      gl.compileShader(sh);
      if (!gl.getShaderParameter(sh, gl.COMPILE_STATUS)) {
        lastWebGLError = label + ' compile failed: ' + (gl.getShaderInfoLog(sh) || 'unknown');
        return null;
      }
      return sh;
    }

    var vs = compile(gl.VERTEX_SHADER, vertSrc, 'VS');
    var fs = compile(gl.FRAGMENT_SHADER, fragSrc, 'FS');
    if (!vs || !fs) { return null; }

    var prog = gl.createProgram();
    gl.attachShader(prog, vs);
    gl.attachShader(prog, fs);
    gl.linkProgram(prog);
    if (!gl.getProgramParameter(prog, gl.LINK_STATUS)) {
      lastWebGLError = 'link failed: ' + (gl.getProgramInfoLog(prog) || 'unknown');
      return null;
    }

    gl.useProgram(prog);

    var buf = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, buf);
    var verts = CAPS.typedArray ?
      new Float32Array([-1, -1, 1, -1, -1, 1, -1, 1, 1, -1, 1, 1]) :
      [-1, -1, 1, -1, -1, 1, -1, 1, 1, -1, 1, 1];
    gl.bufferData(gl.ARRAY_BUFFER, verts, gl.STATIC_DRAW);

    var aPos = gl.getAttribLocation(prog, 'a_pos');
    gl.enableVertexAttribArray(aPos);
    gl.vertexAttribPointer(aPos, 2, gl.FLOAT, false, 0, 0);

    var imgTex = gl.createTexture();
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, imgTex);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);

    var lutTex = gl.createTexture();
    gl.activeTexture(gl.TEXTURE1);
    gl.bindTexture(gl.TEXTURE_2D, lutTex);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);

    var locs = {
      img: gl.getUniformLocation(prog, 'u_img'),
      lut: gl.getUniformLocation(prog, 'u_lut'),
      lutSize: gl.getUniformLocation(prog, 'u_lutSize'),
      warmth: gl.getUniformLocation(prog, 'u_warmth'),
      contrast: gl.getUniformLocation(prog, 'u_contrast'),
      matte: gl.getUniformLocation(prog, 'u_matte'),
      sat: gl.getUniformLocation(prog, 'u_sat'),
      useLut: gl.getUniformLocation(prog, 'u_useLut')
    };

    gl.uniform1i(locs.img, 0);
    gl.uniform1i(locs.lut, 1);

    function uploadLUT(lut) {
      var strip = buildLUTStripRGBA(lut);
      gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1);
      gl.activeTexture(gl.TEXTURE1);
      gl.bindTexture(gl.TEXTURE_2D, lutTex);
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, strip.width, strip.height, 0, gl.RGBA, gl.UNSIGNED_BYTE, strip.data);
      gl.uniform1f(locs.lutSize, lut.size);
    }

    function render(source, width, height, mode, tweaks, targetCanvas) {
      if (glCanvas.width !== width || glCanvas.height !== height) {
        glCanvas.width = width;
        glCanvas.height = height;
      }
      gl.viewport(0, 0, width, height);
      gl.useProgram(prog);

      gl.activeTexture(gl.TEXTURE0);
      gl.bindTexture(gl.TEXTURE_2D, imgTex);
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, source);

      gl.uniform1f(locs.useLut, (mode === 'lut') ? 1.0 : 0.0);
      gl.uniform1f(locs.warmth, tweaks.warmth / 255);
      gl.uniform1f(locs.contrast, tweaks.contrast);
      gl.uniform1f(locs.matte, tweaks.matte / 255);
      gl.uniform1f(locs.sat, tweaks.saturation);

      gl.drawArrays(gl.TRIANGLES, 0, 6);

      if (targetCanvas) {
        targetCanvas.width = width;
        targetCanvas.height = height;
        var tCtx = targetCanvas.getContext('2d');
        tCtx.drawImage(glCanvas, 0, 0);
      }
      return glCanvas;
    }

    return {
      uploadLUT: uploadLUT,
      render: render,
      canvas: glCanvas
    };
  }

  /* ========================================================================
   * 5. APPLICATION STATE & DOM REFERENCES
   * ======================================================================== */
  var state = {
    lut: buildSpecLUT(SPEC_LUT_SIZE),
    param1D: buildParametric1D(),
    webgl: null,
    activeBackend: 'none',
    sourceImage: null,
    origWidth: 0,
    origHeight: 0,
    procWidth: 0,
    procHeight: 0,
    hasResult: false,
    stream: null,
    facingMode: 'environment',
    liveTimer: null,
    chunkTimer: null,
    viewMode: 'split',
    lastObjectURL: null
  };

  var el = {
    badge: document.getElementById('engine-badge'),
    banner: document.getElementById('status-banner'),
    diagCaps: document.getElementById('diag-caps'),
    tabUpload: document.getElementById('tab-upload'),
    tabCamera: document.getElementById('tab-camera'),
    panelUpload: document.getElementById('panel-upload'),
    panelCamera: document.getElementById('panel-camera'),
    fileInput: document.getElementById('file-input'),
    captureInput: document.getElementById('capture-input'),
    btnSample: document.getElementById('btn-sample'),
    cubeInput: document.getElementById('cube-input'),
    lutLabel: document.getElementById('lut-source-label'),
    video: document.getElementById('camera-video'),
    camCanvas: document.getElementById('camera-preview-canvas'),
    camPlaceholder: document.getElementById('camera-placeholder'),
    btnStartCam: document.getElementById('btn-start-cam'),
    btnStopCam: document.getElementById('btn-stop-cam'),
    btnCaptureCam: document.getElementById('btn-capture-cam'),
    btnSwitchCam: document.getElementById('btn-switch-cam'),
    chkLiveFilter: document.getElementById('chk-live-filter'),
    selectMode: document.getElementById('select-mode'),
    selectEngine: document.getElementById('select-engine'),
    selectMaxDim: document.getElementById('select-max-dim'),
    tweakWarmth: document.getElementById('tweak-warmth'),
    tweakContrast: document.getElementById('tweak-contrast'),
    tweakMatte: document.getElementById('tweak-matte'),
    tweakSat: document.getElementById('tweak-saturation'),
    valWarmth: document.getElementById('val-warmth'),
    valContrast: document.getElementById('val-contrast'),
    valMatte: document.getElementById('val-matte'),
    valSat: document.getElementById('val-saturation'),
    btnResetTweaks: document.getElementById('btn-reset-tweaks'),
    btnApply: document.getElementById('btn-apply'),
    procMeta: document.getElementById('proc-meta'),
    emptyState: document.getElementById('empty-state'),
    compareSplit: document.getElementById('compare-split'),
    compareSide: document.getElementById('compare-side'),
    splitBeforeWrap: document.getElementById('split-before-wrap'),
    splitDivider: document.getElementById('split-divider'),
    splitRange: document.getElementById('split-range'),
    canvasBefore: document.getElementById('canvas-before'),
    canvasAfter: document.getElementById('canvas-after'),
    canvasSideBefore: document.getElementById('canvas-side-before'),
    canvasSideAfter: document.getElementById('canvas-side-after'),
    viewSplit: document.getElementById('view-split'),
    viewSide: document.getElementById('view-side'),
    viewAfter: document.getElementById('view-after'),
    outputBar: document.getElementById('output-bar'),
    btnDownloadJpg: document.getElementById('btn-download-jpg'),
    btnDownloadPng: document.getElementById('btn-download-png'),
    btnDownloadFull: document.getElementById('btn-download-full'),
    downloadFallback: document.getElementById('download-fallback'),
    downloadFallbackImg: document.getElementById('download-fallback-img'),
    progressWrap: document.getElementById('progress-wrap'),
    progressFill: document.getElementById('progress-fill'),
    progressText: document.getElementById('progress-text'),
    progressRole: document.getElementById('progress-bar-role')
  };

  /* Helper for older IE/Android event binding */
  function on(node, evt, fn) {
    if (!node) { return; }
    if (node.addEventListener) {
      node.addEventListener(evt, fn, false);
    } else if (node.attachEvent) {
      node.attachEvent('on' + evt, fn);
    }
  }

  function showNotice(msg, kind) {
    el.banner.className = 'notice notice-' + (kind || 'info');
    el.banner.textContent = msg;
    el.banner.hidden = false;
  }

  function clearNotice() {
    el.banner.hidden = true;
    el.banner.textContent = '';
  }

  function getTweaks() {
    return {
      warmth: parseFloat(el.tweakWarmth.value) || 0,
      contrast: parseFloat(el.tweakContrast.value) || 1,
      matte: parseFloat(el.tweakMatte.value) || 0,
      saturation: parseFloat(el.tweakSat.value) || 1
    };
  }

  function updateTweakOutputs() {
    el.valWarmth.textContent = el.tweakWarmth.value;
    el.valContrast.textContent = parseFloat(el.tweakContrast.value).toFixed(2);
    el.valMatte.textContent = el.tweakMatte.value;
    el.valSat.textContent = parseFloat(el.tweakSat.value).toFixed(2);
  }

  /* ========================================================================
   * 6. INIT BACKEND
   * ======================================================================== */
  function initBackends() {
    if (CAPS.webgl2 && CAPS.typedArray) {
      state.webgl = createWebGL2Processor();
    }
    if (!state.webgl && CAPS.webgl) {
      state.webgl = createWebGLProcessor();
    }
    if (state.webgl) {
      state.webgl.uploadLUT(state.lut);
    }

    if (state.webgl) {
      state.activeBackend = 'webgl';
      el.badge.textContent = state.webgl.isWebGL2 ? 'Ready: WebGL 2 (TEXTURE_3D GPU)' : 'Ready: WebGL 1 (GPU)';
    } else if (CAPS.canvas2d && CAPS.imageData) {
      state.activeBackend = 'canvas2d';
      el.badge.textContent = 'Ready: Canvas 2D (CPU)';
    } else {
      state.activeBackend = 'none';
      el.badge.textContent = 'Limited: No Canvas/WebGL';
      showNotice('Your browser does not support Canvas 2D or WebGL pixel processing. You can still capture or select photos using your device controls.', 'warn');
    }

    var capsList = [];
    capsList.push('WebGL: ' + (state.webgl ? 'Yes (no WebGPU needed)' : ('No' + (lastWebGLError ? ' [' + lastWebGLError + ']' : ''))));
    capsList.push('Canvas 2D: ' + (CAPS.canvas2d ? 'Yes' : 'No'));
    capsList.push('Camera API: ' + (CAPS.mediaDevices ? 'Modern' : (CAPS.legacyGUM ? 'Legacy' : 'File fallback')));
    capsList.push('ImageCapture: ' + (typeof window.ImageCapture === 'function' ? 'Yes' : 'No'));
    capsList.push('Blob/Download: ' + (CAPS.blob && CAPS.downloadAttr ? 'Native' : 'DataURL/Manual'));
    el.diagCaps.textContent = capsList.join(' | ');
  }

  /* ========================================================================
   * 7. IMAGE LOADING & SAFE DOWNSCALING
   * ======================================================================== */
  function computeScaledDims(w, h, maxDim) {
    if (!maxDim || maxDim <= 0) { return { w: w, h: h }; }
    var largest = (w > h) ? w : h;
    if (largest <= maxDim) { return { w: w, h: h }; }
    var ratio = maxDim / largest;
    return {
      w: Math.max(1, Math.round(w * ratio)),
      h: Math.max(1, Math.round(h * ratio))
    };
  }

  function releaseCanvas(canvas) {
    if (canvas) {
      canvas.width = 0;
      canvas.height = 0;
    }
  }

  function setLoadedSource(img, w, h) {
    clearNotice();
    state.sourceImage = img;
    state.origWidth = w;
    state.origHeight = h;
    el.btnApply.disabled = (state.activeBackend === 'none');
    el.emptyState.hidden = true;
    el.downloadFallback.hidden = true;
    applyFilter();
  }

  function handleFileSelected(file) {
    if (!file) { return; }
    if (!file.type || file.type.indexOf('image/') !== 0) {
      showNotice('Please choose a valid image file (JPEG, PNG, or WebP).', 'error');
      return;
    }

    clearNotice();
    var img = new Image();
    img.onload = function () {
      var w = img.naturalWidth || img.width;
      var h = img.naturalHeight || img.height;
      setLoadedSource(img, w, h);
    };
    img.onerror = function () {
      showNotice('Could not decode the selected image. Try a JPEG or PNG file.', 'error');
    };

    if (CAPS.objectURL) {
      if (state.lastObjectURL) {
        try { CAPS.urlObj.revokeObjectURL(state.lastObjectURL); } catch (e) {}
      }
      state.lastObjectURL = CAPS.urlObj.createObjectURL(file);
      img.src = state.lastObjectURL;
    } else if (CAPS.fileReader) {
      var reader = new FileReader();
      reader.onload = function (evt) {
        img.src = evt.target.result;
      };
      reader.onerror = function () {
        showNotice('Failed to read the image file.', 'error');
      };
      reader.readAsDataURL(file);
    } else {
      showNotice('Your browser does not support FileReader or Blob URLs.', 'error');
    }
  }

  /* Built-in offline test chart (color patches + gradient + grayscale ramp) */
  function loadTestChart() {
    if (!CAPS.canvas2d) {
      showNotice('Canvas 2D is required to generate the built-in test chart.', 'warn');
      return;
    }
    var w = 640, h = 420;
    var c = document.createElement('canvas');
    c.width = w;
    c.height = h;
    var ctx = c.getContext('2d');

    /* RGB horizontal gradient background */
    var grad = ctx.createLinearGradient(0, 0, w, 0);
    grad.addColorStop(0, '#000000');
    grad.addColorStop(0.25, '#404040');
    grad.addColorStop(0.5, '#808080');
    grad.addColorStop(0.75, '#c0c0c0');
    grad.addColorStop(1, '#ffffff');
    ctx.fillStyle = grad;
    ctx.fillRect(0, 0, w, h);

    /* Classic color patch row */
    var patches = ['#d62828', '#f77f00', '#fcbf49', '#2a9d8f', '#264653', '#1d3557', '#6a4c93', '#e07a5f'];
    var pw = w / patches.length;
    var i;
    for (i = 0; i < patches.length; i++) {
      ctx.fillStyle = patches[i];
      ctx.fillRect(i * pw, 40, pw, 120);
    }

    /* Skin/warm tones + sky blues row */
    var tones = ['#f4d5c3', '#e2b49a', '#c68d6c', '#8d5524', '#87ceeb', '#4a90e2', '#1e3f66', '#0b1d36'];
    for (i = 0; i < tones.length; i++) {
      ctx.fillStyle = tones[i];
      ctx.fillRect(i * pw, 180, pw, 120);
    }

    /* Black/white/blue probe strip at bottom */
    var probes = ['#000000', '#000055', '#0000aa', '#0000ff', '#ff0000', '#00ff00', '#ffff00', '#ffffff'];
    for (i = 0; i < probes.length; i++) {
      ctx.fillStyle = probes[i];
      ctx.fillRect(i * pw, 320, pw, 80);
    }

    var img = new Image();
    img.onload = function () {
      releaseCanvas(c);
      setLoadedSource(img, w, h);
    };
    img.src = c.toDataURL('image/png');
  }

  /* ========================================================================
   * 8. FILTER PROCESSING ENGINE (WebGL + Chunked Canvas 2D)
   * ======================================================================== */
  function stopChunkJob() {
    if (state.chunkTimer) {
      window.clearTimeout(state.chunkTimer);
      state.chunkTimer = null;
    }
    el.progressWrap.hidden = true;
  }

  function processCanvas2DChunked(srcCanvas, dstCanvas, mode, tweaks, onDone) {
    stopChunkJob();
    var w = srcCanvas.width;
    var h = srcCanvas.height;
    dstCanvas.width = w;
    dstCanvas.height = h;

    var sCtx = srcCanvas.getContext('2d');
    var dCtx = dstCanvas.getContext('2d');
    var srcData = sCtx.getImageData(0, 0, w, h);
    var dstData = dCtx.createImageData(w, h);
    var s = srcData.data;
    var d = dstData.data;

    var lut = state.lut;
    var p1d = state.param1D;
    var useLut = (mode === 'lut');
    var rowsPerChunk = Math.max(8, Math.floor(80000 / Math.max(1, w)));
    var y = 0;
    var startTime = new Date().getTime();
    var tmp = [0, 0, 0];
    var tw = [0, 0, 0];

    el.progressWrap.hidden = false;

    function step() {
      var yEnd = Math.min(h, y + rowsPerChunk);
      var row, col, idx, r, g, b;

      for (row = y; row < yEnd; row++) {
        idx = row * w * 4;
        for (col = 0; col < w; col++) {
          r = clamp(s[idx] + tweaks.warmth, 0, 255);
          g = s[idx + 1];
          b = clamp(s[idx + 2] - tweaks.warmth, 0, 255);

          if (useLut) {
            sampleLUTTrilinear(lut, r, g, b, tmp);
          } else {
            var ri = Math.round(r);
            var gi = Math.round(g);
            var bi = Math.round(b);
            tmp[0] = p1d.r[ri];
            tmp[1] = clamp(p1d.g[gi] - 0.04 * (ri - 127.5), 0, 255);
            tmp[2] = clamp(p1d.b[bi] + 0.03 * (ri - 127.5), 30, 200);
          }

          applyTweaksToPixel(tmp[0], tmp[1], tmp[2], tweaks, tw);

          d[idx] = Math.round(tw[0]);
          d[idx + 1] = Math.round(tw[1]);
          d[idx + 2] = Math.round(tw[2]);
          d[idx + 3] = 255;
          idx += 4;
        }
      }

      y = yEnd;
      var pct = Math.round((y / h) * 100);
      el.progressFill.style.width = pct + '%';
      el.progressRole.setAttribute('aria-valuenow', String(pct));
      el.progressText.textContent = 'Processing ' + pct + '% (Canvas 2D CPU)...';

      if (y < h) {
        state.chunkTimer = window.setTimeout(step, 0);
      } else {
        dCtx.putImageData(dstData, 0, 0);
        el.progressWrap.hidden = true;
        state.chunkTimer = null;
        var elapsed = new Date().getTime() - startTime;
        if (onDone) { onDone(elapsed); }
      }
    }

    step();
  }

  function syncSideCanvases() {
    var w = el.canvasBefore.width;
    var h = el.canvasBefore.height;
    el.canvasSideBefore.width = w;
    el.canvasSideBefore.height = h;
    el.canvasSideAfter.width = w;
    el.canvasSideAfter.height = h;
    el.canvasSideBefore.getContext('2d').drawImage(el.canvasBefore, 0, 0);
    el.canvasSideAfter.getContext('2d').drawImage(el.canvasAfter, 0, 0);
  }

  function updateViewModeUI() {
    if (!state.hasResult) { return; }
    el.viewSplit.className = 'btn btn-small ' + (state.viewMode === 'split' ? 'btn-secondary is-active' : 'btn-ghost');
    el.viewSide.className = 'btn btn-small ' + (state.viewMode === 'side' ? 'btn-secondary is-active' : 'btn-ghost');
    el.viewAfter.className = 'btn btn-small ' + (state.viewMode === 'after' ? 'btn-secondary is-active' : 'btn-ghost');

    el.viewSplit.setAttribute('aria-pressed', state.viewMode === 'split' ? 'true' : 'false');
    el.viewSide.setAttribute('aria-pressed', state.viewMode === 'side' ? 'true' : 'false');
    el.viewAfter.setAttribute('aria-pressed', state.viewMode === 'after' ? 'true' : 'false');

    if (state.viewMode === 'side') {
      el.compareSplit.hidden = true;
      el.compareSide.hidden = false;
      syncSideCanvases();
    } else {
      el.compareSide.hidden = true;
      el.compareSplit.hidden = false;
      var pct = (state.viewMode === 'after') ? 0 : parseInt(el.splitRange.value, 10);
      applySplitPosition(pct);
      el.splitDivider.style.display = (state.viewMode === 'after') ? 'none' : 'block';
    }
  }

  function applySplitPosition(pct) {
    pct = clamp(pct, 0, 100);
    el.splitBeforeWrap.style.width = pct + '%';
    el.splitDivider.style.left = pct + '%';
    /* Keep inner before canvas matched to full outer frame width */
    var outerW = el.canvasAfter.clientWidth || el.canvasAfter.offsetWidth;
    if (outerW > 0) {
      el.canvasBefore.style.width = outerW + 'px';
    }
  }

  function chooseEngine() {
    var pref = el.selectEngine.value;
    if (pref === 'webgl' && state.webgl) { return 'webgl'; }
    if (pref === 'canvas2d' && CAPS.canvas2d && CAPS.imageData) { return 'canvas2d'; }
    if (state.webgl) { return 'webgl'; }
    if (CAPS.canvas2d && CAPS.imageData) { return 'canvas2d'; }
    return 'none';
  }

  function applyFilter() {
    if (!state.sourceImage) { return; }
    var engine = chooseEngine();
    if (engine === 'none') {
      showNotice('No Canvas 2D or WebGL context available on this device.', 'error');
      return;
    }

    var maxDim = parseInt(el.selectMaxDim.value, 10);
    var dims = computeScaledDims(state.origWidth, state.origHeight, maxDim);
    state.procWidth = dims.w;
    state.procHeight = dims.h;

    var mode = el.selectMode.value;
    var tweaks = getTweaks();

    el.canvasBefore.width = dims.w;
    el.canvasBefore.height = dims.h;
    var bCtx = el.canvasBefore.getContext('2d');
    bCtx.drawImage(state.sourceImage, 0, 0, dims.w, dims.h);

    function finish(elapsedMs, usedEngine) {
      state.hasResult = true;
      el.outputBar.hidden = false;
      updateViewModeUI();
      var scaledNote = (dims.w < state.origWidth) ?
        ' (scaled from ' + state.origWidth + '\u00d7' + state.origHeight + ')' : '';
      el.procMeta.textContent = dims.w + '\u00d7' + dims.h + scaledNote +
        ' | ' + (mode === 'lut' ? '3D LUT' : 'Parametric') +
        ' | ' + usedEngine + ' | ' + elapsedMs + ' ms';
      if (usedEngine === 'WebGL GPU') {
        applySplitPosition(state.viewMode === 'after' ? 0 : parseInt(el.splitRange.value, 10));
      }
    }

    if (engine === 'webgl') {
      var t0 = new Date().getTime();
      try {
        state.webgl.render(el.canvasBefore, dims.w, dims.h, mode, tweaks, el.canvasAfter);
        finish(new Date().getTime() - t0, 'WebGL GPU');
        return;
      } catch (err) {
        /* Gracefully fall back to Canvas 2D */
        if (!(CAPS.canvas2d && CAPS.imageData)) {
          showNotice('WebGL failed and Canvas 2D is unavailable.', 'error');
          return;
        }
      }
    }

    processCanvas2DChunked(el.canvasBefore, el.canvasAfter, mode, tweaks, function (elapsed) {
      finish(elapsed, 'Canvas 2D CPU');
    });
  }

  /* ========================================================================
   * 9. CAMERA MODULE (Modern + Legacy Prefixes + Live Filtered Preview)
   * ======================================================================== */
  function stopCamera() {
    if (state.liveTimer) {
      if (CAPS.raf && window.cancelAnimationFrame) {
        window.cancelAnimationFrame(state.liveTimer);
      } else {
        window.clearTimeout(state.liveTimer);
      }
      state.liveTimer = null;
    }
    if (state.stream) {
      var tracks = state.stream.getTracks ? state.stream.getTracks() : [];
      var i;
      for (i = 0; i < tracks.length; i++) {
        if (tracks[i].stop) { tracks[i].stop(); }
      }
      if (state.stream.stop) {
        try { state.stream.stop(); } catch (e) {}
      }
      state.stream = null;
    }
    el.video.srcObject = null;
    el.video.style.display = 'none';
    el.camCanvas.style.display = 'none';
    el.camPlaceholder.style.display = 'block';
    el.btnStartCam.disabled = false;
    el.btnStopCam.disabled = true;
    el.btnCaptureCam.disabled = true;
    el.btnSwitchCam.hidden = true;
  }

  function startLiveLoop() {
    function tick() {
      if (!state.stream) { return; }
      var vw = el.video.videoWidth;
      var vh = el.video.videoHeight;
      if (vw > 0 && vh > 0) {
        var useFilter = el.chkLiveFilter.checked && state.activeBackend !== 'none';
        if (useFilter && state.webgl) {
          var scaled = computeScaledDims(vw, vh, 960);
          el.video.style.display = 'none';
          el.camCanvas.style.display = 'block';
          state.webgl.render(el.video, scaled.w, scaled.h, el.selectMode.value, getTweaks(), el.camCanvas);
        } else if (useFilter && CAPS.canvas2d) {
          var cScaled = computeScaledDims(vw, vh, 360);
          el.video.style.display = 'none';
          el.camCanvas.style.display = 'block';
          el.camCanvas.width = cScaled.w;
          el.camCanvas.height = cScaled.h;
          var ctx = el.camCanvas.getContext('2d');
          ctx.drawImage(el.video, 0, 0, cScaled.w, cScaled.h);
          var imgData = ctx.getImageData(0, 0, cScaled.w, cScaled.h);
          var d = imgData.data;
          var p1d = state.param1D;
          for (var i = 0; i < d.length; i += 4) {
            var ri = d[i];
            d[i] = p1d.r[ri];
            d[i + 1] = clamp(p1d.g[d[i + 1]] - 0.04 * (ri - 127.5), 0, 255);
            d[i + 2] = clamp(p1d.b[d[i + 2]] + 0.03 * (ri - 127.5), 30, 200);
          }
          ctx.putImageData(imgData, 0, 0);
        } else {
          el.camCanvas.style.display = 'none';
          el.video.style.display = 'block';
        }
      }
      if (CAPS.raf) {
        state.liveTimer = window.requestAnimationFrame(tick);
      } else {
        state.liveTimer = window.setTimeout(tick, 66);
      }
    }
    tick();
  }

  function onCameraSuccess(stream) {
    state.stream = stream;
    if ('srcObject' in el.video) {
      el.video.srcObject = stream;
    } else if (CAPS.objectURL) {
      el.video.src = CAPS.urlObj.createObjectURL(stream);
    }
    el.video.play();
    el.camPlaceholder.style.display = 'none';
    el.btnStartCam.disabled = true;
    el.btnStopCam.disabled = false;
    el.btnCaptureCam.disabled = false;
    el.btnSwitchCam.hidden = false;
    el.video.onloadedmetadata = function () {
      if (el.video.videoWidth && el.video.videoHeight) {
        var extra = (typeof window.ImageCapture === 'function') ?
          ' | Capture Frame uses full sensor photo via ImageCapture.' :
          ' | For full 12MP–50MP sensor resolution, use "Take Photo" under Upload Photo.';
        showNotice('Live stream: ' + el.video.videoWidth + '×' + el.video.videoHeight + extra, 'info');
      }
    };
    clearNotice();
    startLiveLoop();
  }

  function onCameraError(err) {
    var msg = 'Camera unavailable. Use the "Take Photo" button under Upload Photo as a fallback.';
    if (err && (err.name === 'NotAllowedError' || err.name === 'PermissionDeniedError')) {
      msg = 'Camera permission denied. Allow camera access in browser settings or use "Take Photo".';
    } else if (err && err.name === 'NotFoundError') {
      msg = 'No camera device found. Use "Choose Image" to upload a photo instead.';
    }
    showNotice(msg, 'warn');
  }

  function startCamera() {
    stopCamera();
    var constraintAttempts = [
      { video: { facingMode: state.facingMode, width: { ideal: 4080 }, height: { ideal: 3060 } }, audio: false },
      { video: { facingMode: state.facingMode, width: { ideal: 3840 }, height: { ideal: 2160 } }, audio: false },
      { video: { facingMode: state.facingMode, width: { ideal: 1920 }, height: { ideal: 1080 } }, audio: false },
      { video: { facingMode: state.facingMode }, audio: false }
    ];

    function tryNext(idx) {
      if (idx >= constraintAttempts.length) {
        onCameraError(null);
        return;
      }
      navigator.mediaDevices.getUserMedia(constraintAttempts[idx])
        .then(onCameraSuccess, function (err) {
          if (err && (err.name === 'NotAllowedError' || err.name === 'PermissionDeniedError' || err.name === 'NotFoundError')) {
            onCameraError(err);
            return;
          }
          tryNext(idx + 1);
        });
    }

    if (CAPS.mediaDevices) {
      tryNext(0);
    } else if (CAPS.legacyGUM && CAPS.legacyGUMFn) {
      try {
        CAPS.legacyGUMFn.call(navigator, { video: true, audio: false }, onCameraSuccess, onCameraError);
      } catch (e) {
        onCameraError(e);
      }
    } else {
      onCameraError(null);
    }
  }

  function captureVideoFallback() {
    if (!state.stream || !el.video.videoWidth) { return; }
    var vw = el.video.videoWidth;
    var vh = el.video.videoHeight;
    var snap = document.createElement('canvas');
    snap.width = vw;
    snap.height = vh;
    snap.getContext('2d').drawImage(el.video, 0, 0, vw, vh);

    var img = new Image();
    img.onload = function () {
      releaseCanvas(snap);
      setLoadedSource(img, vw, vh);
      showNotice('Frame captured at stream resolution (' + vw + '×' + vh + '). For full sensor resolution, use "Take Photo".', 'info');
    };
    img.src = snap.toDataURL('image/png');
  }

  function captureCameraFrame() {
    if (!state.stream) { return; }
    var tracks = state.stream.getVideoTracks ? state.stream.getVideoTracks() : [];
    if (tracks.length > 0 && typeof window.ImageCapture === 'function') {
      try {
        var ic = new window.ImageCapture(tracks[0]);
        if (typeof ic.takePhoto === 'function') {
          ic.takePhoto().then(function (blob) {
            handleFileSelected(blob);
          }, function () {
            captureVideoFallback();
          });
          return;
        }
      } catch (e) {
        /* Fall back to video frame capture */
      }
    }
    captureVideoFallback();
  }

  /* ========================================================================
   * 10. DOWNLOAD MODULE (toBlob + objectURL -> toDataURL -> manual fallback)
   * ======================================================================== */
  function triggerDownload(canvas, mime, ext, fileName) {
    var quality = (mime === 'image/jpeg') ? 0.92 : undefined;

    function fallbackManual(dataUrl) {
      el.downloadFallbackImg.src = dataUrl;
      el.downloadFallback.hidden = false;
      showNotice('Automatic download is unavailable in this browser. Long-press or right-click the image below to save.', 'warn');
    }

    if (canvas.toBlob && CAPS.objectURL && CAPS.downloadAttr) {
      canvas.toBlob(function (blob) {
        if (!blob) {
          fallbackManual(canvas.toDataURL(mime, quality));
          return;
        }
        var url = CAPS.urlObj.createObjectURL(blob);
        var a = document.createElement('a');
        a.href = url;
        a.download = fileName + '.' + ext;
        document.body.appendChild(a);
        a.click();
        document.body.removeChild(a);
        window.setTimeout(function () {
          try { CAPS.urlObj.revokeObjectURL(url); } catch (e) {}
        }, 1500);
      }, mime, quality);
    } else if (canvas.toDataURL) {
      var dataUrl = canvas.toDataURL(mime, quality);
      if (CAPS.downloadAttr) {
        var link = document.createElement('a');
        link.href = dataUrl;
        link.download = fileName + '.' + ext;
        document.body.appendChild(link);
        link.click();
        document.body.removeChild(link);
      } else {
        fallbackManual(dataUrl);
      }
    } else {
      showNotice('Your browser does not support exporting canvas images.', 'error');
    }
  }

  function exportFullResolution() {
    if (!state.sourceImage) { return; }
    var w = state.origWidth;
    var h = state.origHeight;
    var mode = el.selectMode.value;
    var tweaks = getTweaks();
    var tmpIn = document.createElement('canvas');
    var tmpOut = document.createElement('canvas');
    tmpIn.width = w;
    tmpIn.height = h;
    tmpIn.getContext('2d').drawImage(state.sourceImage, 0, 0, w, h);

    if (chooseEngine() === 'webgl' && state.webgl) {
      try {
        state.webgl.render(tmpIn, w, h, mode, tweaks, tmpOut);
        triggerDownload(tmpOut, 'image/jpeg', 'jpg', 'warm-matte-film-full');
        releaseCanvas(tmpIn);
        releaseCanvas(tmpOut);
        return;
      } catch (e) {
        /* Fallback to Canvas 2D chunked */
      }
    }

    processCanvas2DChunked(tmpIn, tmpOut, mode, tweaks, function () {
      triggerDownload(tmpOut, 'image/jpeg', 'jpg', 'warm-matte-film-full');
      releaseCanvas(tmpIn);
      releaseCanvas(tmpOut);
    });
  }

  /* ========================================================================
   * 11. UI EVENT WIRING
   * ======================================================================== */
  function switchTab(tab) {
    var isCam = (tab === 'camera');
    el.tabUpload.className = 'tab-btn' + (isCam ? '' : ' is-active');
    el.tabCamera.className = 'tab-btn' + (isCam ? ' is-active' : '');
    el.tabUpload.setAttribute('aria-selected', isCam ? 'false' : 'true');
    el.tabCamera.setAttribute('aria-selected', isCam ? 'true' : 'false');
    el.panelUpload.hidden = isCam;
    el.panelCamera.hidden = !isCam;
    if (!isCam) { stopCamera(); }
  }

  on(el.tabUpload, 'click', function () { switchTab('upload'); });
  on(el.tabCamera, 'click', function () { switchTab('camera'); });

  on(el.fileInput, 'change', function () {
    if (el.fileInput.files && el.fileInput.files[0]) {
      handleFileSelected(el.fileInput.files[0]);
    }
  });
  on(el.captureInput, 'change', function () {
    if (el.captureInput.files && el.captureInput.files[0]) {
      handleFileSelected(el.captureInput.files[0]);
    }
  });
  on(el.btnSample, 'click', loadTestChart);

  on(el.cubeInput, 'change', function () {
    if (!el.cubeInput.files || !el.cubeInput.files[0]) { return; }
    var file = el.cubeInput.files[0];
    if (!CAPS.fileReader) {
      showNotice('FileReader is required to load external .cube files.', 'warn');
      return;
    }
    var reader = new FileReader();
    reader.onload = function (evt) {
      var parsed = parseCubeFile(evt.target.result, file.name);
      if (parsed.error) {
        showNotice(parsed.error, 'error');
        return;
      }
      state.lut = parsed;
      el.lutLabel.textContent = parsed.label;
      if (state.webgl) {
        state.webgl.uploadLUT(state.lut);
      }
      showNotice('Loaded custom LUT: ' + parsed.label, 'info');
      if (state.sourceImage) { applyFilter(); }
    };
    reader.readAsText(file);
  });

  on(el.btnStartCam, 'click', startCamera);
  on(el.btnStopCam, 'click', stopCamera);
  on(el.btnCaptureCam, 'click', captureCameraFrame);
  on(el.btnSwitchCam, 'click', function () {
    state.facingMode = (state.facingMode === 'environment') ? 'user' : 'environment';
    startCamera();
  });

  on(el.btnApply, 'click', applyFilter);
  on(el.selectMode, 'change', function () { if (state.sourceImage) { applyFilter(); } });
  on(el.selectEngine, 'change', function () { if (state.sourceImage) { applyFilter(); } });
  on(el.selectMaxDim, 'change', function () { if (state.sourceImage) { applyFilter(); } });

  on(el.tweakWarmth, 'input', updateTweakOutputs);
  on(el.tweakContrast, 'input', updateTweakOutputs);
  on(el.tweakMatte, 'input', updateTweakOutputs);
  on(el.tweakSat, 'input', updateTweakOutputs);

  on(el.tweakWarmth, 'change', function () { updateTweakOutputs(); if (state.sourceImage) { applyFilter(); } });
  on(el.tweakContrast, 'change', function () { updateTweakOutputs(); if (state.sourceImage) { applyFilter(); } });
  on(el.tweakMatte, 'change', function () { updateTweakOutputs(); if (state.sourceImage) { applyFilter(); } });
  on(el.tweakSat, 'change', function () { updateTweakOutputs(); if (state.sourceImage) { applyFilter(); } });

  on(el.btnResetTweaks, 'click', function () {
    el.tweakWarmth.value = '0';
    el.tweakContrast.value = '1';
    el.tweakMatte.value = '0';
    el.tweakSat.value = '1';
    updateTweakOutputs();
    if (state.sourceImage) { applyFilter(); }
  });

  on(el.splitRange, 'input', function () {
    if (state.viewMode === 'split') {
      applySplitPosition(parseInt(el.splitRange.value, 10));
    }
  });
  on(el.splitRange, 'change', function () {
    if (state.viewMode === 'split') {
      applySplitPosition(parseInt(el.splitRange.value, 10));
    }
  });

  on(el.viewSplit, 'click', function () { state.viewMode = 'split'; updateViewModeUI(); });
  on(el.viewSide, 'click', function () { state.viewMode = 'side'; updateViewModeUI(); });
  on(el.viewAfter, 'click', function () { state.viewMode = 'after'; updateViewModeUI(); });

  on(el.btnDownloadJpg, 'click', function () {
    if (state.hasResult) { triggerDownload(el.canvasAfter, 'image/jpeg', 'jpg', 'warm-matte-film'); }
  });
  on(el.btnDownloadPng, 'click', function () {
    if (state.hasResult) { triggerDownload(el.canvasAfter, 'image/png', 'png', 'warm-matte-film'); }
  });
  on(el.btnDownloadFull, 'click', exportFullResolution);

  on(window, 'resize', function () {
    if (state.hasResult && state.viewMode === 'split') {
      applySplitPosition(parseInt(el.splitRange.value, 10));
    }
  });

  updateTweakOutputs();
  initBackends();
})(window, document);
