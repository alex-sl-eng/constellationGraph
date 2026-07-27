/**
 * WebGL 2 renderer: three instanced batches (links, arrows, nodes) drawn in three draw calls.
 *
 * Instance data is staged in Float32Arrays owned by the renderer, so the frame builder writes
 * straight into the buffer that gets uploaded — no intermediate objects, one `bufferSubData` per
 * batch per frame, and uploads are skipped entirely when nothing is dirty.
 */

const NODE_STRIDE = 7; // x, y, radius, rgba
const LINK_STRIDE = 9; // ax, ay, bx, by, width, rgba
const ARROW_STRIDE = 10; // x, y, dx, dy, targetRadius, size, rgba

const COMMON = `
uniform vec2 uViewport;
uniform vec2 uTranslate;
uniform float uScale;
uniform vec2 uRadiusClamp;

vec2 toScreen(vec2 world) { return world * uScale + uTranslate; }
vec4 toClip(vec2 screen) {
  return vec4((screen.x / uViewport.x) * 2.0 - 1.0, 1.0 - (screen.y / uViewport.y) * 2.0, 0.0, 1.0);
}
`;

const NODE_VS = `#version 300 es
precision highp float;
layout(location=0) in vec2 aCorner;
layout(location=1) in vec2 aPos;
layout(location=2) in float aRadius;
layout(location=3) in vec4 aColor;
${COMMON}
out vec2 vLocal;
out float vRadius;
out vec4 vColor;
void main() {
  float r = clamp(aRadius * uScale, uRadiusClamp.x, uRadiusClamp.y);
  vLocal = aCorner * (r + 1.0);
  vRadius = r;
  vColor = aColor;
  gl_Position = toClip(toScreen(aPos) + vLocal);
}`;

const NODE_FS = `#version 300 es
precision highp float;
in vec2 vLocal;
in float vRadius;
in vec4 vColor;
out vec4 fragColor;
void main() {
  float d = length(vLocal);
  float alpha = 1.0 - smoothstep(vRadius - 1.0, vRadius + 0.5, d);
  if (alpha <= 0.0) discard;
  fragColor = vec4(vColor.rgb, vColor.a * alpha);
}`;

const LINK_VS = `#version 300 es
precision highp float;
layout(location=0) in vec2 aCorner;   // x: 0..1 along the segment, y: -0.5..0.5 across it
layout(location=1) in vec2 aA;
layout(location=2) in vec2 aB;
layout(location=3) in float aWidth;
layout(location=4) in vec4 aColor;
${COMMON}
out vec4 vColor;
void main() {
  vec2 a = toScreen(aA);
  vec2 b = toScreen(aB);
  vec2 dir = b - a;
  float len = max(length(dir), 1e-4);
  vec2 unit = dir / len;
  vec2 normal = vec2(-unit.y, unit.x);
  vec2 p = a + unit * (len * aCorner.x) + normal * (max(aWidth, 0.75) * aCorner.y);
  vColor = aColor;
  gl_Position = toClip(p);
}`;

const FLAT_FS = `#version 300 es
precision highp float;
in vec4 vColor;
out vec4 fragColor;
void main() { fragColor = vColor; }`;

const ARROW_VS = `#version 300 es
precision highp float;
layout(location=0) in vec2 aCorner;   // (0,0) tip, (1,0.5), (1,-0.5)
layout(location=1) in vec2 aPos;
layout(location=2) in vec2 aDir;
layout(location=3) in float aTargetRadius;
layout(location=4) in float aSize;
layout(location=5) in vec4 aColor;
${COMMON}
out vec4 vColor;
void main() {
  float r = clamp(aTargetRadius * uScale, uRadiusClamp.x, uRadiusClamp.y);
  vec2 tip = toScreen(aPos) - aDir * (r + 1.0);
  vec2 normal = vec2(-aDir.y, aDir.x);
  vec2 p = tip - aDir * (aSize * aCorner.x) + normal * (aSize * aCorner.y);
  vColor = aColor;
  gl_Position = toClip(p);
}`;

