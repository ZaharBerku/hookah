"use client";

import { FC, useEffect, useRef } from "react";

type Snowflake = {
  x: number;
  y: number;
  radius: number;
  speed: number;
};

const FLAKE_COUNT = 100;
const FRAME_MS = 1000 / 60;

const SnowEffect: FC = () => {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);

  useEffect(() => {
    const canvas = canvasRef.current;
    const ctx = canvas?.getContext("2d");

    if (!canvas || !ctx) return;

    const reducedMotion = window.matchMedia("(prefers-reduced-motion: reduce)");

    let snowflakes: Snowflake[] = [];
    let frame = 0;
    let lastTime = 0;

    const applyStyle = () => {
      ctx.fillStyle = "white";
      ctx.strokeStyle = "rgba(148, 163, 184, 0.5)";
      ctx.lineWidth = 0.5;
    };

    const resize = () => {
      const scaleX = window.innerWidth / (canvas.width || 1);
      const scaleY = window.innerHeight / (canvas.height || 1);

      canvas.width = window.innerWidth;
      canvas.height = window.innerHeight;
      applyStyle();

      snowflakes.forEach((snowflake) => {
        snowflake.x *= scaleX;
        snowflake.y *= scaleY;
      });
    };

    const animate = (time: number) => {
      const steps = lastTime ? Math.min((time - lastTime) / FRAME_MS, 3) : 1;

      lastTime = time;
      ctx.clearRect(0, 0, canvas.width, canvas.height);
      ctx.beginPath();

      snowflakes.forEach((snowflake) => {
        snowflake.y += snowflake.speed * steps;

        if (snowflake.y > canvas.height + snowflake.radius) {
          snowflake.y = -snowflake.radius;
          snowflake.x = Math.random() * canvas.width;
        }

        ctx.moveTo(snowflake.x + snowflake.radius, snowflake.y);
        ctx.arc(snowflake.x, snowflake.y, snowflake.radius, 0, Math.PI * 2);
      });

      ctx.fill();
      ctx.stroke();
      frame = requestAnimationFrame(animate);
    };

    const start = () => {
      resize();
      snowflakes = Array.from({ length: FLAKE_COUNT }).map(() => ({
        x: Math.random() * canvas.width,
        y: Math.random() * canvas.height,
        radius: Math.random() * 4 + 1,
        speed: Math.random() * 1 + 0.5
      }));
      lastTime = 0;
      frame = requestAnimationFrame(animate);
      window.addEventListener("resize", resize);
    };

    const stop = () => {
      cancelAnimationFrame(frame);
      window.removeEventListener("resize", resize);
      ctx.clearRect(0, 0, canvas.width, canvas.height);
    };

    const handleMotionChange = () => {
      stop();
      if (!reducedMotion.matches) start();
    };

    if (!reducedMotion.matches) start();
    reducedMotion.addEventListener("change", handleMotionChange);

    return () => {
      stop();
      reducedMotion.removeEventListener("change", handleMotionChange);
    };
  }, []);

  return (
    <canvas
      aria-hidden="true"
      className="pointer-events-none"
      ref={canvasRef}
      style={{ position: "fixed", top: 0, left: 0, zIndex: -1 }}
    />
  );
};

export { SnowEffect };
