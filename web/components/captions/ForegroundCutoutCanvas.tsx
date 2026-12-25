"use client";

import React, { useEffect, useRef } from "react";
import { cn } from "@/lib/utils";

interface ForegroundCutoutCanvasProps {
  videoRef: React.RefObject<HTMLVideoElement | null>;
  maskUrl: string;
  maskStartSec: number;
  showMaskTint?: boolean;
  style?: React.CSSProperties;
  className?: string;
}

const VERT_SRC = `
attribute vec2 a_pos;
varying vec2 v_uv;
void main() {
  v_uv = vec2(a_pos.x * 0.5 + 0.5, 0.5 - a_pos.y * 0.5);
  gl_Position = vec4(a_pos, 0.0, 1.0);
}
`;

const FRAG_SRC = `
precision mediump float;
varying vec2 v_uv;
uniform sampler2D u_video;
uniform sampler2D u_mask;
uniform float u_showTint;

void main() {
  vec4 vid = texture2D(u_video, v_uv);
  float a = texture2D(u_mask, v_uv).r;
  // Clean alpha floor to avoid faint rectangular haze on dark backgrounds
  a = smoothstep(0.06, 0.94, a);
  vec3 col = vid.rgb;
  if (u_showTint > 0.5 && a > 0.08) {
    col = mix(col, vec3(0.13, 0.83, 0.93), 0.30);
  }
  // Premultiplied alpha output for crisp WebGL compositing
  gl_FragColor = vec4(col * a, a);
}
`;

function compileShader(gl: WebGLRenderingContext, type: number, src: string): WebGLShader | null {
  const sh = gl.createShader(type);
  if (!sh) return null;
  gl.shaderSource(sh, src);
  gl.compileShader(sh);
  if (!gl.getShaderParameter(sh, gl.COMPILE_STATUS)) {
    gl.deleteShader(sh);
    return null;
  }
  return sh;
}

/**
 * GPU-accelerated 60fps WebGL Foreground Cutout Layer.
 * Samples the live playing `<video>` and its frame-synced grayscale `mask.mp4` on the GPU,
 * keeping the extracted person/object locked pixel-for-pixel to their exact position throughout
 * the entire video while text, captions, and overlays sit cleanly behind them.
 */