interface Batch {
  program: WebGLProgram;
  vao: WebGLVertexArrayObject;
  instances: WebGLBuffer;
  data: Float32Array;
  capacity: number;
  stride: number;
  vertices: number;
  uniforms: Uniforms;
}

interface Uniforms {
  viewport: WebGLUniformLocation | null;
  translate: WebGLUniformLocation | null;
  scale: WebGLUniformLocation | null;
  radiusClamp: WebGLUniformLocation | null;
}

export class RendererError extends Error {}

export class Renderer {
  private readonly gl: WebGL2RenderingContext;
  private readonly nodes: Batch;
  private readonly links: Batch;
  private readonly arrows: Batch;
  private nodeCount = 0;
  private linkCount = 0;
  private arrowCount = 0;
  private dirty = true;

  constructor(private readonly canvas: HTMLCanvasElement) {
    const gl = canvas.getContext("webgl2", {
      alpha: true,
      antialias: false,
      depth: false,
      stencil: false,
      powerPreference: "high-performance",
      desynchronized: true,
    });
    if (!gl) throw new RendererError("WebGL 2 is not available in this webview.");
    this.gl = gl;

    gl.disable(gl.DEPTH_TEST);
    gl.enable(gl.BLEND);
    gl.blendFuncSeparate(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA, gl.ONE, gl.ONE_MINUS_SRC_ALPHA);

    const quad = new Float32Array([0, -0.5, 1, -0.5, 1, 0.5, 0, -0.5, 1, 0.5, 0, 0.5]);
    const square = new Float32Array([-1, -1, 1, -1, 1, 1, -1, -1, 1, 1, -1, 1]);
    const triangle = new Float32Array([0, 0, 1, 0.5, 1, -0.5]);

    this.links = this.createBatch(LINK_VS, FLAT_FS, quad, 6, LINK_STRIDE, [
      { size: 2, offset: 0 },
      { size: 2, offset: 2 },
      { size: 1, offset: 4 },
      { size: 4, offset: 5 },
    ]);
    this.arrows = this.createBatch(ARROW_VS, FLAT_FS, triangle, 3, ARROW_STRIDE, [
      { size: 2, offset: 0 },
      { size: 2, offset: 2 },
      { size: 1, offset: 4 },
      { size: 1, offset: 5 },
      { size: 4, offset: 6 },
    ]);
    this.nodes = this.createBatch(NODE_VS, NODE_FS, square, 6, NODE_STRIDE, [
      { size: 2, offset: 0 },
      { size: 1, offset: 2 },
      { size: 4, offset: 3 },
    ]);
  }