export const ForegroundCutoutCanvas: React.FC<ForegroundCutoutCanvasProps> = ({
  videoRef,
  maskUrl,
  maskStartSec,
  showMaskTint = false,
  style,
  className,
}) => {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const maskVideoRef = useRef<HTMLVideoElement | null>(null);
  const showTintRef = useRef<boolean>(showMaskTint);
  showTintRef.current = showMaskTint;

  // Keep mask <video> locked in exact time/play sync with main <video>
  useEffect(() => {
    const main = videoRef.current;
    const mask = maskVideoRef.current;
    if (!main || !mask) return;

    const syncTime = () => {
      if (mask.readyState < 1) return;
      const target = Math.max(0, main.currentTime - maskStartSec);
      const clamped = Number.isFinite(mask.duration) && mask.duration > 0 ? Math.min(mask.duration - 0.02, target) : target;
      if (Math.abs(mask.currentTime - clamped) > 0.04) {
        try {
          mask.currentTime = Math.max(0, clamped);
        } catch {}
      }
    };

    const onPlay = () => {
      syncTime();
      mask.playbackRate = main.playbackRate || 1.0;
      void mask.play().catch(() => {});
    };
    const onPause = () => {
      mask.pause();
      syncTime();
    };
    const onSeeked = () => {
      syncTime();
    };
    const onRateChange = () => {
      mask.playbackRate = main.playbackRate || 1.0;
    };
    const onMaskLoaded = () => {
      syncTime();
      if (!main.paused && !main.ended) {
        mask.playbackRate = main.playbackRate || 1.0;
        void mask.play().catch(() => {});
      }
    };

    main.addEventListener("play", onPlay);
    main.addEventListener("pause", onPause);
    main.addEventListener("seeked", onSeeked);
    main.addEventListener("ratechange", onRateChange);
    mask.addEventListener("loadeddata", onMaskLoaded);

    onMaskLoaded();

    return () => {
      main.removeEventListener("play", onPlay);
      main.removeEventListener("pause", onPause);
      main.removeEventListener("seeked", onSeeked);
      main.removeEventListener("ratechange", onRateChange);
      mask.removeEventListener("loadeddata", onMaskLoaded);
    };
  }, [videoRef, maskUrl, maskStartSec]);

  // 60fps WebGL compositing loop
  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const gl = canvas.getContext("webgl", {
      alpha: true,
      premultipliedAlpha: true,
      antialias: false,
      preserveDrawingBuffer: false,
    });
    if (!gl) return;

    const vs = compileShader(gl, gl.VERTEX_SHADER, VERT_SRC);
    const fs = compileShader(gl, gl.FRAGMENT_SHADER, FRAG_SRC);
    if (!vs || !fs) return;

    const prog = gl.createProgram();
    if (!prog) return;
    gl.attachShader(prog, vs);
    gl.attachShader(prog, fs);
    gl.linkProgram(prog);
    if (!gl.getProgramParameter(prog, gl.LINK_STATUS)) return;
    gl.useProgram(prog);

    const buf = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, buf);
    gl.bufferData(
      gl.ARRAY_BUFFER,
      new Float32Array([-1, -1, 1, -1, -1, 1, -1, 1, 1, -1, 1, 1]),
      gl.STATIC_DRAW
    );
    const locPos = gl.getAttribLocation(prog, "a_pos");
    gl.enableVertexAttribArray(locPos);
    gl.vertexAttribPointer(locPos, 2, gl.FLOAT, false, 0, 0);

    const createTex = (unit: number, uniformName: string) => {
      const tex = gl.createTexture();
      gl.activeTexture(gl.TEXTURE0 + unit);
      gl.bindTexture(gl.TEXTURE_2D, tex);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
      gl.uniform1i(gl.getUniformLocation(prog, uniformName), unit);
      return tex;
    };

    const texVideo = createTex(0, "u_video");
    const texMask = createTex(1, "u_mask");
    const locTint = gl.getUniformLocation(prog, "u_showTint");

    let rafId = 0;
    const render = () => {
      const main = videoRef.current;
      const mask = maskVideoRef.current;
      if (
        main &&
        mask &&
        main.readyState >= 2 &&
        mask.readyState >= 2 &&
        main.videoWidth > 0 &&
        main.videoHeight > 0
      ) {
        // Gentle drift correction during playback
        const target = Math.max(0, main.currentTime - maskStartSec);
        const clamped =
          Number.isFinite(mask.duration) && mask.duration > 0
            ? Math.min(mask.duration - 0.02, target)
            : target;
        if (Math.abs(mask.currentTime - clamped) > 0.12) {
          try {
            mask.currentTime = Math.max(0, clamped);
          } catch {}
        }

        const cw = Math.min(main.videoWidth, 1280);
        const ch = Math.max(2, Math.round((main.videoHeight * cw) / main.videoWidth));
        if (canvas.width !== cw || canvas.height !== ch) {
          canvas.width = cw;
          canvas.height = ch;
        }
        gl.viewport(0, 0, canvas.width, canvas.height);

        try {
          gl.activeTexture(gl.TEXTURE0);
          gl.bindTexture(gl.TEXTURE_2D, texVideo);
          gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, main);

          gl.activeTexture(gl.TEXTURE1);
          gl.bindTexture(gl.TEXTURE_2D, texMask);
          gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, mask);

          gl.uniform1f(locTint, showTintRef.current ? 1.0 : 0.0);
          gl.clearColor(0, 0, 0, 0);
          gl.clear(gl.COLOR_BUFFER_BIT);
          gl.drawArrays(gl.TRIANGLES, 0, 6);
        } catch {}
      }
      rafId = window.requestAnimationFrame(render);
    };

    rafId = window.requestAnimationFrame(render);
    return () => {
      window.cancelAnimationFrame(rafId);
      gl.deleteTexture(texVideo);
      gl.deleteTexture(texMask);
      gl.deleteBuffer(buf);
      gl.deleteProgram(prog);
      gl.deleteShader(vs);
      gl.deleteShader(fs);
    };
  }, [videoRef, maskUrl, maskStartSec]);

  return (
    <>
      <video
        ref={maskVideoRef}
        src={maskUrl}
        crossOrigin="anonymous"
        muted
        playsInline
        preload="auto"
        className="hidden"
      />
      <canvas
        ref={canvasRef}
        style={style}
        className={cn("w-full h-full pointer-events-none select-none", className)}
      />
    </>
  );
};