  private createBatch(
    vsSource: string,
    fsSource: string,
    geometry: Float32Array,
    vertices: number,
    stride: number,
    attributes: { size: number; offset: number }[],
  ): Batch {
    const gl = this.gl;
    const program = this.compile(vsSource, fsSource);
    const vao = gl.createVertexArray();
    gl.bindVertexArray(vao);

    const geometryBuffer = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, geometryBuffer);
    gl.bufferData(gl.ARRAY_BUFFER, geometry, gl.STATIC_DRAW);
    gl.enableVertexAttribArray(0);
    gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0);

    const instances = gl.createBuffer();
    const capacity = 1024;
    gl.bindBuffer(gl.ARRAY_BUFFER, instances);
    gl.bufferData(gl.ARRAY_BUFFER, capacity * stride * 4, gl.DYNAMIC_DRAW);
    attributes.forEach((attribute, index) => {
      const location = index + 1;
      gl.enableVertexAttribArray(location);
      gl.vertexAttribPointer(
        location,
        attribute.size,
        gl.FLOAT,
        false,
        stride * 4,
        attribute.offset * 4,
      );
      gl.vertexAttribDivisor(location, 1);
    });
    gl.bindVertexArray(null);

    return {
      program,
      vao,
      instances,
      data: new Float32Array(capacity * stride),
      capacity,
      stride,
      vertices,
      uniforms: {
        viewport: gl.getUniformLocation(program, "uViewport"),
        translate: gl.getUniformLocation(program, "uTranslate"),
        scale: gl.getUniformLocation(program, "uScale"),
        radiusClamp: gl.getUniformLocation(program, "uRadiusClamp"),
      },
    };
  }

  private compile(vsSource: string, fsSource: string): WebGLProgram {
    const gl = this.gl;
    const program = gl.createProgram();
    for (const [type, source] of [
      [gl.VERTEX_SHADER, vsSource],
      [gl.FRAGMENT_SHADER, fsSource],
    ] as const) {
      const shader = gl.createShader(type)!;
      gl.shaderSource(shader, source);
      gl.compileShader(shader);
      if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) {
        throw new RendererError(`Shader compile failed: ${gl.getShaderInfoLog(shader)}`);
      }
      gl.attachShader(program, shader);
      gl.deleteShader(shader);
    }
    gl.linkProgram(program);
    if (!gl.getProgramParameter(program, gl.LINK_STATUS)) {
      throw new RendererError(`Program link failed: ${gl.getProgramInfoLog(program)}`);
    }
    return program;
  }

  private ensure(batch: Batch, count: number): Float32Array {
    if (count > batch.capacity) {
      let capacity = batch.capacity;
      while (capacity < count) capacity *= 2;
      batch.capacity = capacity;
      batch.data = new Float32Array(capacity * batch.stride);
      const gl = this.gl;
      gl.bindBuffer(gl.ARRAY_BUFFER, batch.instances);
      gl.bufferData(gl.ARRAY_BUFFER, capacity * batch.stride * 4, gl.DYNAMIC_DRAW);
    }
    return batch.data;
  }

  /** Staging arrays: the frame builder writes instance data directly into these. */
  stageNodes(count: number): Float32Array {
    return this.ensure(this.nodes, count);
  }

  stageLinks(count: number): Float32Array {
    return this.ensure(this.links, count);
  }

  stageArrows(count: number): Float32Array {
    return this.ensure(this.arrows, count);
  }

  commit(nodeCount: number, linkCount: number, arrowCount: number): void {
    this.nodeCount = nodeCount;
    this.linkCount = linkCount;
    this.arrowCount = arrowCount;
    this.dirty = true;
  }

  resize(cssWidth: number, cssHeight: number, dpr: number): void {
    const width = Math.max(1, Math.round(cssWidth * dpr));
    const height = Math.max(1, Math.round(cssHeight * dpr));
    if (this.canvas.width === width && this.canvas.height === height) return;
    this.canvas.width = width;
    this.canvas.height = height;
    this.gl.viewport(0, 0, width, height);
  }

  draw(camera: { scale: number; tx: number; ty: number; width: number; height: number }): void {
    const gl = this.gl;
    gl.clearColor(0, 0, 0, 0);
    gl.clear(gl.COLOR_BUFFER_BIT);

    const upload = this.dirty;
    this.dirty = false;

    this.drawBatch(this.links, this.linkCount, camera, upload);
    this.drawBatch(this.arrows, this.arrowCount, camera, upload);
    this.drawBatch(this.nodes, this.nodeCount, camera, upload);
  }

  private drawBatch(
    batch: Batch,
    count: number,
    camera: { scale: number; tx: number; ty: number; width: number; height: number },
    upload: boolean,
  ): void {
    if (count === 0) return;
    const gl = this.gl;
    gl.useProgram(batch.program);
    gl.bindVertexArray(batch.vao);
    if (upload) {
      gl.bindBuffer(gl.ARRAY_BUFFER, batch.instances);
      gl.bufferSubData(gl.ARRAY_BUFFER, 0, batch.data, 0, count * batch.stride);
    }
    gl.uniform2f(batch.uniforms.viewport, camera.width, camera.height);
    gl.uniform2f(batch.uniforms.translate, camera.tx, camera.ty);
    gl.uniform1f(batch.uniforms.scale, camera.scale);
    gl.uniform2f(batch.uniforms.radiusClamp, 1.2, 90);
    gl.drawArraysInstanced(gl.TRIANGLES, 0, batch.vertices, count);
    gl.bindVertexArray(null);
  }
}

export const STRIDES = { node: NODE_STRIDE, link: LINK_STRIDE, arrow: ARROW_STRIDE };
